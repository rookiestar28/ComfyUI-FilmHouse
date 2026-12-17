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
# The public documents: their prose has no repository-internal term and no item or decision code.
PUBLIC_DOCS = (
    "README.md",
    "CHANGELOG.md",
    "NOTICE.md",
    "tests/TEST_SOP.md",
    "tests/E2E_TESTING_SOP.md",
    "tests/E2E_TESTING_NOTICE.md",
    "tests/CI_TEST_MATRIX.md",
)
INTERNAL_WORDS = re.compile(
    r"\b(?:lanes?|goldens?|owner|reviewer|planner|implementer|roadmap|checkpoint|AGENTS|collaboration mode)\b",
    re.IGNORECASE,
)
INTERNAL_STRINGS = (".planning", "reference/")
# Case-sensitive: an item or decision code such as an M-number, never ordinary text.
INTERNAL_CODES = re.compile(
    r"(?<![A-Za-z0-9-])(?:M[0-9]+-[0-9]+|OD-[0-9]+|NAME-[0-9]|RUNTIME-[0-9]|BATCH-[0-9]+|FH-[A-Z0-9]+|UI-[0-9]+"
    r"|LICENSE-[0-9]|REF-[0-9]+)(?![A-Za-z0-9])"
)
# README: each of these chapters opens with a product screenshot.
CORE_CHAPTERS = ("Nodes", "Nodes 2.0", "The APP", "Presets")
IMAGE_DIR = "docs/images"
IMAGE_MAX_BYTES = 600_000
IMAGE_MAX_SIZE = (1480, 900)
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


def prose(text: str) -> str:
    """The text without fenced code blocks and code spans, line for line: identifiers and paths may be quoted there."""
    text = re.sub(r"(?ms)^(```|~~~).*?^\1[^\n]*$", lambda found: "\n" * found.group(0).count("\n"), text)
    return re.sub(r"(`+)(?:(?!\1).)+?\1", "", text)


def heading_slug(title: str) -> str:
    """GitHub's anchor for a heading: lowercase, punctuation dropped, spaces to hyphens."""
    title = re.sub(r"[`*_]|\[([^\]]*)\]\([^)]*\)", lambda found: found.group(1) or "", title).strip().lower()
    return re.sub(r" ", "-", re.sub(r"[^\w\- ]", "", title))


def headings(text: str) -> list[tuple[int, str]]:
    return [
        (len(m.group(1)), m.group(2).strip())
        for m in re.finditer(r"(?m)^(#{1,6})\s+(.+?)\s*#*\s*$", prose_blocks(text))
    ]


def prose_blocks(text: str) -> str:
    """The text without fenced code blocks only (headings inside a fence are not headings)."""
    return re.sub(r"(?ms)^(```|~~~).*?^\1[^\n]*$", lambda found: "\n" * found.group(0).count("\n"), text)


def png_problems(path: Path) -> list[str]:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return [f"{path.name}: not a PNG"]
    width, height = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    problems = []
    if len(data) > IMAGE_MAX_BYTES:
        problems.append(f"{path.name}: {len(data)} bytes, over {IMAGE_MAX_BYTES}")
    if width > IMAGE_MAX_SIZE[0] or height > IMAGE_MAX_SIZE[1]:
        problems.append(f"{path.name}: {width}x{height}, over {IMAGE_MAX_SIZE[0]}x{IMAGE_MAX_SIZE[1]}")
    if any(tag in data for tag in (b"tEXt", b"iTXt", b"zTXt")):
        problems.append(f"{path.name}: carries a text chunk")
    return problems


def readme_problems(root: Path) -> list[str]:
    text = (root / "README.md").read_text(encoding="utf-8")
    found = headings(text)
    problems = []
    if not found or found[0][0] != 1:
        problems.append("README.md: the first heading must be the title")
    chapters = [title for level, title in found if level == 2]
    if not chapters or chapters[0] != "Contents":
        problems.append("README.md: `## Contents` must be the first chapter")
    for level, title in found:
        if re.search(r"last update|updated", title, re.IGNORECASE):
            problems.append(f"README.md: no `{title}` heading")
    slugs: dict[str, int] = {}
    anchors = set()
    for _, title in found:
        slug = heading_slug(title)
        anchors.add(slug if slug not in slugs else f"{slug}-{slugs[slug]}")
        slugs[slug] = slugs.get(slug, 0) + 1
    contents = re.search(r"(?ms)^## Contents\s*$(.*?)(?=^## |\Z)", prose_blocks(text))
    listed = re.findall(r"\]\(#([^)]+)\)", contents.group(1)) if contents else []
    problems += [f"README.md: the contents link #{anchor} has no heading" for anchor in listed if anchor not in anchors]
    for title in chapters:
        if title != "Contents" and heading_slug(title) not in listed:
            problems.append(f"README.md: the contents omit the chapter `{title}`")
    image_files = {path.name for path in (root / IMAGE_DIR).glob("*.png")} if (root / IMAGE_DIR).is_dir() else set()
    used = set(re.findall(rf"{IMAGE_DIR}/([\w.\-]+\.png)", text))
    problems += [f"README.md: the image {name} does not exist" for name in sorted(used - image_files)]
    problems += [f"README.md: the image {name} is not used" for name in sorted(image_files - used)]
    intro = text.split("\n## ", 1)[0]
    if not re.search(rf"{IMAGE_DIR}/[\w.\-]+\.png", intro):
        problems.append("README.md: the hero image is missing before the first chapter")
    sections = dict(re.findall(r"(?ms)^## (.+?)\s*$\n(.*?)(?=^## |\Z)", prose_blocks(text)))
    for chapter in CORE_CHAPTERS:
        body = sections.get(chapter)
        first = next((line for line in (body or "").splitlines() if line.strip()), "")
        if body is None:
            problems.append(f"README.md: the core chapter `{chapter}` is missing")
        elif not re.search(rf"{IMAGE_DIR}/[\w.\-]+\.png", first):
            problems.append(f"README.md: the core chapter `{chapter}` must open with its screenshot")
    for name in sorted(image_files):
        problems += png_problems(root / IMAGE_DIR / name)
    return problems


def prose_problems(root: Path = REPO_ROOT, names: tuple[str, ...] = PUBLIC_DOCS) -> list[str]:
    """Internal terms and item codes in the prose of the public documents, as `path:line: text`."""
    problems = []
    for name in names:
        text = (root / name).read_text(encoding="utf-8")
        for number, line in enumerate(prose(text).splitlines(), 1):
            hit = INTERNAL_WORDS.search(line) or INTERNAL_CODES.search(line)
            hit = hit or next((re.search(re.escape(item), line) for item in INTERNAL_STRINGS if item in line), None)
            if hit:
                problems.append(f"{name}:{number}: {hit.group(0)}")
    return problems


def docs_problems(root: Path = REPO_ROOT, names: tuple[str, ...] = PUBLIC_DOCS) -> list[str]:
    """The prose rule, then the README rules."""
    return prose_problems(root, names) + (readme_problems(root) if "README.md" in names else [])


def stage_docs(work: Path, env: dict) -> str:
    problems = docs_problems()
    if problems:
        raise StageFailed(f"{len(problems)} hits: {'; '.join(problems[:20])}")
    return f"{len(PUBLIC_DOCS)} public documents: no internal term or item code in the prose; README structure"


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
    "docs": stage_docs,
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
