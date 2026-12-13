"""Performance baseline: time every node type through its ComfyUI entry point, `apply()`.

Each case runs in a worker process that reports every execution, so a case can be stopped when its
first execution passes the time cap, and its peak memory is its own. The package is loaded from a
temporary copy; nothing is written into the working tree except under `--output`.

    --quick      smoke run of every case at 256x256, once (a Full Gate stage)
    --estimate   predict the run time and peak memory of a full run from calibrations at 256x256
    (no mode)    the full measurement: a Strict-tier run, booked first (tests/TEST_SOP.md)
    --compare    check that two full runs agree
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import platform
import queue
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import asdict, dataclass
from datetime import datetime
from importlib import metadata
from pathlib import Path

sys.dont_write_bytecode = True  # importing the test helpers must not add files to the tree
REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tests"))

RESOLUTIONS = (1024, 2048)
BATCHES = (1, 16)
CALIBRATION_RESOLUTION = 256
# Two batch sizes give --estimate a slope: a worker's fixed overhead (tens of MB) scaled up by the
# pixel ratio alone predicts tens of GB.
CALIBRATION_BATCHES = (1, 16)
WARMUPS, RUNS = 2, 7
CAP_SECONDS = 60.0
SETUP_TIMEOUT_SECONDS = 600.0
RUN_BUDGET_SECONDS = 1800.0
COMPARE_MIN_SECONDS, COMPARE_TOLERANCE = 0.1, 0.10
MARK = "@bench "  # worker protocol lines; anything else on stdout is library noise
PRESET = "benchmark"
STAGE_FUNCTIONS = ("_texture", "_clarity", "_unsharp", "_smart", "_high_pass", "_store_preview")

# The heavy case of a node type, besides its default settings.
HEAVY_CASES = {
    "sharpnessmax": ("max_stack", {"pipeline": "Maximum Stack"}),
    "clarity": ("radius36", {"clarity_radius": 36.0}),
    "smart_sharpen": ("radius50", {"smart_radius": 50.0}),
    "color_fx_css_filters": (
        "all_filters",  # at its defaults this node runs no filter at all
        {
            "blur": 5.0,
            "brightness": 110.0,
            "contrast": 110.0,
            "saturate": 120.0,
            "grayscale": 20.0,
            "sepia": 30.0,
            "hue_rotate": 45.0,
            "invert": 10.0,
        },
    ),
    "color_fx_film_grain": ("optics", {"grain_type": "poisson", "halation_strength": 0.5, "lens_distortion": 0.2}),
}


@dataclass(frozen=True)
class Case:
    node_type: str
    variant: str
    settings: dict
    resolution: int
    batch: int
    device: str

    @property
    def id(self) -> str:
        return f"{self.node_type}:{self.variant}:{self.resolution}:b{self.batch}:{self.device}"


def build_cases(node_types, resolutions=RESOLUTIONS, batches=BATCHES, devices=("cpu",)) -> list[Case]:
    """Every case, cheapest sizes first, so an exhausted run budget drops the heaviest."""
    variants = []
    for node_type in node_types:
        variants.append((node_type, "default", {}))
        if node_type in HEAVY_CASES:
            variants.append((node_type, *HEAVY_CASES[node_type]))
    return [
        Case(node_type, variant, settings, resolution, batch, device)
        for device in devices
        for batch in batches
        for resolution in resolutions
        for node_type, variant, settings in sorted(variants, key=lambda item: item[1] != "default")
    ]


def percentile(values: list[float], fraction: float) -> float:
    """Linear interpolation between the two nearest ranks."""
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


# ------------------------------------------------------------------------------------------- worker


def memory_bytes() -> tuple[int, int]:
    """(current, peak) committed memory of this process; the figure `guarded_run --max-gb` caps."""
    if os.name != "nt":
        import resource

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
        return peak, peak

    import ctypes
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
            (name, ctypes.c_size_t)
            for name in (
                "PeakWorkingSetSize",
                "WorkingSetSize",
                "QuotaPeakPagedPoolUsage",
                "QuotaPagedPoolUsage",
                "QuotaPeakNonPagedPoolUsage",
                "QuotaNonPagedPoolUsage",
                "PagefileUsage",
                "PeakPagefileUsage",
            )
        ]

    process = ctypes.WinDLL("kernel32").GetCurrentProcess
    process.restype = wintypes.HANDLE
    query = ctypes.WinDLL("psapi").GetProcessMemoryInfo
    query.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    counters = Counters(cb=ctypes.sizeof(Counters))
    if not query(process(), ctypes.byref(counters), counters.cb):
        raise OSError("GetProcessMemoryInfo failed")
    return counters.PagefileUsage, counters.PeakPagefileUsage


def make_image(resolution: int, batch: int):
    """Deterministic `[B,H,W,3]` float32 frames: ramps plus noise, on the 8-bit grid."""
    import torch

    generator = torch.Generator().manual_seed(0)
    ramp = torch.linspace(0.05, 0.95, resolution)
    base = torch.stack(
        (
            ramp.expand(resolution, resolution),
            ramp[:, None].expand(resolution, resolution),
            ramp.flip(0).expand(resolution, resolution),
        ),
        dim=-1,
    )
    image = torch.empty((batch, resolution, resolution, 3), dtype=torch.float32)
    for index in range(batch):  # one frame at a time keeps the peak near the tensor itself
        noise = torch.rand((resolution, resolution, 3), generator=generator)
        image[index] = (base + 0.1 * (noise - 0.5)).clamp(0, 1).mul(255).round().div(255)
    return image


def emit(event: str, **fields) -> None:
    print(MARK + json.dumps({"event": event, **fields}), flush=True)


def worker(request: dict) -> int:
    """Run the requested cases in order, reporting every execution as it finishes."""
    begin = time.perf_counter()
    import golden_cases
    import torch
    from harness import load_package, stand_in_model_management

    with tempfile.TemporaryDirectory(prefix="fxmax-bench-") as tmp:
        loaded = load_package(Path(tmp), fake_server=False)
        stages: dict[str, float] = {}
        synchronize = [False]

        def timed(name, function):
            def wrapper(*args, **kwargs):
                if synchronize[0]:
                    torch.cuda.synchronize()
                start = time.perf_counter()
                result = function(*args, **kwargs)
                if synchronize[0]:
                    torch.cuda.synchronize()
                stages[name] = stages.get(name, 0.0) + time.perf_counter() - start
                return result

            return wrapper

        # Stage timing wraps the module globals the pipeline looks up; no production code changes.
        for name in STAGE_FUNCTIONS:
            setattr(loaded.core, name, timed(name.lstrip("_"), getattr(loaded.core, name)))
        computed_on: list[str] = [""]
        apply_settings = loaded.core.apply_settings_for_type

        def recorded(base, *args):
            computed_on[0] = base.device.type
            return apply_settings(base, *args)

        loaded.core.apply_settings_for_type = recorded
        emit("ready", setup_seconds=time.perf_counter() - begin)

        for case in (Case(**item) for item in request["cases"]):
            try:
                # The device check below sees the tensor entering the node's pipeline, not where NumPy runs.
                if case.device != "cpu" and case.node_type in golden_cases.CPU_ONLY_TYPES:
                    raise RuntimeError(f"{case.node_type} is computed on the CPU until M1-06 C2")
                node = loaded.node_class(case.node_type)()
                payload = golden_cases.raw_settings(case.node_type, PRESET, case.settings)
                base_bytes = memory_bytes()[0]
                # IMAGE stays on the CPU, as ComfyUI hands it to a node; a GPU case needs the
                # host's answers, or the sharpness engine would silently compute on the CPU.
                if case.device == "cpu":
                    sys.modules.pop("comfy.model_management", None)
                    sys.modules.pop("comfy", None)
                else:
                    stand_in_model_management(case.device)
                image = make_image(case.resolution, case.batch)
                synchronize[0] = case.device == "cuda"
                if synchronize[0]:
                    torch.cuda.reset_peak_memory_stats()
                emit("start", case=case.id, base_bytes=base_bytes)
                for index in range(request["warmups"] + request["runs"]):
                    stages.clear()
                    if synchronize[0]:
                        torch.cuda.synchronize()
                    start = time.perf_counter()
                    with torch.inference_mode():  # as the ComfyUI executor calls a node
                        node.apply(image, PRESET, payload, unique_id="benchmark")
                    if synchronize[0]:
                        torch.cuda.synchronize()
                    seconds = time.perf_counter() - start
                    emit("run", case=case.id, seconds=seconds, warmup=index < request["warmups"], stages=stages)
                del image
                if computed_on[0] != case.device:
                    raise RuntimeError(f"computed on {computed_on[0]}, not on {case.device}")
                cuda_peak = torch.cuda.max_memory_allocated() if synchronize[0] else None
                emit(
                    "done",
                    case=case.id,
                    peak_bytes=memory_bytes()[1],
                    cuda_peak_bytes=cuda_peak,
                    computed_on=computed_on[0],
                )
            except Exception as error:  # noqa: BLE001 - every failure must reach the parent
                emit("error", case=case.id, error=f"{type(error).__name__}: {error}"[:500])
    return 0


# ------------------------------------------------------------------------------------------- parent


def new_result(case: Case, status: str, **fields) -> dict:
    result = {key: value for key, value in asdict(case).items() if key != "settings"}
    return {"id": case.id, **result, "settings": case.settings, "status": status, **fields}


def finish(result: dict, executions: list[dict]) -> dict:
    timed = [item for item in executions if not item["warmup"]]
    result["first_seconds"] = executions[0]["seconds"] if executions else None
    if timed:
        times = [item["seconds"] for item in timed]
        result.update(median=percentile(times, 0.5), p90=percentile(times, 0.9), times=times)
        names = sorted({name for item in timed for name in item["stages"]})
        result["stages"] = {name: percentile([item["stages"].get(name, 0.0) for item in timed], 0.5) for name in names}
    return result


def read_lines(stream, lines: queue.Queue) -> None:
    for line in stream:
        if line.startswith(MARK):
            lines.put(json.loads(line[len(MARK) :]))
    lines.put(None)


def run_worker(cases, warmups, runs, cap, command=None) -> list[dict]:
    """Results of `cases` in order. A case over the cap ends its worker; the rest get a new one."""
    command = command or [sys.executable, "-B", str(Path(__file__).resolve()), "--worker"]
    pending = list(cases)
    results = []
    while pending:
        with tempfile.TemporaryFile("w+", encoding="utf-8", errors="replace") as errors:
            process = subprocess.Popen(
                command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors, text=True, encoding="utf-8"
            )
            lines: queue.Queue = queue.Queue()
            threading.Thread(target=read_lines, args=(process.stdout, lines), daemon=True).start()
            try:
                request = {"cases": [asdict(case) for case in pending], "warmups": warmups, "runs": runs}
                process.stdin.write(json.dumps(request))
                process.stdin.close()
                drain(pending, lines, results, cap, process, errors)
            finally:
                if process.poll() is None:
                    process.kill()
                process.wait()
    return results


def drain(pending, lines, results, cap, process, errors) -> None:
    """Move finished cases from `pending` to `results` until the worker ends or must be stopped."""
    executions: list[dict] = []
    started = None
    base_bytes = 0
    timeout = SETUP_TIMEOUT_SECONDS
    while pending:
        case = pending[0]
        try:
            event = lines.get(timeout=timeout)
        except queue.Empty:
            if started is not None and not executions:
                results.append(new_result(case, "over_cap", first_seconds=time.perf_counter() - started, cap=cap))
            else:
                results.append(finish(new_result(case, "error", error=f"no report for {timeout:.0f} s"), executions))
            pending.pop(0)
            return
        if event is None:
            process.wait()
            errors.seek(0)
            tail = errors.read()[-500:]
            results.append(new_result(case, "error", error=f"worker exited {process.returncode}: {tail}"))
            pending.pop(0)
            return

        kind = event["event"]
        if kind == "start":
            started, base_bytes, executions, timeout = time.perf_counter(), event["base_bytes"], [], cap
        elif kind == "run":
            executions.append(event)
            timeout = 2 * cap
            if len(executions) == 1 and event["seconds"] > cap:
                results.append(new_result(case, "over_cap", first_seconds=event["seconds"], cap=cap))
                pending.pop(0)
                return
        elif kind in ("done", "error"):
            if kind == "done":
                result = finish(new_result(case, "ok"), executions)
                result.update(
                    base_bytes=base_bytes,
                    peak_bytes=event["peak_bytes"],
                    cuda_peak_bytes=event["cuda_peak_bytes"],
                    computed_on=event.get("computed_on"),
                )
            else:
                result = finish(new_result(case, "error", error=event["error"]), executions)
            results.append(result)
            pending.pop(0)
            started, executions, timeout = None, [], SETUP_TIMEOUT_SECONDS


def measure(cases, warmups, runs, cap, budget, shared_worker=False, save=None) -> list[dict]:
    """Run the cases, one worker each unless `shared_worker`, skipping what the budget cannot start."""
    begin = time.perf_counter()
    groups = [cases] if shared_worker else [[case] for case in cases]
    results: list[dict] = []
    for group in groups:
        if budget is not None and time.perf_counter() - begin >= budget:
            results += [new_result(case, "skipped", error="run budget used up") for case in group]
        else:
            results += run_worker(group, warmups, runs, cap)
            for result in results[-len(group) :]:
                print(f"{result['status']:8} {seconds_text(result):>10}  {result['id']}", flush=True)
        if save:
            save(results)
    return results


# ------------------------------------------------------------------------------------ estimate etc.


def estimate(calibration: list[dict], cases: list[Case], setup_seconds: float, cap=CAP_SECONDS) -> dict:
    """Predict a full run from two calibration points per case variant and device.

    Time scales with pixels from the larger point. Memory is the larger point's peak plus the slope
    between the two points for every further pixel.
    """
    known: dict[tuple, list[dict]] = {}
    for result in calibration:
        known.setdefault((result["node_type"], result["variant"], result["device"]), []).append(result)

    def pixels(item) -> int:
        return item["resolution"] ** 2 * item["batch"]

    predicted = []
    for case in cases:
        low, high = sorted(known[(case.node_type, case.variant, case.device)], key=pixels)
        size = case.resolution**2 * case.batch
        complete = low["status"] == high["status"] == "ok"
        seconds = high["median"] * size / pixels(high) if complete else cap
        over = not complete or seconds > cap  # a calibration that did not finish predicts over the cap
        executions = 1 if over else WARMUPS + RUNS
        peak = high.get("peak_bytes", 0)
        if complete:
            grown = [item["peak_bytes"] - item["base_bytes"] for item in (low, high)]
            slope = max(grown[1] - grown[0], 0) / (pixels(high) - pixels(low))
            peak += slope * max(size - pixels(high), 0)
        predicted.append(
            {
                "id": case.id,
                "seconds": seconds,
                "over_cap": over,
                "cost_seconds": setup_seconds + min(seconds, cap) * executions,
                "peak_bytes": peak,
            }
        )
    total = sum(item["cost_seconds"] for item in predicted)
    return {
        "cases": len(predicted),
        "total_seconds": total,
        "fits_budget": total <= RUN_BUDGET_SECONDS,
        "peak_bytes": max(item["peak_bytes"] for item in predicted),
        "over_cap": [item["id"] for item in predicted if item["over_cap"]],
        "costliest": sorted(predicted, key=lambda item: -item["cost_seconds"])[:8],
        "predicted": predicted,
    }


def compare(first: list[dict], second: list[dict]) -> tuple[list[dict], list[str]]:
    """Cases whose two medians differ too much, and ids that could not be compared at all.

    Only cases whose first median is at least 0.1 s are compared (faster ones are dominated by
    noise). "Within 10 % of each other" is measured against the smaller median.
    """
    other = {result["id"]: result for result in second}
    failures, missing = [], sorted(set(other) ^ {result["id"] for result in first})
    for result in first:
        match = other.get(result["id"])
        if match is None or result["status"] != "ok" or result["median"] < COMPARE_MIN_SECONDS:
            continue
        if match["status"] != "ok":
            missing.append(result["id"])
            continue
        difference = abs(result["median"] - match["median"]) / min(result["median"], match["median"])
        if difference > COMPARE_TOLERANCE:
            failures.append(
                {"id": result["id"], "first": result["median"], "second": match["median"], "difference": difference}
            )
    return failures, missing


def seconds_text(result: dict) -> str:
    if result["status"] == "over_cap":
        return f"> {result['cap']:g} s"
    if "median" in result:
        return f"{result['median']:.4f} s"
    return "-"


def markdown(report: dict) -> str:
    lines = [f"# Performance baseline ({report['started']})", "", "| Environment | Value |", "| --- | --- |"]
    lines += [f"| {key} | {value} |" for key, value in report["environment"].items()]
    lines += ["", "| Node type | Case | Size | Batch | Device | Median | p90 | Preview store | Status |"]
    lines += ["| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for r in report["results"]:
        p90 = f"{r['p90']:.4f} s" if "p90" in r else "-"
        store = r.get("stages", {}).get("store_preview")
        store = f"{store:.4f} s" if store is not None else "-"
        lines.append(
            f"| {r['node_type']} | {r['variant']} | {r['resolution']} | {r['batch']} | {r['device']} |"
            f" {seconds_text(r)} | {p90} | {store} | {r['status']} |"
        )
    stages = [n.lstrip("_") for n in STAGE_FUNCTIONS]
    lines += ["", "## SharpnessMax stages (median seconds)", "", f"| Case | {' | '.join(stages)} |"]
    lines += ["| --- |" + " --- |" * len(stages)]
    for r in report["results"]:
        if r["node_type"] == "sharpnessmax" and "stages" in r:
            cells = [f"{r['stages'][name]:.4f}" if name in r["stages"] else "-" for name in stages]
            lines.append(f"| {r['id']} | {' | '.join(cells)} |")
    return "\n".join(lines) + "\n"


def cpu_name() -> str:
    if os.name == "nt":
        import winreg

        hardware = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION")
        with hardware, winreg.OpenKey(hardware, r"System\CentralProcessor\0") as key:
            return winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    info = Path("/proc/cpuinfo")
    if info.is_file():
        for line in info.read_text(encoding="utf-8").splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    return platform.processor()


def gpu_report() -> str:
    query = ["nvidia-smi", "--query-gpu=name,driver_version,memory.total,memory.free", "--format=csv,noheader"]
    try:
        done = subprocess.run(query, capture_output=True, text=True, timeout=30, check=True)
    except (OSError, subprocess.SubprocessError):
        return "unavailable"
    return "; ".join(done.stdout.split("\n")).strip("; ")


def environment(cuda: bool) -> dict:
    import torch

    found = {
        "platform": platform.platform(),
        "cpu": cpu_name(),
        "logical_cores": os.cpu_count(),
        "torch_threads": torch.get_num_threads(),
        "gpu": gpu_report(),
        "cuda": torch.cuda.get_device_name(0) if cuda else "unavailable",
        "python": platform.python_version(),
        "torch": torch.__version__,
    }
    for name in ("numpy", "Pillow"):
        found[name] = metadata.version(name)
    return found


def node_types() -> list[str]:
    from harness import load_package

    with tempfile.TemporaryDirectory(prefix="fxmax-bench-") as tmp:
        loaded = load_package(Path(tmp), fake_server=False)
        return [cls.NODE_TYPE for cls in loaded.package.NODE_CLASS_MAPPINGS.values()]


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=1), encoding="utf-8")


def parse(argv) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--quick", action="store_true")
    mode.add_argument("--estimate", action="store_true")
    mode.add_argument("--compare", nargs=2, type=Path, metavar=("FIRST", "SECOND"), help="two results.json files")
    mode.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--output", type=Path, help="evidence directory (full run default: .planning/evidence/)")
    parser.add_argument("--devices", nargs="+", choices=("cpu", "cuda"), help="default: cpu, and cuda when present")
    parser.add_argument("--only", nargs="+", metavar="PATTERN", help="case ids to run, e.g. 'smart_sharpen:*'")
    parser.add_argument("--budget-sec", type=float, default=RUN_BUDGET_SECONDS, help="start no case after this")
    parser.add_argument("--host-readings", type=Path, help="host-check file to copy into the report")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    options = parse(argv)
    if options.worker:
        return worker(json.load(sys.stdin))
    if options.compare:
        first, second = (json.loads(path.read_text(encoding="utf-8"))["results"] for path in options.compare)
        failures, missing = compare(first, second)
        for item in failures:
            print(f"DIFFERS {item['difference']:.0%}  {item['first']:.4f} s / {item['second']:.4f} s  {item['id']}")
        for name in missing:
            print(f"NOT COMPARABLE  {name}")
        print(f"compare: {len(failures)} differ, {len(missing)} not comparable")
        return 1 if failures or missing else 0

    import torch

    cuda = torch.cuda.is_available()
    requested = options.devices or (["cpu", "cuda"] if cuda else ["cpu"])
    devices = [device for device in requested if device == "cpu" or cuda]
    if not devices:
        print("no requested device is available")
        return 1

    calibrating = options.quick or options.estimate
    if options.quick:
        sizes = ((CALIBRATION_RESOLUTION,), (1,))
    elif options.estimate:
        sizes = ((CALIBRATION_RESOLUTION,), CALIBRATION_BATCHES)
    else:
        sizes = (RESOLUTIONS, BATCHES)
    types = node_types()
    cases = build_cases(types, *sizes, devices)
    if options.only:
        cases = [case for case in cases if any(fnmatch.fnmatchcase(case.id, pattern) for pattern in options.only)]
        if not cases:
            print("no case matches --only")
            return 2

    started = datetime.now().astimezone()
    report = {"started": started.isoformat(timespec="seconds"), "environment": environment(cuda)}
    if options.host_readings:
        report["host_readings"] = options.host_readings.read_text(encoding="utf-8", errors="replace")
    output = options.output
    if output is None and not calibrating:
        output = REPO_ROOT / ".planning" / "evidence" / f"{started:%y%m%d}-M0-03" / f"{started:%H%M%S}"

    def save(results):
        report["results"] = results
        if output:
            write_json(output / "results.json", report)

    if options.quick:
        results = measure(cases, 0, 1, CAP_SECONDS, None, shared_worker=True, save=save)
    elif options.estimate:
        begin = time.perf_counter()
        results = measure(cases, 1, 1, CAP_SECONDS, None, save=save)
        # One worker per case here, so its mean duration bounds the setup cost of a full-run case.
        setup = (time.perf_counter() - begin) / len(cases)
        full = build_cases(types, devices=devices)
        if options.only:
            names = {(case.node_type, case.variant, case.device) for case in cases}
            full = [case for case in full if (case.node_type, case.variant, case.device) in names]
    else:
        results = measure(cases, WARMUPS, RUNS, CAP_SECONDS, options.budget_sec, save=save)

    failed = [result for result in results if result["status"] == "error"]
    for result in failed:
        print(f"ERROR {result['id']}: {result['error']}")

    if options.estimate and not failed:
        figures = estimate(results, full, setup)
        figures["parent_bytes"] = memory_bytes()[0]  # guarded_run caps the parent and its worker together
        report["estimate"] = figures
        save(results)
        print(f"\nestimate for {figures['cases']} cases on {', '.join(devices)}:")
        print(f"  run time {figures['total_seconds'] / 60:.1f} min (budget {RUN_BUDGET_SECONDS / 60:.0f} min)")
        job = figures["peak_bytes"] + figures["parent_bytes"]
        print(f"  peak committed memory {job / 1024**3:.1f} GB (worker and parent)")
        print(f"  predicted over the {CAP_SECONDS:.0f} s cap: {len(figures['over_cap'])}")
        for item in figures["costliest"]:
            print(f"    {item['cost_seconds']:7.0f} s  {item['id']}")
    elif not calibrating and output:
        (output / "results.md").write_text(markdown(report), encoding="utf-8")

    counts = {s: sum(r["status"] == s for r in results) for s in ("ok", "over_cap", "skipped", "error")}
    print(f"\ncases: {', '.join(f'{count} {status}' for status, count in counts.items())}")
    if output:
        print(f"output: {output}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
