"""scripts/benchmark.py: the case matrix, the worker protocol, the estimate and the comparison rule.

No figure is checked here; timings are measured only in a booked window.
"""

from __future__ import annotations

import json
import sys

import golden_cases
import pytest
from harness import PACKAGE_NAME, REPO_ROOT, load_package

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import benchmark
import full_gate


def package_modules() -> dict:
    return {name: module for name, module in sys.modules.items() if name.split(".")[0] == PACKAGE_NAME}


@pytest.fixture(scope="module")
def package(tmp_path_factory):
    """This file's own package copy, leaving `sys.modules` as it was.

    The file sorts first, so using the session `loaded` fixture here would let the e2e harness tests
    reload the package before test_import checks which copy is imported (an order dependence).
    """
    before = package_modules()
    own = load_package(tmp_path_factory.mktemp("benchmark-package"), fake_server=False)
    for name in package_modules():
        del sys.modules[name]
    sys.modules.update(before)
    return own


@pytest.fixture(scope="module")
def types(package):
    return [cls.NODE_TYPE for cls in package.package.NODE_CLASS_MAPPINGS.values()]


def test_the_matrix_times_every_node_type_at_every_size(types):
    cases = benchmark.build_cases(types)
    assert len(types) == 16 and len(cases) == 84 == len({case.id for case in cases})
    for node_type in types:
        sizes = {(c.resolution, c.batch) for c in cases if c.node_type == node_type and c.variant == "default"}
        assert sizes == {(1024, 1), (1024, 16), (2048, 1), (2048, 16)}, node_type
    order = [(c.batch, c.resolution) for c in cases]
    assert order == sorted(order), "the heaviest sizes come last, so a used-up budget drops them"
    assert len(benchmark.build_cases(types, devices=("cpu", "cuda"))) == 168


def test_heavy_case_settings_reach_the_render(package):
    for node_type, (_, settings) in benchmark.HEAVY_CASES.items():
        payload = golden_cases.raw_settings(node_type, benchmark.PRESET, settings)
        resolved = package.core.resolve_node_settings(benchmark.PRESET, payload, node_type)
        assert {key: resolved[key] for key in settings} == settings, node_type
        defaults = package.core.normalize_settings({}, node_type)
        assert all(resolved[key] != defaults[key] for key in settings if key != "grain_type"), node_type


def test_percentile_interpolates():
    values = [7.0, 1.0, 3.0, 5.0]
    assert benchmark.percentile(values, 0.5) == 4.0
    assert benchmark.percentile(values, 0.9) == pytest.approx(6.4)
    assert benchmark.percentile([2.0], 0.9) == 2.0


def calibration(median, growth, batch, status="ok"):
    return {
        "node_type": "texture",
        "variant": "default",
        "device": "cpu",
        "resolution": 256,
        "batch": batch,
        "status": status,
        "median": median,
        "base_bytes": 1000,
        "peak_bytes": 1000 + growth,
    }


def test_estimate_scales_time_by_pixels_and_memory_by_the_slope():
    pixel = 256**2
    case = benchmark.Case("texture", "default", {}, 2048, 16, "cpu")
    # 30 MB of fixed overhead in both points must not be scaled; 100 bytes per pixel must.
    points = [calibration(0.001, 30_000_000 + 100 * pixel, 1), calibration(0.016, 30_000_000 + 1600 * pixel, 16)]
    figures = benchmark.estimate(points, [case], setup_seconds=2.0)
    assert figures["predicted"][0]["seconds"] == pytest.approx(0.016 * 64)
    assert figures["total_seconds"] == pytest.approx(2.0 + 0.016 * 64 * 9)
    assert figures["peak_bytes"] == pytest.approx(1000 + 30_000_000 + 100 * 2048**2 * 16)
    assert figures["fits_budget"] and figures["over_cap"] == []


def test_estimate_counts_a_case_over_the_cap_once():
    case = benchmark.Case("texture", "default", {}, 2048, 16, "cpu")
    slow = benchmark.estimate([calibration(0.01, 0, 1), calibration(2.0, 0, 16)], [case], setup_seconds=1.0)
    assert slow["over_cap"] == [case.id] and slow["total_seconds"] == pytest.approx(61.0)
    stopped = benchmark.estimate(
        [calibration(0.01, 0, 1), calibration(0.0, 0, 16, "over_cap")], [case], setup_seconds=1.0
    )
    assert stopped["over_cap"] == [case.id] and stopped["total_seconds"] == pytest.approx(61.0)


def test_compare_checks_only_cases_of_at_least_a_tenth_of_a_second():
    def result(case_id, median, status="ok"):
        return {"id": case_id, "status": status, "median": median}

    first = [result("fast", 0.01), result("near", 1.0), result("far", 1.0), result("lost", 1.0), result("gone", 1.0)]
    second = [result("fast", 0.05), result("near", 1.09), result("far", 0.9), result("lost", 1.0, "error")]
    failures, missing = benchmark.compare(first, second)
    assert [item["id"] for item in failures] == ["far"]  # 11 % of the smaller median
    assert missing == ["gone", "lost"]


STAND_IN = """
import json, sys, time

def emit(event, **fields):
    print("@bench " + json.dumps({"event": event, **fields}), flush=True)

request = json.load(sys.stdin)
print("library noise")
emit("ready", setup_seconds=0.0)
for case in request["cases"]:
    name = f"{case['node_type']}:{case['variant']}:{case['resolution']}:b{case['batch']}:{case['device']}"
    behaviour = case["settings"]["behaviour"]
    emit("start", case=name, base_bytes=10)
    if behaviour == "stuck":
        time.sleep(30)
    if behaviour == "crash":
        sys.exit("boom")
    if behaviour == "fail":
        emit("error", case=name, error="ValueError: no")
        continue
    for index in range(request["warmups"] + request["runs"]):
        if behaviour == "hang" and index:
            time.sleep(30)
        seconds = 9.0 if behaviour == "slow" else 0.25 * (index + 1)
        emit("run", case=name, seconds=seconds, warmup=index < request["warmups"], stages={"store_preview": seconds})
    emit("done", case=name, peak_bytes=20, cuda_peak_bytes=None)
"""


def stand_in(tmp_path, behaviours, cap=1.0):
    script = tmp_path / "stand_in.py"
    script.write_text(STAND_IN, encoding="utf-8")
    cases = [
        benchmark.Case("texture", f"v{index}", {"behaviour": behaviour}, 64, 1, "cpu")
        for index, behaviour in enumerate(behaviours)
    ]
    results = benchmark.run_worker(cases, 1, 2, cap, command=[sys.executable, "-B", str(script)])
    assert [r["id"] for r in results] == [case.id for case in cases]
    return results


def test_a_case_over_the_cap_is_stopped_and_the_rest_still_run(tmp_path):
    results = stand_in(tmp_path, ["ok", "stuck", "slow", "ok"])
    assert [r["status"] for r in results] == ["ok", "over_cap", "over_cap", "ok"]
    assert results[0]["median"] == pytest.approx(0.625)  # the warm-up is not a timed run
    assert results[0]["first_seconds"] == 0.25 and results[0]["stages"] == {"store_preview": pytest.approx(0.625)}
    assert results[0]["base_bytes"] == 10 and results[0]["peak_bytes"] == 20
    assert results[1]["first_seconds"] >= 1.0 and "median" not in results[1]
    assert results[2]["first_seconds"] == 9.0
    assert benchmark.seconds_text(results[1]) == "> 1 s"


def test_errors_crashes_and_hangs_are_errors(tmp_path):
    results = stand_in(tmp_path, ["fail", "crash", "hang", "ok"], cap=0.5)
    assert [r["status"] for r in results] == ["error", "error", "error", "ok"]
    assert results[0]["error"] == "ValueError: no"
    assert "boom" in results[1]["error"]
    assert "no report" in results[2]["error"]


def test_a_used_up_budget_skips_and_records_the_rest(monkeypatch):
    monkeypatch.setattr(benchmark, "run_worker", lambda *args: pytest.fail("no worker may start"))
    cases = benchmark.build_cases(["texture"])
    results = benchmark.measure(cases, 2, 7, 60.0, budget=0.0)
    assert [(r["id"], r["status"]) for r in results] == [(case.id, "skipped") for case in cases]


def test_the_worker_times_a_node_and_its_stages():
    case = benchmark.Case("sharpnessmax", "max_stack", {"pipeline": "Maximum Stack"}, 128, 2, "cpu")
    (result,) = benchmark.run_worker([case], 1, 1, 60.0)
    assert result["status"] == "ok", result
    assert set(result["stages"]) == {"texture", "clarity", "unsharp", "smart", "high_pass", "store_preview"}
    assert result["median"] >= sum(result["stages"].values()) > 0
    assert result["peak_bytes"] >= result["base_bytes"] > 0
    assert result["computed_on"] == "cpu"


def test_film_grain_is_never_counted_as_gpu_work(monkeypatch, capsys):
    """Until M1-06 C2 it runs in NumPy on the CPU: no GPU figure or GPU parity may name it."""
    import check_gpu_goldens

    grain = "color_fx_film_grain"
    (result,) = benchmark.run_worker([benchmark.Case(grain, "default", {}, 64, 1, "cuda")], 0, 1, 60.0)
    assert result["status"] == "error" and "computed on the CPU" in result["error"], result
    assert check_gpu_goldens.split_types("cpu") == (golden_cases.NODE_TYPES, ())
    compared, skipped = check_gpu_goldens.split_types("cuda")
    assert skipped == (grain,) and set(compared) == set(golden_cases.NODE_TYPES) - {grain}
    monkeypatch.setattr(check_gpu_goldens, "check", lambda device: ([], 0.0, 0))  # no GPU here
    assert check_gpu_goldens.main(["--device", "cuda"]) == 0
    assert f"{grain}: CPU-only until M1-06 C2, not compared on cuda" in capsys.readouterr().out


def test_quick_mode_runs_every_case_and_reports(types, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(benchmark, "node_types", lambda: types)  # the real one reloads the package in-process
    assert benchmark.main(["--quick", "--output", str(tmp_path), "--devices", "cpu"]) == 0
    report = json.loads((tmp_path / "results.json").read_text(encoding="utf-8"))
    assert [r["status"] for r in report["results"]] == ["ok"] * 21
    assert report["environment"]["torch"] and report["environment"]["logical_cores"]
    table = benchmark.markdown(report)
    assert "| sharpnessmax:max_stack:256:b1:cpu |" in table and "| color_fx_curves | default |" in table
    assert "cases: 21 ok" in capsys.readouterr().out
    assert benchmark.main(["--compare", str(tmp_path / "results.json"), str(tmp_path / "results.json")]) == 0
    assert benchmark.main(["--quick", "--only", "nothing"]) == 2


def test_the_full_gate_runs_the_smoke_mode(tmp_path, monkeypatch):
    commands = []
    monkeypatch.setattr(full_gate, "run", lambda command, env: commands.append(command[2:]))
    assert "bench" in full_gate.STAGES and "bench" not in full_gate.OPTIONAL_STAGES
    full_gate.STAGES["bench"](tmp_path, {})
    assert commands == [["scripts/benchmark.py", "--quick", "--output", tmp_path / "bench"]]
