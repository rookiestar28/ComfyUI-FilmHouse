"""Full Gate: run every stage in order and stop at the first failure.

Nothing is written into the working tree: coverage data, pytest files, the secrets baseline copy and
the web syntax-check copies live in a temporary directory, and the gate fails if a file in the tree
changed while it ran.
"""

from __future__ import annotations

import argparse
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
from importlib import metadata
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
PRODUCTION_RULES = "E9,F63,F7,F82,F401"
# Top-level directories that may change while the gate runs (other tools and sessions write there).
UNWATCHED = {".git", ".venv", ".venv-wsl", ".tmp", ".planning", "reference"}
# The names of the upstream project live in this git-ignored file only, so no tracked file spells them.
NAMES_PATTERN_FILE = REPO_ROOT / ".planning" / "release_names_pattern.txt"
# Files that name the upstream project on purpose: the license text and the attribution notice.
NAMES_ALLOWED = ("LICENSE", "NOTICE.md")
PACKAGES = ("torch", "numpy", "Pillow", "aiohttp", "pytest", "pytest-cov", "ruff", "detect-secrets")


class StageFailed(Exception):
    pass


def run(command: list, env: dict) -> None:
    parts = [str(part) for part in command]
    result = subprocess.run(parts, cwd=REPO_ROOT, env=env, check=False)
    if result.returncode != 0:
        raise StageFailed(f"exit code {result.returncode} from: {' '.join(parts[:6])}")


def git_files(*args: str, root: Path = REPO_ROOT) -> list[str]:
    command = ["git", "ls-files", "-z", *args]
    output = subprocess.run(command, cwd=root, capture_output=True, check=True).stdout
    return [name for name in output.decode("utf-8").split("\0") if name]


def python(*args) -> list:
    return [sys.executable, "-B", *args]


def stage_hygiene(work: Path, env: dict) -> str:
    run(["git", "diff", "--check"], env)
    run(["git", "diff", "--cached", "--check"], env)
    denied = git_files("-ci", "--exclude-per-directory=.gitignore")
    if denied:
        raise StageFailed(f"tracked files match .gitignore: {denied}")
    files = [
        name
        for name in git_files("-co", "--exclude-standard")
        if not name.endswith(".npz") and name != ".secrets.baseline" and (REPO_ROOT / name).is_file()
    ]
    baseline = work / "secrets.baseline"
    shutil.copy2(REPO_ROOT / ".secrets.baseline", baseline)  # the hook may rewrite its baseline
    run(python("-m", "detect_secrets.pre_commit_hook", "--baseline", baseline, *files), env)
    return f"{len(files)} files scanned for secrets"


def names_problems(pattern: str, root: Path = REPO_ROOT) -> list[str]:
    """Where the upstream names appear in a tracked or new file (`path:line`) or in a file path. The tree is read, not changed."""
    compiled = re.compile(pattern, re.IGNORECASE)
    problems = [f"path: {name}" for name in git_files("-co", "--exclude-standard", root=root) if compiled.search(name)]
    excluded = [f":(exclude){name}" for name in NAMES_ALLOWED]
    result = subprocess.run(
        ["git", "grep", "-I", "-n", "-i", "-E", "--untracked", "-e", pattern, "--", ".", *excluded],
        cwd=root,
        capture_output=True,
        check=False,
    )
    if result.returncode not in (0, 1):
        raise StageFailed(f"git grep failed with exit code {result.returncode}")
    for line in result.stdout.decode("utf-8", errors="replace").splitlines():
        name, number, _ = line.split(":", 2)
        problems.append(f"{name}:{number}")
    return problems


def stage_names(work: Path, env: dict) -> str:
    if not NAMES_PATTERN_FILE.is_file():
        return "SKIPPED (no local pattern file)"
    pattern = NAMES_PATTERN_FILE.read_text(encoding="utf-8").strip()
    if not pattern:
        raise StageFailed("the local pattern file is empty")
    problems = names_problems(pattern)
    if problems:
        raise StageFailed(f"{len(problems)} upstream-name hits: {', '.join(problems[:20])}")
    return "no upstream name in any tracked or new file or path (LICENSE and NOTICE.md excepted)"


def stage_lint(work: Path, env: dict) -> str:
    ruff = python("-m", "ruff")
    production = sorted(path.name for path in REPO_ROOT.glob("*.py"))
    run([*ruff, "check", "--no-cache", "--select", PRODUCTION_RULES, *production], env)
    run([*ruff, "check", "--no-cache", "tests", "scripts"], env)
    run([*ruff, "format", "--no-cache", "--check", "tests", "scripts"], env)
    return f"errors and unused imports on {len(production)} production files"


def stage_web(work: Path, env: dict) -> str:
    node = shutil.which("node")
    if node is None:
        return "SKIPPED: Node.js not found"
    sources = sorted((REPO_ROOT / "web").rglob("*.js"))
    if not sources:
        raise StageFailed("no web/*.js file found")
    for index, source in enumerate(sources):
        # As `.js`, `node --check` accepts a broken ES module; check an `.mjs` copy.
        copy = work / f"{index}_{source.stem}.mjs"
        shutil.copyfile(source, copy)
        run([node, "--check", copy], env)
    version = subprocess.run([node, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    return f"{len(sources)} file(s), Node {version}"


def stage_js(work: Path, env: dict) -> str:
    node = shutil.which("node")
    if node is None:
        return "SKIPPED: Node.js not found"
    suites = sorted((REPO_ROOT / "tests" / "js").glob("*.test.mjs"))
    if not suites:
        raise StageFailed("no tests/js/*.test.mjs file found")
    parity = REPO_ROOT / "tests" / "js" / "preview_parity.test.mjs"
    if parity not in suites:
        raise StageFailed(f"{parity.name} not found")
    export = work / "parity"
    run(python("scripts/export_parity_fixtures.py", export), env)
    env = {**env, "FILMHOUSE_PARITY_DIR": str(export)}
    run([node, "--test", *(suite for suite in suites if suite != parity)], env)
    run_without_skips([node, "--test", "--test-reporter=tap", parity], env)
    return f"{len(suites)} node:test file(s); preview parity enforced"


def run_without_skips(command: list, env: dict) -> None:
    """A node:test run with the TAP reporter that must also report no skipped test: inside the gate the
    parity report has its export, so a skip means it did not run."""
    parts = [str(part) for part in command]
    result = subprocess.run(
        parts, cwd=REPO_ROOT, env=env, capture_output=True, encoding="utf-8", errors="replace", check=False
    )
    print(result.stdout + result.stderr, flush=True)
    if result.returncode != 0:
        raise StageFailed(f"exit code {result.returncode} from: {' '.join(parts[:6])}")
    if not re.search(r"^# skipped 0$", result.stdout, re.MULTILINE):
        raise StageFailed(f"a test was skipped or no summary was printed: {parts[-1]}")


def stage_tests(work: Path, env: dict) -> str:
    env = {**env, "COVERAGE_FILE": str(work / ".coverage")}
    coverage = ["--cov", "--cov-config=.coveragerc", "--cov-report=term"]
    run(python("-m", "pytest", "-q", f"--basetemp={work / 'pytest'}", *coverage), env)
    return "coverage recorded above (no threshold)"


def stage_goldens(work: Path, env: dict) -> str:
    run(python("scripts/generate_goldens.py", "--check"), env)
    return ""


def stage_import(work: Path, env: dict) -> str:
    run(python("-c", "import sys; sys.path.insert(0, 'tests'); import harness; harness.check_import()"), env)
    return ""


def stage_bench(work: Path, env: dict) -> str:
    run(python("scripts/benchmark.py", "--quick", "--output", work / "bench"), env)
    return "smoke mode: every case once at 256x256, no timing checked"


def stage_host(work: Path, env: dict) -> str:
    run(python("scripts/run_comfyui_e2e.py"), env)
    return "evidence under .planning/evidence/"


STAGES = {
    "hygiene": stage_hygiene,
    "names": stage_names,
    "lint": stage_lint,
    "web": stage_web,
    "js": stage_js,
    "tests": stage_tests,
    "goldens": stage_goldens,
    "import": stage_import,
    "bench": stage_bench,
    "host": stage_host,
}
# Stages that need a real ComfyUI host: run only when asked for (tests/E2E_TESTING_SOP.md).
OPTIONAL_STAGES = {"host"}


def snapshot() -> dict[str, tuple[int, int]]:
    state = {}
    for directory, names, files in os.walk(REPO_ROOT):
        if Path(directory) == REPO_ROOT:
            names[:] = [name for name in names if name not in UNWATCHED]
        for name in files:
            path = Path(directory, name)
            stat = path.stat()
            state[path.relative_to(REPO_ROOT).as_posix()] = (stat.st_size, stat.st_mtime_ns)
    return state


def versions() -> str:
    found = [f"Python {platform.python_version()}"]
    for name in PACKAGES:
        try:
            found.append(f"{name} {metadata.version(name)}")
        except metadata.PackageNotFoundError:
            found.append(f"{name} missing")
    return ", ".join(found)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", nargs="+", choices=STAGES, help="run some stages; the result is not a Full Gate")
    parser.add_argument("--with-host", action="store_true", help="also run the real ComfyUI host lanes")
    args = parser.parse_args()

    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8"}
    if args.only is not None:
        selected = [name for name in STAGES if name in args.only]
    else:
        selected = [name for name in STAGES if args.with_host or name not in OPTIONAL_STAGES]
    results = {name: ("not run", 0.0, "") for name in selected}
    before = snapshot()
    started = time.perf_counter()
    failed = False

    with tempfile.TemporaryDirectory(prefix="filmhouse-gate-") as tmp:
        for name in selected:
            print(f"\n=== {name}", flush=True)
            work = Path(tmp) / name
            work.mkdir()
            begin = time.perf_counter()
            try:
                note = STAGES[name](work, env)
                status = "SKIP" if note.startswith("SKIPPED") else "PASS"
            except (StageFailed, subprocess.CalledProcessError, OSError) as exc:
                note, status, failed = str(exc), "FAIL", True
            results[name] = (status, time.perf_counter() - begin, note)
            if failed:
                break

    after = snapshot()
    changed = sorted(path for path in before.keys() | after.keys() if before.get(path) != after.get(path))

    print("\n=== summary")
    print(f"platform: {platform.platform()}")
    print(f"versions: {versions()}")
    for name, (status, seconds, note) in results.items():
        print(f"{name:8} {status:7} {seconds:7.1f}s  {note}")
    if changed:
        failed = True
        print(f"working tree changed during the gate: {changed[:20]}")
    else:
        print("working tree unchanged")
    verdict = "FAIL" if failed else "PASS" if args.only is None else "PASS (partial run, not a Full Gate)"
    print(f"total {time.perf_counter() - started:.1f}s\nFULL GATE: {verdict}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
