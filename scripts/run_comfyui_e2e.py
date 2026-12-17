"""Run the package in an isolated, headless ComfyUI host and check it against the goldens.

Read tests/E2E_TESTING_NOTICE.md first: this is a heavy run that needs a booked window. Run it with
the repository `.venv`; `COMFYUI_PYTHON` runs only the host process, and `COMFYUI_ROOT` is only read.

Exit codes: 0 pass, 1 check failure, 2 environment or approval failure.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import datetime
import hashlib
import io
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tests"))
sys.dont_write_bytecode = True  # importing the test helpers must not add files to the tree

import fixtures
import golden_cases
import numpy as np
from harness import copy_package, load_package
from PIL import Image

EXIT_PASS, EXIT_CHECK_FAILURE, EXIT_ENVIRONMENT = 0, 1, 2
SOP_PATH = REPO_ROOT / "tests" / "E2E_TESTING_SOP.md"
CUSTOM_NODE_DIR = "ComfyUI-FilmHouse"
NODE_PREFIX = "FilmHouse_"
ROUTE_BASE = "/filmhouse"
INPUT_NAME = "filmhouse_rgb_basic.png"
FIXTURE_SCRIPT = REPO_ROOT / "scripts" / "make_video_fixtures.py"
OWNER_PORT = 8188  # ComfyUI's default port: a host the harness did not start may be listening there.
PREVIEW_CHECKED = 8  # how many of H1's last previews H2 reads back by node id
SECOND_INPUT_NAME = "filmhouse_rgb_inverted.png"
STARTUP_TIMEOUT = 180.0
SERVE_CAP = 1800.0  # seconds a --serve host stays up at most
PROMPT_TIMEOUT = 60.0
MISSING_PRESET = "E2E No Such Preset"
PATH_PREFIX = "/comfy"  # where check H6's reverse proxy serves the host
LEGACY_PRESET = ("clarity", "E2E Legacy")  # planted in the package before the host starts; check H7
LINKS_SKIPPED = "<links skipped>"  # a key of pycache_state that no relative path can take


class EnvironmentFailure(Exception):
    """The run cannot start, or is not allowed to."""


class CheckFailure(Exception):
    """A check found a difference from the expected behavior."""


# ---------------------------------------------------------------- approval and preflight


def approved_revision(sop_path: Path = SOP_PATH) -> str:
    match = re.search(r"Approved host revision: `([0-9a-f]{40})`", sop_path.read_text(encoding="utf-8"))
    if not match:
        raise EnvironmentFailure(f"no approved host revision in {sop_path.name}")
    return match.group(1)


def host_git(root: Path, *args: str) -> str:
    # --no-optional-locks: the checkout is read, never refreshed.
    command = ["git", "--no-optional-locks", "-C", str(root), *args]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise EnvironmentFailure(f"git {args[0]} failed in the host checkout: {result.stderr.strip()}")
    return result.stdout.strip()


def check_no_extra_paths(root: Path) -> None:
    # main.py loads this file unconditionally; its custom_nodes entries would load other node packs,
    # including a live install of this one, despite --base-directory.
    if (root / "extra_model_paths.yaml").exists():
        raise EnvironmentFailure("extra_model_paths.yaml exists in the host checkout; not starting")


def preflight(environ: dict) -> dict:
    missing = [name for name in ("COMFYUI_ROOT", "COMFYUI_PYTHON") if not environ.get(name)]
    if missing:
        raise EnvironmentFailure(f"set {' and '.join(missing)}")
    root, python = Path(environ["COMFYUI_ROOT"]), Path(environ["COMFYUI_PYTHON"])
    if not (root / "main.py").is_file():
        raise EnvironmentFailure("COMFYUI_ROOT has no main.py")
    if not python.is_file():
        raise EnvironmentFailure("COMFYUI_PYTHON is not a file")
    revision, approved = host_git(root, "rev-parse", "HEAD"), approved_revision()
    if revision != approved:
        raise EnvironmentFailure(f"host revision {revision} is not the approved {approved}")
    check_no_extra_paths(root)
    modified = host_git(root, "status", "--porcelain", "--untracked-files=no")
    return {"root": root, "python": python, "revision": revision, "modified_tracked_files": modified.splitlines()}


def host_environment(python: Path, environ: dict) -> dict:
    env = {k: v for k, v in environ.items() if k.upper() not in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV", "PATH")}
    prefix = python.parent
    search = [prefix, prefix / "Library" / "bin", prefix / "Scripts"]  # what conda activation prepends
    old_path = next((v for k, v in environ.items() if k.upper() == "PATH"), "")
    env["PATH"] = os.pathsep.join([*map(str, search), old_path])
    # No bytecode may be written into the host checkout or the host environment.
    env.update(PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1", PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
    return env


def with_numba_cache(env: dict, cache_dir: Path) -> tuple[dict, str]:
    """A copy of `env` whose NUMBA_CACHE_DIR is the caller's value, else `cache_dir`; and which of the two it is.

    Numba's `@njit(cache=True)` writes its index next to the source file, into the host checkout's `__pycache__`,
    and PYTHONDONTWRITEBYTECODE does not reach it: only NUMBA_CACHE_DIR moves that write. Environment names are
    case-insensitive on Windows, and numba reads an empty value as unset, so both are handled here, and the child
    always sees exactly one key.
    """
    copy = dict(env)
    if any(key.upper() == "NUMBA_CACHE_DIR" and value for key, value in copy.items()):
        return copy, "caller"
    for key in [key for key in copy if key.upper() == "NUMBA_CACHE_DIR"]:
        del copy[key]
    copy["NUMBA_CACHE_DIR"] = str(cache_dir)
    return copy, "run"


def _raise_walk_error(error: OSError) -> None:
    raise error


def pycache_state(root: Path) -> dict[str, int]:
    """The mtime of every `__pycache__` directory under `root`, by relative path; read-only (stat and walk only).

    Links and junctions are not entered, because they can lead out of the checkout; their number is kept under
    LINKS_SKIPPED so that the report shows the walk stayed inside. `.git` is skipped. os.walk(followlinks=False)
    does not stop at a junction (os.path.islink is False for one), so the junction test is explicit.
    """
    state: dict[str, int] = {}
    links = 0
    for current, names, _files in os.walk(root, followlinks=False, onerror=_raise_walk_error):
        kept = []
        for name in names:
            path = os.path.join(current, name)
            if os.path.islink(path) or os.path.isjunction(path):
                links += 1
            elif name != ".git":
                kept.append(name)
        names[:] = kept
        if os.path.basename(current) == "__pycache__":
            state[Path(current).relative_to(root).as_posix()] = os.stat(current).st_mtime_ns
    state[LINKS_SKIPPED] = links
    return state


def pycache_diff(before: dict[str, int], after: dict[str, int]) -> dict[str, list[str]]:
    """Which `__pycache__` directories were added, removed or touched between two pycache_state results."""
    old = {key: value for key, value in before.items() if key != LINKS_SKIPPED}
    new = {key: value for key, value in after.items() if key != LINKS_SKIPPED}
    return {
        "added": sorted(new.keys() - old.keys()),
        "removed": sorted(old.keys() - new.keys()),
        "changed": sorted(key for key in old.keys() & new.keys() if old[key] != new[key]),
    }


def check_pycache(report: dict, root: Path, before: dict[str, int], before_seconds: float, *, fail: bool) -> None:
    """Record what the run did to the checkout's `__pycache__` directories; raise on a change when `fail`.

    `fail` is False while an earlier exception is propagating: that failure must stay the run's error, and the
    difference is in the report anyway.
    """
    directories = sum(key != LINKS_SKIPPED for key in before)
    started = time.perf_counter()
    try:
        after = pycache_state(root)
    except OSError as error:
        report["host_pycache"] = {"directories": directories, "error": str(error)}
        if fail:
            raise CheckFailure(
                f"cannot verify the checkout's __pycache__ directories after the run: {error}"
            ) from error
        return
    walk_seconds = {"before": round(before_seconds, 2), "after": round(time.perf_counter() - started, 2)}
    difference = pycache_diff(before, after)
    report["host_pycache"] = {
        "directories": directories,
        "links_skipped": before[LINKS_SKIPPED],
        "walk_seconds": walk_seconds,
        **difference,
    }
    if fail and any(difference.values()):
        named = "; ".join(f"{kind} {names}" for kind, names in difference.items() if names)
        raise CheckFailure(f"the host run changed __pycache__ under the checkout: {named}")


def host_info(python: Path, env: dict) -> dict:
    """Library versions of the host environment."""
    code = (
        "import json, platform, importlib.metadata as m\n"
        "def v(n):\n"
        "    try: return m.version(n)\n"
        "    except m.PackageNotFoundError: return 'not installed'\n"
        "names = ('torch', 'numpy', 'pillow', 'aiohttp', 'av', 'comfyui_frontend_package')\n"
        "print(json.dumps({'python': platform.python_version(), **{n: v(n) for n in names}}))\n"
    )
    result = subprocess.run([str(python), "-c", code], env=env, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise EnvironmentFailure(f"the host interpreter failed: {result.stderr.strip()[-500:]}")
    return json.loads(result.stdout)


def gpu_info(python: Path, env: dict) -> str | None:
    """GPU model and driver, or None when the host environment has no usable CUDA."""
    code = "import torch; print(torch.cuda.is_available())"
    result = subprocess.run([str(python), "-c", code], env=env, capture_output=True, text=True, check=False)
    if result.stdout.strip() != "True":
        return None
    query = ["nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader"]
    smi = subprocess.run(query, capture_output=True, text=True, check=False)
    return smi.stdout.strip() or "CUDA available, nvidia-smi gave no output"


# ---------------------------------------------------------------- package under test


def package_hashes(package: Path) -> dict[str, str]:
    """SHA-256 of every file that was copied for the host."""
    return {
        path.relative_to(package).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(package.rglob("*"))
        if path.is_file()
    }


def differs_from_commit(package: Path, names, commit: str, repo: Path = REPO_ROOT) -> list[str]:
    """Copied files whose content is not the content of `commit`, line endings aside (as git compares them)."""

    def git_output(*args: str) -> str:
        result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, encoding="utf-8", check=False)
        if result.returncode != 0:
            raise EnvironmentFailure(f"git {args[0]} failed: {result.stderr.strip()}")
        return result.stdout

    listing = git_output("ls-tree", "-r", "-z", commit)
    committed = {}
    for record in filter(None, listing.split("\0")):
        meta, name = record.split("\t", 1)
        committed[name] = meta.split()[2]
    return [
        name
        for name in names
        if git_output("hash-object", f"--path={name}", "--", str(package / name)).strip() != committed.get(name)
    ]


# ---------------------------------------------------------------- serve extras


def copy_video_nodes(source: Path, revision: str, custom_nodes: Path) -> dict:
    """Write a VideoHelperSuite checkout's content at `revision`, its current HEAD, for the host.

    The checkout is only read. The files come from the commit, not from the working tree, so local
    edits, untracked files and caches never reach the host.
    """
    if not source.is_dir():
        raise EnvironmentFailure("--vhs-dir is not a directory")
    actual = host_git(source, "rev-parse", "HEAD")
    if not actual.startswith(revision.lower()):
        raise EnvironmentFailure(f"--vhs-dir is at {actual}, not at the required {revision}")
    modified = host_git(source, "status", "--porcelain", "--untracked-files=no").splitlines()
    command = ["git", "--no-optional-locks", "-C", str(source), "archive", "--format=tar", actual]
    result = subprocess.run(command, capture_output=True, check=False)
    if result.returncode != 0:
        raise EnvironmentFailure(f"git archive failed: {result.stderr.decode(errors='replace').strip()}")
    target = custom_nodes / source.resolve().name
    with tarfile.open(fileobj=io.BytesIO(result.stdout)) as archive:
        archive.extractall(target, filter="data")
        files = sum(member.isfile() for member in archive.getmembers())
    return {"revision": actual, "files": files, "ignored_local_changes": modified}


def make_video_fixtures(python: Path, env: dict, input_dir: Path) -> dict:
    """Run the fixture generator with the host interpreter, which has PyAV."""
    command = [str(python), "-B", str(FIXTURE_SCRIPT), str(input_dir)]
    result = subprocess.run(command, env=env, capture_output=True, text=True, check=False, timeout=300)
    if result.returncode != 0:
        raise EnvironmentFailure(f"the video fixtures failed: {result.stderr.strip()[-500:]}")
    return json.loads(result.stdout.strip().splitlines()[-1])


# ---------------------------------------------------------------- host process


def free_port() -> int:
    while True:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        if port != OWNER_PORT:
            return port


def make_directories(base: Path) -> dict:
    directories = {name: base / name for name in ("input", "output", "temp", "user")}
    for directory in directories.values():
        directory.mkdir(parents=True, exist_ok=True)
    (base / "custom_nodes").mkdir(exist_ok=True)
    # A copy, never a link: a check plants a file in it, and the checkout must stay as it is.
    copy_package(base / "custom_nodes", CUSTOM_NODE_DIR)
    return {"base": base, **directories, "package": base / "custom_nodes" / CUSTOM_NODE_DIR}


def host_command(python: Path, root: Path, directories: dict, port: int, gpu: bool) -> list[str]:
    database = "sqlite:///" + (directories["user"] / "comfyui.db").as_posix()
    command = [
        str(python),
        str(root / "main.py"),
        "--base-directory",
        str(directories["base"]),
        "--user-directory",
        str(directories["user"]),
        "--input-directory",
        str(directories["input"]),
        "--output-directory",
        str(directories["output"]),
        "--temp-directory",
        str(directories["temp"]),
        "--listen",
        "127.0.0.1",
        "--port",
        str(port),
        "--disable-auto-launch",
        # Without its own URL the host's database code can move the checkout's user/comfyui.db.
        "--disable-assets",
        "--database-url",
        database,
        "--offline",
    ]
    return command if gpu else [*command, "--cpu"]


def start_host(command: list[str], env: dict, cwd: Path, log_path: Path) -> subprocess.Popen:
    with log_path.open("wb") as log:
        group = (
            {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
        )
        return subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT, **group)


def stop_host(process: subprocess.Popen) -> None:
    """Stop the process tree this harness started, and nothing else."""
    if process.poll() is None:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False)
        else:
            os.killpg(process.pid, signal.SIGKILL)
    process.wait(timeout=30)


def leftover_processes(marker: str) -> list[str]:
    """Processes whose command line still names this run's temporary directory."""
    if os.name == "nt":
        script = (
            "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and "
            f"$_.CommandLine -like '*{marker}*' }} | ForEach-Object {{ $_.ProcessId }}"
        )
        command = ["powershell", "-NoProfile", "-NonInteractive", "-Command", script]
    else:
        command = ["pgrep", "-f", marker]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    return result.stdout.split()


# ---------------------------------------------------------------- HTTP client


class Client:
    def __init__(self, port: int):
        self.base = f"http://127.0.0.1:{port}"
        # Loopback only: never send these requests through a proxy from the environment.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(self, method: str, path: str, body=None) -> tuple[int, bytes]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {} if body is None else {"Content-Type": "application/json"}
        request = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=30) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def json(self, method: str, path: str, body=None):
        status, payload = self.request(method, path, body)
        if status != 200:
            raise CheckFailure(f"{method} {path} returned {status}: {payload[:600]!r}")
        return json.loads(payload)

    def png(self, path: str) -> np.ndarray:
        status, payload = self.request("GET", path)
        if status != 200:
            raise CheckFailure(f"GET {path} returned {status}")
        return np.asarray(Image.open(io.BytesIO(payload)).convert("RGB"))


def wait_ready(client: Client, process: subprocess.Popen, timeout: float = STARTUP_TIMEOUT) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise EnvironmentFailure(f"the host exited with code {process.returncode} before it was ready")
        try:
            return client.json("GET", "/system_stats")
        except (OSError, CheckFailure):
            time.sleep(1.0)
    raise EnvironmentFailure(f"the host was not ready after {timeout:.0f} s")


# ---------------------------------------------------------------- checks


def _spec_type(spec):
    """One input's type, with combo options sorted so that both sides compare equal."""
    if isinstance(spec, str):
        return spec
    kind = spec[0]
    if isinstance(kind, (list, tuple)):
        return ["COMBO", sorted(kind)]
    if kind == "COMBO":
        return ["COMBO", sorted(spec[1]["options"])]
    return kind


def node_schema(inputs: dict, output, output_name) -> dict:
    groups = {group: {name: _spec_type(spec) for name, spec in values.items()} for group, values in inputs.items()}
    order = {group: list(values) for group, values in inputs.items()}
    return {"inputs": groups, "order": order, "output": list(output), "output_name": list(output_name)}


def expected_schema(loaded) -> dict:
    return {
        node_id: node_schema(cls.INPUT_TYPES(), cls.RETURN_TYPES, cls.RETURN_NAMES)
        for node_id, cls in loaded.package.NODE_CLASS_MAPPINGS.items()
    }


def schema_problems(object_info: dict, expected: dict) -> list[str]:
    problems = [f"{node_id}: not registered" for node_id in sorted(expected.keys() - object_info.keys())]
    ours = {node_id for node_id in object_info if node_id.startswith(NODE_PREFIX)}
    problems += [f"{node_id}: unexpected node" for node_id in sorted(ours - expected.keys())]
    for node_id in sorted(expected.keys() & object_info.keys()):
        info = object_info[node_id]
        actual = node_schema(info["input"], info["output"], info["output_name"])
        problems += [f"{node_id}: {key} differs" for key in expected[node_id] if actual[key] != expected[node_id][key]]
    return problems


def log_problems(log: str, checkout_nodes: Path) -> list[str]:
    def normalize(text: str) -> str:
        return text.replace("\\\\", "/").replace("\\", "/").lower()

    problems = []
    for line in log.splitlines():
        if CUSTOM_NODE_DIR in line and ("Cannot import" in line or "IMPORT FAILED" in line):
            problems.append(f"import error: {line.strip()}")
    if normalize(str(checkout_nodes)) + "/" in normalize(log):
        problems.append("the log names the checkout's custom_nodes directory: isolation is broken")
    return problems


def check_h0(client: Client, expected: dict, log_path: Path, root: Path) -> dict:
    log = log_path.read_text(encoding="utf-8", errors="replace")
    problems = log_problems(log, root / "custom_nodes") + schema_problems(client.json("GET", "/object_info"), expected)
    # The frontend loads every script of WEB_DIRECTORY, and the APP's script imports the other two.
    for source in sorted((REPO_ROOT / "web").glob("*.js")):
        status = client.request("GET", f"/extensions/{CUSTOM_NODE_DIR}/{source.name}")[0]
        if status != 200:
            problems.append(f"{source.name} answered {status}")
    if problems:
        raise CheckFailure("H0: " + "; ".join(problems))
    return {"nodes": len(expected)}


def h1_cases(loaded) -> list[tuple[str, str, str, golden_cases.Case]]:
    """(node type, node id, host node id number, case): `neutral` and one bundled preset per type."""
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    selected = []
    for node_type in golden_cases.NODE_TYPES:
        cases = golden_cases.cases_for(loaded, node_type)
        preset = next(case for case in cases if case.name.startswith("preset "))
        for case in (cases[0], preset):
            if case.fixture != "rgb_basic" or "nomask" not in case.variants:
                raise EnvironmentFailure(f"{node_type}: H1 case {case.name} is not an unmasked rgb_basic case")
            selected.append((node_type, class_types[node_type], str(100 + len(selected)), case))
    return selected


def image_difference(saved: np.ndarray, golden: np.ndarray) -> tuple[int, int]:
    """Largest difference in 8-bit units, and the number of differing values.

    SaveImage truncates, so the reference is the floor of 255 times the golden.
    """
    reference = np.floor(np.clip(255.0 * golden, 0.0, 255.0)).astype(np.int16)
    if saved.shape != reference.shape:
        raise CheckFailure(f"saved image has shape {saved.shape}, expected {reference.shape}")
    difference = np.abs(saved.astype(np.int16) - reference)
    return int(difference.max()), int(np.count_nonzero(difference))


def input_pixels() -> np.ndarray:
    return np.round(fixtures.array("rgb_basic")[0] * 255.0).astype(np.uint8)


def wait_history(client: Client, prompt_id: str, timeout: float = PROMPT_TIMEOUT) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        entry = client.json("GET", f"/history/{prompt_id}").get(prompt_id)
        if entry:
            return entry
        time.sleep(0.1)
    raise CheckFailure(f"prompt did not finish in {timeout:.0f} s")


def queue_and_wait(client: Client, prompt: dict, timeout: float = PROMPT_TIMEOUT) -> dict:
    queued = client.json("POST", "/prompt", {"prompt": prompt, "client_id": uuid.uuid4().hex})
    if queued.get("node_errors"):
        raise CheckFailure(f"prompt rejected: {queued['node_errors']}")
    entry = wait_history(client, queued["prompt_id"], timeout)
    status = entry.get("status", {})
    if status.get("status_str") != "success":
        raise CheckFailure(f"execution failed: {json.dumps(status)[:800]}")
    return entry["outputs"]


def queue_refusal(client: Client, prompt: dict, node_id: str) -> tuple[list | None, dict | None]:
    """(the errors `node_id` is refused with, None), or (None, the history entry) of an accepted prompt."""
    status, payload = client.request("POST", "/prompt", {"prompt": prompt, "client_id": uuid.uuid4().hex})
    answer = json.loads(payload)
    if status == 200:
        return None, wait_history(client, answer["prompt_id"])
    return answer.get("node_errors", {}).get(node_id, {}).get("errors", []), None


def check_h1(client: Client, loaded, directories: dict) -> dict:
    Image.fromarray(input_pixels(), "RGB").save(directories["input"] / INPUT_NAME)
    results, failures = [], []
    for node_type, class_type, node_id, case in h1_cases(loaded):
        preset, raw = golden_cases.node_inputs(loaded, node_type, case.settings, case.preset)
        prompt = {
            "1": {"class_type": "LoadImage", "inputs": {"image": INPUT_NAME}},
            node_id: {
                "class_type": class_type,
                "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw},
            },
            "2": {"class_type": "SaveImage", "inputs": {"images": [node_id, 0], "filename_prefix": f"e2e_{node_id}"}},
        }
        outputs = queue_and_wait(client, prompt)
        saved_entry = outputs["2"]["images"][0]
        entries = outputs.get(node_id, {}).get("filmhouse_preview", [])
        token = entries[0].get("token") if entries else None
        path = directories["output"] / saved_entry["subfolder"] / saved_entry["filename"]
        saved = np.asarray(Image.open(path).convert("RGB"))
        golden = golden_cases.read_golden(golden_cases.golden_path(node_type))[1][f"{case.name}|nomask|image"][0]
        worst, count = image_difference(saved, golden)
        results.append(
            {
                "node_type": node_type,
                "node_id": node_id,
                "token": token,
                "case": case.name,
                "max": worst,
                "differing": count,
            }
        )
        if worst > 1:
            failures.append(f"{node_type} / {case.name}: {worst}/255")
    if failures:
        raise CheckFailure("H1: " + "; ".join(failures))
    return {"cases": results}


def check_h2(client: Client, loaded, directories: dict, h1: dict) -> dict:
    core = loaded.core
    if client.json("GET", f"{ROUTE_BASE}/schema") != json.loads(json.dumps(loaded.schema.payload())):
        raise CheckFailure("H2: the schema route does not send the package's schema")
    for node_type in golden_cases.NODE_TYPES:
        listing = client.json("GET", f"{ROUTE_BASE}/presets/{node_type}")
        names = golden_cases.PRESET_NAMES[node_type]
        expected = set(names) | ({LEGACY_PRESET[1]} if node_type == LEGACY_PRESET[0] else set())
        if set(listing["presets"]) != expected:
            raise CheckFailure(f"H2: preset list of {node_type}: {listing['presets']}")

        url = f"{ROUTE_BASE}/preset/{node_type}/{urllib.parse.quote('E2E Temp')}"
        home = directories["user"] / "default" / "filmhouse" / "presets"
        stored = home / golden_cases.PRESET_FOLDERS[node_type] / "E2E Temp.json"
        saved = client.json("POST", url, {"settings": {"mask_opacity": 0.25}})
        if not stored.is_file() or saved["settings"]["mask_opacity"] != 0.25:
            raise CheckFailure(f"H2: save of {node_type} did not write the preset in the user directory")
        if client.json("GET", url)["settings"] != core.normalize_settings({"mask_opacity": 0.25}, node_type):
            raise CheckFailure(f"H2: get of {node_type} differs from what was saved")
        if "E2E Temp" in client.json("DELETE", url)["presets"] or stored.exists():
            raise CheckFailure(f"H2: delete of {node_type} left the preset")
    if client.json("GET", f"{ROUTE_BASE}/presets")["node_type"] != "sharpness":
        raise CheckFailure("H2: the default preset list is not sharpness")

    # The preview cache keeps the last entries only, so ask for the nodes that ran last.
    recent = h1["cases"][-PREVIEW_CHECKED:]
    for result in recent:
        node_id, token = result["node_id"], result["token"]
        if not token:
            raise CheckFailure(f"H2: the run of node {node_id} reports no preview token")
        status = client.json("GET", f"{ROUTE_BASE}/preview/{token}/status")
        if status["available"] != ["original", "processed"]:
            raise CheckFailure(f"H2: preview status of node {node_id}: {status}")
        original = client.png(f"{ROUTE_BASE}/preview/{token}?kind=original")
        if np.abs(original.astype(np.int16) - input_pixels()).max() > 1:
            raise CheckFailure(f"H2: original preview of node {node_id} is not the input")
        golden = golden_cases.read_golden(golden_cases.golden_path(result["node_type"]))[1]
        processed = client.png(f"{ROUTE_BASE}/preview/{token}?kind=processed")
        worst, _ = image_difference(processed, golden[f"{result['case']}|nomask|image"][0])
        if worst > 1:
            raise CheckFailure(f"H2: processed preview of node {node_id} differs by {worst}/255")
        if client.request("GET", f"{ROUTE_BASE}/preview/{token}?kind=mask")[0] != 404:
            raise CheckFailure(f"H2: node {node_id} has a mask preview without a mask")
    return {"preset_types": len(golden_cases.NODE_TYPES), "preview_nodes": len(recent)}


# One chain per engine: the node whose effect the second node must show, and the node that feeds it a MASK.
CHAINS = (("clarity", "color_fx_vibrance"), ("color_fx_channel_mixer", "texture"))


def check_h3(client: Client, loaded, directories: dict) -> dict:
    """A node takes its mask from an unmasked node: its own effect must still be applied everywhere."""
    Image.fromarray(input_pixels(), "RGB").save(directories["input"] / INPUT_NAME)
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    results = []
    for index, (node_type, source_type) in enumerate(CHAINS):
        case = next(c for c in golden_cases.cases_for(loaded, node_type) if c.name.startswith("preset "))
        golden = golden_cases.read_golden(golden_cases.golden_path(node_type))[1][f"{case.name}|nomask|image"][0]
        if image_difference(input_pixels(), golden)[0] <= 1:
            raise CheckFailure(f"H3: {node_type} / {case.name} leaves the image as it is, so it proves nothing")
        source_id, node_id = str(200 + 2 * index), str(201 + 2 * index)
        source_preset, source_raw = golden_cases.node_inputs(loaded, source_type, {})
        preset, raw = golden_cases.node_inputs(loaded, node_type, case.settings, case.preset)
        prompt = {
            "1": {"class_type": "LoadImage", "inputs": {"image": INPUT_NAME}},
            source_id: {
                "class_type": class_types[source_type],
                "inputs": {"image": ["1", 0], "preset": source_preset, "raw_settings": source_raw},
            },
            node_id: {
                "class_type": class_types[node_type],
                "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw, "mask": [source_id, 1]},
            },
            "2": {"class_type": "SaveImage", "inputs": {"images": [node_id, 0], "filename_prefix": f"e2e_{node_id}"}},
        }
        saved_entry = queue_and_wait(client, prompt)["2"]["images"][0]
        path = directories["output"] / saved_entry["subfolder"] / saved_entry["filename"]
        worst, _ = image_difference(np.asarray(Image.open(path).convert("RGB")), golden)
        if worst > 1:
            raise CheckFailure(f"H3: {node_type} masked by {source_type}'s MASK output differs by {worst}/255")
        results.append({"node_type": node_type, "mask_from": source_type, "case": case.name, "max": worst})
    return {"chains": results}


def check_h4(client: Client, loaded, directories: dict) -> dict:
    """The host refuses a wrong link type and a missing preset at queue time; embedded settings render."""
    Image.fromarray(input_pixels(), "RGB").save(directories["input"] / INPUT_NAME)
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    node_type, node_id = "clarity", "300"
    goldens = golden_cases.read_golden(golden_cases.golden_path(node_type))[1]
    case = next(c for c in golden_cases.cases_for(loaded, node_type) if c.name.startswith("preset "))
    first, _ = golden_cases.node_inputs(loaded, node_type, {})
    # Written out, not asked of the package: the check also runs against the package before the fix.
    message = (
        f"FilmHouse: preset '{MISSING_PRESET}' was not found for Clarity, "
        "and the workflow has no embedded settings for it."
    )
    load = {"class_type": "LoadImage", "inputs": {"image": INPUT_NAME}}
    latent = {"class_type": "EmptyLatentImage", "inputs": {"width": 64, "height": 64, "batch_size": 1}}

    def prompt(source: dict, preset: str, raw: str) -> dict:
        return {
            "1": source,
            node_id: {
                "class_type": class_types[node_type],
                "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw},
            },
            "2": {"class_type": "SaveImage", "inputs": {"images": [node_id, 0], "filename_prefix": "e2e_h4"}},
        }

    def saved_difference(outputs: dict, name: str) -> int:
        saved_entry = outputs["2"]["images"][0]
        path = directories["output"] / saved_entry["subfolder"] / saved_entry["filename"]
        return image_difference(np.asarray(Image.open(path).convert("RGB")), goldens[f"{name}|nomask|image"][0])[0]

    def refused(source: dict, preset: str, raw: str, error_type: str, text: str) -> dict:
        errors, entry = queue_refusal(client, prompt(source, preset, raw), node_id)
        if errors is None:
            said = f"accepted at queue time, then {entry.get('status', {}).get('status_str')}"
            if "2" in entry.get("outputs", {}):
                worst = saved_difference(entry["outputs"], f"preset {first}")
                said += f"; the saved image is {worst}/255 from the golden of the preset {first}"
            raise CheckFailure(said)
        match = next((e for e in errors if e.get("type") == error_type and text in e.get("details", "")), None)
        if match is None:
            raise CheckFailure(f"refused without a {error_type} saying {text!r}: {json.dumps(errors)[:600]}")
        return {"type": error_type, "details": match["details"]}

    def portable() -> dict:
        raw = golden_cases.raw_settings(node_type, MISSING_PRESET, case.settings)
        worst = saved_difference(queue_and_wait(client, prompt(load, MISSING_PRESET, raw)), case.name)
        if worst > 1:
            raise CheckFailure(f"differs from {case.name} by {worst}/255")
        return {"case": case.name, "max": worst}

    checks = {
        "wrong link type": lambda: refused(latent, case.preset, "", "return_type_mismatch", "LATENT"),
        "missing preset": lambda: refused(load, MISSING_PRESET, "", "custom_validation_failed", message),
        "embedded settings": portable,
    }
    results, failures = {}, []
    for label, check in checks.items():
        try:
            results[label] = check()
        except CheckFailure as error:
            failures.append(f"{label}: {error}")
    if failures:
        raise CheckFailure("H4: " + "; ".join(failures))
    return results


def check_h5(client: Client, loaded, directories: dict) -> dict:
    """Two prompts with the same node id: each run's token reads its own preview, and a cached run brings it back."""
    first, second = input_pixels(), 255 - input_pixels()
    for name, pixels in ((INPUT_NAME, first), (SECOND_INPUT_NAME, second)):
        Image.fromarray(pixels, "RGB").save(directories["input"] / name)
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    node_type, node_id = "clarity", "5"
    preset, raw = golden_cases.node_inputs(loaded, node_type, {})

    def token_of(input_name: str) -> str | None:
        prompt = {
            "1": {"class_type": "LoadImage", "inputs": {"image": input_name}},
            node_id: {
                "class_type": class_types[node_type],
                "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw},
            },
            "2": {"class_type": "SaveImage", "inputs": {"images": [node_id, 0], "filename_prefix": "e2e_h5"}},
        }
        entries = queue_and_wait(client, prompt).get(node_id, {}).get("filmhouse_preview", [])
        return entries[0].get("token") if entries else None

    # The first prompt twice: the second time the host replays its cached output, token included.
    token, replayed, other = token_of(INPUT_NAME), token_of(INPUT_NAME), token_of(SECOND_INPUT_NAME)
    if not token or not other:
        raise CheckFailure("H5: the run reports no preview token")
    if replayed != token:
        raise CheckFailure(f"H5: the cached run reports the token {replayed}, the run itself {token}")
    if other == token:
        raise CheckFailure("H5: both prompts report one token")
    for name, own, pixels in (("first", token, first), ("second", other, second)):
        if not np.array_equal(client.png(f"{ROUTE_BASE}/preview/{own}?kind=original"), pixels):
            raise CheckFailure(f"H5: the {name} prompt's token does not read its own input")
        status = client.json("GET", f"{ROUTE_BASE}/preview/{own}/status")
        if status["available"] != ["original", "processed"]:
            raise CheckFailure(f"H5: preview status of the {name} prompt: {status}")
        if client.request("GET", f"{ROUTE_BASE}/preview/{own}?kind=mask")[0] != 404:
            raise CheckFailure(f"H5: the {name} prompt has a mask preview without a mask")
    # A node id is not unique across workflows, so no address by node id exists any more: both answer 404.
    for address in (f"/image/{node_id}?kind=original", f"/status/{node_id}"):
        found = client.request("GET", f"{ROUTE_BASE}{address}")[0]
        if found != 404:
            raise CheckFailure(f"H5: the removed per-node address {address} answers {found}, not 404")
    for suffix in ("?kind=original", "/status"):
        found = client.request("GET", f"{ROUTE_BASE}/preview/{'A' * 22}{suffix}")[0]
        if found != 404:
            raise CheckFailure(f"H5: an unknown token answers {found}")
    # A again after B: the APP must get a token that reads A's frame, or it keeps B's. A host that still holds A's
    # entry answers from the cache; one that dropped it runs A afresh and reports a new token. Both are right.
    again = token_of(INPUT_NAME)
    if again is None or again == other:
        raise CheckFailure(f"H5: the A, B, A run reports the token {again} (first run {token}, second input {other})")
    if not np.array_equal(client.png(f"{ROUTE_BASE}/preview/{again}?kind=original"), first):
        raise CheckFailure("H5: after A, B, A the token does not read the first input")
    third_run = "replayed" if again == token else "executed"
    return {
        "node_id": node_id,
        "tokens_differ": True,
        "replayed_on_cache_hit": True,
        "per_node_addresses": 404,
        "third_run": third_run,
    }


# ---------------------------------------------------------------- check H6: behind a path prefix


@contextlib.contextmanager
def prefix_proxy(upstream: str, prefix: str = PATH_PREFIX):
    """A reverse proxy that serves `upstream` under `prefix` and nowhere else. Yields its address."""
    from aiohttp import ClientSession, web
    from yarl import URL

    loop, session, runner = asyncio.new_event_loop(), None, None

    async def forward(request):
        url = URL(upstream + request.raw_path[len(prefix) :], encoded=True)
        headers = {name: value for name, value in request.headers.items() if name.lower() == "content-type"}
        async with session.request(request.method, url, data=await request.read(), headers=headers) as response:
            kind = response.headers.get("Content-Type", "application/octet-stream")
            return web.Response(status=response.status, body=await response.read(), headers={"Content-Type": kind})

    async def start() -> int:
        nonlocal session, runner
        app = web.Application()
        app.router.add_route("*", prefix + "/{tail:.*}", forward)
        session, runner = ClientSession(), web.AppRunner(app)
        await runner.setup()
        port = free_port()
        await web.TCPSite(runner, "127.0.0.1", port).start()
        return port

    async def stop() -> None:
        await runner.cleanup()
        await session.close()

    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    try:
        port = asyncio.run_coroutine_threadsafe(start(), loop).result(30)
        try:
            yield f"http://127.0.0.1:{port}"
        finally:
            asyncio.run_coroutine_threadsafe(stop(), loop).result(30)
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(30)
        loop.close()


def prefix_problems(used: dict, token: str, prefix: str = PATH_PREFIX) -> list[str]:
    """What is wrong with the URLs the APP used behind `prefix`, and with the answers to them."""
    problems = []
    for item in used["requests"] + used["images"]:
        if not item["url"].startswith(f"{prefix}/api/"):
            problems.append(f"{item['url']} has no prefix")
    for item in used["requests"]:
        if item["status"] != 200:
            problems.append(f"{item['method']} {item['url']} answered {item['status']}")
    for item in used["images"]:
        # A run without a mask has no mask preview.
        if not item["image"] and "kind=mask" not in item["url"]:
            problems.append(f"{item['url']} answered {item['status']}, not an image")
    if not any("/filmhouse/schema" in item["url"] for item in used["requests"]):
        problems.append("the APP asked for no settings schema")
    missing = {"GET", "POST", "DELETE"} - {item["method"] for item in used["requests"]}
    if missing:
        problems.append(f"the APP sent no {' or '.join(sorted(missing))}")
    if not any(f"/render/{token}" in item["url"] for item in used["requests"]):
        problems.append("the APP asked for no exact preview")
    shown = [item["url"] for item in used["images"] if item["image"]]
    for what, part in (("the run's preview", f"/preview/{token}?kind=original"), ("the input image", "/view?")):
        if not any(part in url for url in shown):
            problems.append(f"the APP did not show {what}")
    return problems


def check_h6(client: Client, loaded, directories: dict) -> dict:
    """The APP behind a path prefix: its preset and preview requests, sent through a proxy to the host."""
    node = shutil.which("node")
    if node is None:
        raise EnvironmentFailure("H6: Node.js not found")
    Image.fromarray(input_pixels(), "RGB").save(directories["input"] / INPUT_NAME)
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    preset, raw = golden_cases.node_inputs(loaded, "clarity", {})
    prompt = {
        "1": {"class_type": "LoadImage", "inputs": {"image": INPUT_NAME}},
        "6": {
            "class_type": class_types["clarity"],
            "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw},
        },
        "2": {"class_type": "SaveImage", "inputs": {"images": ["6", 0], "filename_prefix": "e2e_h6"}},
    }
    entries = queue_and_wait(client, prompt).get("6", {}).get("filmhouse_preview", [])
    if not entries:
        raise CheckFailure("H6: the run reports no preview token")
    token = entries[0]["token"]

    with prefix_proxy(client.base) as address:
        proxied = Client(int(address.rsplit(":", 1)[1]))
        # The proxy must refuse what has no prefix, or the check proves nothing.
        if proxied.request("GET", f"{ROUTE_BASE}/presets/clarity")[0] != 404:
            raise CheckFailure("H6: the proxy serves a route without the prefix")
        # The APP's own files, as the browser asks for them behind the prefix.
        scripts = [
            f"/extensions/{CUSTOM_NODE_DIR}/{source.name}" for source in sorted((REPO_ROOT / "web").glob("*.js"))
        ]
        for path in (*scripts, "/scripts/api.js"):
            status = proxied.request("GET", PATH_PREFIX + path)[0]
            if status != 200:
                raise CheckFailure(f"H6: {PATH_PREFIX}{path} answered {status}")
        script = REPO_ROOT / "tests" / "js" / "app_prefix.mjs"
        args = [str(directories["package"] / "web"), address, PATH_PREFIX, token, INPUT_NAME, preset]
        result = subprocess.run(
            [node, str(script), *args], capture_output=True, encoding="utf-8", timeout=120, check=False
        )
        if result.returncode != 0:
            raise CheckFailure(f"H6: the APP failed: {result.stderr.strip()[-600:]}")
        used = json.loads(result.stdout)
    problems = prefix_problems(used, token)
    if problems:
        raise CheckFailure("H6: " + "; ".join(problems[:8]))
    return {"prefix": PATH_PREFIX, "requests": len(used["requests"]), "images": len(used["images"])}


# ---------------------------------------------------------------- check H7: user presets


def plant_legacy_preset(package: Path) -> bytes:
    """A preset an older version saved into the package, which the host's first use must copy out."""
    node_type, name = LEGACY_PRESET
    data = json.dumps({"mask_opacity": 0.5}).encode("utf-8")
    (package / "presets" / golden_cases.PRESET_FOLDERS[node_type] / f"{name}.json").write_bytes(data)
    return data


def check_h7(client: Client, loaded, directories: dict) -> dict:
    """The legacy preset was copied to the user directory; a user override changes the render and
    deleting it brings the built-in preset back; refused requests change nothing."""
    node_type, legacy = LEGACY_PRESET
    folder = golden_cases.PRESET_FOLDERS[node_type]
    home = directories["user"] / "default" / "filmhouse"
    source = directories["package"] / "presets" / folder / f"{legacy}.json"
    copy = home / "presets" / folder / f"{legacy}.json"
    if not (home / "migration-v1.json").is_file() or not copy.is_file():
        raise CheckFailure("H7: the legacy preset was not copied to the user directory")
    if not source.is_file() or copy.read_bytes() != source.read_bytes():
        raise CheckFailure("H7: the copy differs from the legacy preset, which must stay")

    bundled = next(iter(loaded.core.DEFAULT_PRESETS[node_type]))
    url = f"{ROUTE_BASE}/preset/{node_type}/{urllib.parse.quote(bundled)}"
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    Image.fromarray(input_pixels(), "RGB").save(directories["input"] / INPUT_NAME)

    def render() -> np.ndarray:
        # No embedded settings: the node reads the preset. The same prompt each time.
        prompt = {
            "1": {"class_type": "LoadImage", "inputs": {"image": INPUT_NAME}},
            "7": {
                "class_type": class_types[node_type],
                "inputs": {"image": ["1", 0], "preset": bundled, "raw_settings": ""},
            },
            "2": {"class_type": "SaveImage", "inputs": {"images": ["7", 0], "filename_prefix": "e2e_h7"}},
        }
        saved = queue_and_wait(client, prompt)["2"]["images"][0]
        return np.asarray(Image.open(directories["output"] / saved["subfolder"] / saved["filename"]).convert("RGB"))

    def refused(method: str, path: str, status: int, body=None) -> None:
        answered = client.request(method, path, body)[0]
        if answered != status:
            raise CheckFailure(f"H7: {method} {path} answered {answered}, not {status}")

    before = render()
    client.json("POST", url, {"settings": {"clarity_strength": 1.0, "clarity_radius": 4.0}})
    if np.array_equal(render(), before):
        raise CheckFailure("H7: a user override of the preset did not change the render")
    refused("POST", url, 400, [1])
    refused("POST", url, 413, {"settings": {"padding": "x" * 70000}})
    refused("POST", f"{ROUTE_BASE}/preset/nonsense/Mine", 404, {"settings": {}})
    client.json("DELETE", url)
    if not np.array_equal(render(), before):
        raise CheckFailure("H7: without the override the built-in preset did not render again")
    refused("DELETE", url, 409)
    return {"legacy_copied": True, "override_rendered": True}


# ---------------------------------------------------------------- serve


def serve(client: Client, process: subprocess.Popen, directories: dict, stop_file: Path, cap: float) -> dict:
    """Keep the isolated host up for a manual browser checklist, until the stop file or the cap."""
    Image.fromarray(input_pixels(), "RGB").save(directories["input"] / INPUT_NAME)
    print(f"SERVING {client.base}/", flush=True)
    print(f"input image: {INPUT_NAME}; stop with the file {stop_file}; cap {cap:.0f} s", flush=True)
    begin = time.monotonic()
    while True:
        if process.poll() is not None:
            raise CheckFailure(f"the host exited with code {process.returncode} while serving")
        if stop_file.exists():
            stopped_by = "stop file"
        elif time.monotonic() - begin >= cap:
            stopped_by = "cap"
        else:
            time.sleep(0.5)
            continue
        return {"url": client.base, "stopped_by": stopped_by}


# ---------------------------------------------------------------- check H8: exact preview


H8_INPUT_NAME = "e2e_h8.png"  # its own picture: a cached execution would report an earlier check's token
H8_WIDE_NAME = "e2e_h8_wide.png"  # a long edge over the preview's 1024, so its frame is stored at source size
H8_REGION = {"x": 1101, "y": 3, "w": 120, "h": 50}


def h8_regions(client: Client, loaded, directories: dict, class_type: str) -> list[str]:
    """The full-resolution view on the live host: one rendered region and one original region."""
    node_type = golden_cases.NODE_TYPES[0]
    wide = np.tile(input_pixels(), (1, 13, 1))
    Image.fromarray(wide, "RGB").save(directories["input"] / H8_WIDE_NAME)
    preset, raw = golden_cases.node_inputs(loaded, node_type, {})
    prompt = {
        "1": {"class_type": "LoadImage", "inputs": {"image": H8_WIDE_NAME}},
        "899": {"class_type": class_type, "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw}},
        "2": {"class_type": "SaveImage", "inputs": {"images": ["899", 0], "filename_prefix": "e2e_wide"}},
    }
    outputs = queue_and_wait(client, prompt)
    entries = outputs.get("899", {}).get("filmhouse_preview", [])
    if not entries:
        return ["the wide run reports no preview token"]
    token = entries[0]["token"]
    entry = outputs["2"]["images"][0]
    saved = np.asarray(Image.open(directories["output"] / entry["subfolder"] / entry["filename"]).convert("RGB"))
    x, y, w, h = (H8_REGION[key] for key in "xywh")
    settings = loaded.core.resolve_node_settings(preset, raw, node_type)
    outside = {**H8_REGION, "x": wide.shape[1] - 1}
    render, original = f"{ROUTE_BASE}/render/{token}", f"{ROUTE_BASE}/preview/{token}?kind=original&region="
    requests = (
        ("POST", render, {"node_type": node_type, "settings": settings, "region": H8_REGION}, saved, 1),
        ("GET", f"{original}{x},{y},{w},{h}", None, wide, 0),
        ("POST", render, {"node_type": node_type, "settings": settings, "region": outside}, None, 0),
        ("GET", f"{original}{outside['x']},{y},{w},{h}", None, None, 0),
    )
    failures = []
    for method, path, body, source, tolerance in requests:
        status, png = client.request(method, path, body)
        expected = 400 if source is None else 200
        if status != expected:
            failures.append(f"{method} {path} answered {status}, not {expected}")
        elif source is not None:
            shown = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
            crop = source[y : y + h, x : x + w]
            if shown.shape != crop.shape or np.abs(shown.astype(np.int16) - crop.astype(np.int16)).max() > tolerance:
                failures.append(f"{method} {path}: the region is not that part of the frame")
    return failures


def check_h8(client: Client, loaded, directories: dict) -> dict:
    """The exact preview on the live host: the render route of each node against the image its run saved."""
    Image.fromarray(input_pixels()[::-1].copy(), "RGB").save(directories["input"] / H8_INPUT_NAME)
    class_types = {cls.NODE_TYPE: name for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items()}
    results, failures = [], []
    for index, node_type in enumerate(golden_cases.NODE_TYPES):
        preset, raw = golden_cases.node_inputs(loaded, node_type, {})
        node_id = str(800 + index)
        prompt = {
            "1": {"class_type": "LoadImage", "inputs": {"image": H8_INPUT_NAME}},
            node_id: {
                "class_type": class_types[node_type],
                "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw},
            },
            "2": {"class_type": "SaveImage", "inputs": {"images": [node_id, 0], "filename_prefix": f"e2e_{node_id}"}},
        }
        outputs = queue_and_wait(client, prompt)
        entries = outputs.get(node_id, {}).get("filmhouse_preview", [])
        if not entries:
            raise CheckFailure(f"H8: {node_type} reports no preview token")
        entry = outputs["2"]["images"][0]
        saved = np.asarray(Image.open(directories["output"] / entry["subfolder"] / entry["filename"]).convert("RGB"))
        path = f"{ROUTE_BASE}/render/{entries[0]['token']}"
        body = {"node_type": node_type, "settings": loaded.core.resolve_node_settings(preset, raw, node_type)}
        status, png = client.request("POST", path, body)
        if status != 200:
            raise CheckFailure(f"H8: {node_type}: the render route answered {status}: {png[:300]!r}")
        shown = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
        if shown.shape != saved.shape:
            raise CheckFailure(f"H8: {node_type}: the render has shape {shown.shape}, the saved image {saved.shape}")
        difference = np.abs(shown.astype(np.int16) - saved.astype(np.int16))
        worst = int(difference.max())
        results.append({"node_type": node_type, "max": worst, "differing": int(np.count_nonzero(difference))})
        # SaveImage truncates and the preview rounds: at most one step apart.
        if worst > 1:
            failures.append(f"{node_type}: {worst}/255")
    other = golden_cases.NODE_TYPES[0]
    refusals = (
        (f"{ROUTE_BASE}/render/{'A' * 22}", {"node_type": other, "settings": {}}, 404),
        (path, {"node_type": other, "settings": {}}, 409),
    )
    for route, body, expected in refusals:
        status, _ = client.request("POST", route, body)
        if status != expected:
            failures.append(f"POST {route} answered {status}, not {expected}")
    failures += h8_regions(client, loaded, directories, class_types[golden_cases.NODE_TYPES[0]])
    if failures:
        raise CheckFailure("H8: " + "; ".join(failures))
    return {"cases": results}


# ---------------------------------------------------------------- run


def run_checks(client: Client, loaded, directories: dict, log_path: Path, root: Path, options, report: dict) -> None:
    expected = expected_schema(loaded)
    if options.negative_control:
        # A node that cannot exist: H0 must fail.
        expected[f"{NODE_PREFIX}NegativeControl"] = expected[f"{NODE_PREFIX}Sharpness"]
    checks = {"H0": lambda: check_h0(client, expected, log_path, root)}
    if not options.negative_control:
        checks["H1"] = lambda: check_h1(client, loaded, directories)
        if not options.gpu:
            checks["H2"] = lambda: check_h2(client, loaded, directories, report["checks"]["H1"])
        checks["H3"] = lambda: check_h3(client, loaded, directories)
        if not options.gpu:
            checks["H4"] = lambda: check_h4(client, loaded, directories)
            checks["H5"] = lambda: check_h5(client, loaded, directories)
            checks["H6"] = lambda: check_h6(client, loaded, directories)
            checks["H7"] = lambda: check_h7(client, loaded, directories)
            checks["H8"] = lambda: check_h8(client, loaded, directories)
    for name, check in checks.items():
        begin = time.monotonic()
        detail = check()
        report["checks"][name] = {"result": "PASS", "seconds": round(time.monotonic() - begin, 1), **detail}
        print(f"{name}: PASS ({report['checks'][name]['seconds']} s)", flush=True)


def run(options, environ: dict, evidence: Path, report: dict) -> None:
    """The host run, inside a before/after check of the checkout's `__pycache__` directories (acceptance 3)."""
    config = preflight(environ)
    walk_started = time.perf_counter()
    try:
        before = pycache_state(config["root"])
        before_seconds = time.perf_counter() - walk_started
    except OSError as error:
        raise EnvironmentFailure(f"cannot read the host checkout's __pycache__ directories: {error}") from error
    try:
        run_host(options, environ, evidence, report, config)
    except BaseException:
        check_pycache(report, config["root"], before, before_seconds, fail=False)
        raise
    check_pycache(report, config["root"], before, before_seconds, fail=True)


def run_host(options, environ: dict, evidence: Path, report: dict, config: dict) -> None:
    env = host_environment(config["python"], environ)
    report["host"] = {
        "revision": config["revision"],
        "modified_tracked_files": config["modified_tracked_files"],
        **host_info(config["python"], env),
    }
    if options.gpu:
        report["gpu"] = gpu_info(config["python"], env)
        if report["gpu"] is None:
            report["checks"]["gpu"] = {"result": "unavailable"}
            print("GPU run: unavailable (no CUDA in the host environment)")
            return

    with tempfile.TemporaryDirectory(prefix="filmhouse-e2e-", ignore_cleanup_errors=True) as tmp:
        # Every host-interpreter child below gets this env. The cache directory is a sibling of `base` (the host's
        # --base-directory), never inside the checkout, and goes away with the temporary directory.
        cache_dir = Path(tmp) / "numba-cache"
        env, numba_source = with_numba_cache(env, cache_dir)
        if numba_source == "run":
            cache_dir.mkdir()
        report["numba_cache"] = {
            "dir": next(value for key, value in env.items() if key.upper() == "NUMBA_CACHE_DIR"),
            "source": numba_source,
        }
        base = Path(tmp) / "base"
        base.mkdir()
        directories = make_directories(base)
        report["package"] = package_hashes(directories["package"])
        if options.expect_commit:
            differing = differs_from_commit(directories["package"], report["package"], options.expect_commit)
            report["expected_commit"] = {"commit": options.expect_commit, "differing": differing}
            if differing:
                raise EnvironmentFailure(f"the package differs from {options.expect_commit}: {differing}")
        (Path(tmp) / "reference").mkdir()
        loaded = load_package(Path(tmp) / "reference")
        if not (options.serve or options.gpu or options.negative_control):
            plant_legacy_preset(directories["package"])
            plant_legacy_preset(loaded.root)  # so that H0 expects its name in the preset list
        log_path = evidence / "host.log"
        if options.vhs_dir:
            report["video_nodes"] = copy_video_nodes(options.vhs_dir, options.vhs_revision, base / "custom_nodes")
        if options.video_fixtures:
            report["video_fixtures"] = make_video_fixtures(config["python"], env, directories["input"])
            print(f"video fixtures: {report['video_fixtures']}", flush=True)
        check_no_extra_paths(config["root"])
        process = None
        try:
            for attempt in (1, 2):
                port = free_port()
                command = host_command(config["python"], config["root"], directories, port, options.gpu)
                report["port"], report["command"] = port, command
                process = start_host(command, env, base, log_path)
                client = Client(port)
                try:
                    report["system_stats"] = wait_ready(client, process)
                    break
                except EnvironmentFailure:
                    stop_host(process)
                    log = log_path.read_text(encoding="utf-8", errors="replace")
                    if attempt == 2 or not re.search(r"10048|address already in use", log, re.IGNORECASE):
                        raise
            if options.serve:
                detail = serve(client, process, directories, evidence / "stop", options.serve_cap)
                report["checks"]["serve"] = {"result": "STOPPED", **detail}
            else:
                run_checks(client, loaded, directories, log_path, config["root"], options, report)
        finally:
            if process is not None:
                stop_host(process)
                report["leftover_processes"] = leftover_processes(Path(tmp).name)
        if report.get("leftover_processes"):
            raise CheckFailure(f"processes of this run are still alive: {report['leftover_processes']}")


def main(argv: list[str] | None = None, environ: dict | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--gpu", action="store_true", help="start the host without --cpu and run H0, H1 and H3")
    parser.add_argument("--negative-control", action="store_true", help="expect a missing node; H0 must fail")
    parser.add_argument(
        "--serve",
        action="store_true",
        help="run no check: keep the isolated CPU host up for the browser checklist until <evidence>/stop exists",
    )
    parser.add_argument("--serve-cap", type=float, default=SERVE_CAP, help="seconds; default %(default)s")
    parser.add_argument("--video-fixtures", action="store_true", help="with --serve: write test videos into input")
    parser.add_argument(
        "--vhs-dir",
        type=Path,
        help="with --serve: a VideoHelperSuite checkout the isolated host also loads, at --vhs-revision",
    )
    parser.add_argument("--vhs-revision", help="the commit --vhs-dir must be at; required with it")
    parser.add_argument("--expect-commit", help="fail unless the packaged files are those of this commit")
    parser.add_argument("--evidence-dir", type=Path, help="default: .tmp/evidence/<yymmdd>-host-e2e/<HHMMSS>")
    options = parser.parse_args(argv)
    if options.serve and (options.gpu or options.negative_control):
        parser.error("--serve runs no check: it does not combine with --gpu or --negative-control")
    if (options.video_fixtures or options.vhs_dir) and not options.serve:
        parser.error("--video-fixtures and --vhs-dir belong to --serve")
    if bool(options.vhs_dir) != bool(options.vhs_revision):
        parser.error("--vhs-dir and --vhs-revision go together")
    if options.vhs_revision and not re.fullmatch(r"[0-9a-fA-F]{7,40}", options.vhs_revision):
        parser.error("--vhs-revision must be a commit id of 7 to 40 hex digits")
    if not 0 < options.serve_cap <= SERVE_CAP:
        parser.error(f"--serve-cap must be above 0 and at most {SERVE_CAP:.0f}")

    now = datetime.datetime.now().astimezone()
    evidence = options.evidence_dir or REPO_ROOT / ".tmp" / "evidence" / f"{now:%y%m%d}-host-e2e" / f"{now:%H%M%S}"
    evidence.mkdir(parents=True, exist_ok=True)
    report = {"started": now.isoformat(timespec="seconds"), "gpu_requested": options.gpu, "checks": {}}
    begin = time.monotonic()
    try:
        run(options, dict(os.environ if environ is None else environ), evidence, report)
        code = EXIT_PASS
    except EnvironmentFailure as error:
        code, report["error"] = EXIT_ENVIRONMENT, str(error)
    except (CheckFailure, OSError, subprocess.SubprocessError, KeyError, IndexError, TypeError, ValueError) as error:
        # The last four are an answer from the host in an unexpected shape: still write the evidence.
        code, report["error"] = EXIT_CHECK_FAILURE, f"{type(error).__name__}: {error}"
    report["seconds"] = round(time.monotonic() - begin, 1)
    report["exit_code"] = code
    (evidence / "evidence.json").write_text(json.dumps(report, indent=2), encoding="utf-8", newline="\n")
    if "error" in report:
        print(report["error"])
    print(f"host E2E exit code {code} after {report['seconds']} s; evidence: {evidence}")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
