#!/usr/bin/env python3
"""Check the Comfy Registry metadata and the publish workflow without publishing anything.

Standard library only (``tomllib``, Python 3.11+). It spells no upstream name: when the git-ignored local pattern file
exists, the metadata files are also checked against it.
"""

from __future__ import annotations

import argparse
import re
import sys
import tomllib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
EXPECTED_NAME = "comfyui-filmhouse"
EXPECTED_PUBLISHER_ID = "rookiestar"
EXPECTED_DISPLAY_NAME = "ComfyUI-FilmHouse"
EXPECTED_OWNER = "rookiestar28"
EXPECTED_REPOSITORY = f"https://github.com/{EXPECTED_OWNER}/ComfyUI-FilmHouse"
EXPECTED_URLS = {
    "Repository": EXPECTED_REPOSITORY,
    "Documentation": f"{EXPECTED_REPOSITORY}#readme",
    "Bug Tracker": f"{EXPECTED_REPOSITORY}/issues",
}
EXPECTED_DESCRIPTION = (
    "Pro-grade cinematic finishing for ComfyUI. 16 GPU-accelerated nodes for sharpening, color grading, "
    "tone mapping and film grain, each with a built-in live-preview editor and presets."
)
NAMES_PATTERN_FILE = REPO_ROOT / ".planning" / "release_names_pattern.txt"
CHECKOUT_PIN = re.compile(r"(?m)^\s*uses:\s*actions/checkout@[0-9a-f]{40}\b")
PUBLISH_PIN = re.compile(r"(?m)^\s*uses:\s*Comfy-Org/publish-node-action@[0-9a-f]{40}\b")
FLOATING_ACTION = re.compile(r"(?m)^\s*uses:\s*[\w./-]+@(?![0-9a-f]{40}\b)\S+")
JOB_GUARD = re.compile(
    r"(?m)^\s*if:\s*\$\{\{\s*github\.repository_owner == 'rookiestar28'\s*&&\s*github\.ref == 'refs/heads/main'\s*\}\}\s*$"
)
PERMISSIONS = re.compile(r"(?ms)^permissions:\s*\n\s+contents:\s*read\s*$")
PUBLISH_CONDITION = "steps.publish_guard.outputs.should_publish == 'true'"


def validate_pyproject(root: Path) -> list[str]:
    path = root / "pyproject.toml"
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as error:
        return [f"pyproject.toml cannot be read: {error}"]
    project, comfy = data.get("project", {}), data.get("tool", {}).get("comfy", {})
    errors = []
    name = project.get("name")
    if name != EXPECTED_NAME:
        errors.append(f"[project].name must be {EXPECTED_NAME!r}.")
    if not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,98}", name) or "--" in name:
        errors.append("[project].name must be a valid registry node id.")
    version = project.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        errors.append("[project].version must use X.Y.Z.")
    if project.get("description") != EXPECTED_DESCRIPTION:
        errors.append("[project].description must be the product description.")
    if project.get("license") != {"file": "LICENSE"}:
        errors.append('[project].license must be exactly { file = "LICENSE" }.')
    if not (root / "LICENSE").is_file():
        errors.append("LICENSE must exist.")
    urls = data.get("project", {}).get("urls", {})
    for key, expected in EXPECTED_URLS.items():
        if urls.get(key) != expected:
            errors.append(f"[project.urls].{key} must be {expected!r}.")
    if comfy.get("PublisherId") != EXPECTED_PUBLISHER_ID:
        errors.append(f"[tool.comfy].PublisherId must be {EXPECTED_PUBLISHER_ID!r}.")
    if comfy.get("DisplayName") != EXPECTED_DISPLAY_NAME:
        errors.append(f"[tool.comfy].DisplayName must be {EXPECTED_DISPLAY_NAME!r}.")
    if comfy.get("Icon") != "":
        errors.append('[tool.comfy].Icon must be "".')
    return errors


def validate_workflow(root: Path) -> list[str]:
    path = root / ".github" / "workflows" / "publish.yml"
    if not path.is_file():
        return [".github/workflows/publish.yml is required."]
    text = path.read_text(encoding="utf-8")
    errors = []
    if not CHECKOUT_PIN.search(text):
        errors.append("The checkout action must be pinned to a 40-character commit.")
    if not PUBLISH_PIN.search(text):
        errors.append("The publish action must be pinned to a 40-character commit.")
    if FLOATING_ACTION.search(text):
        errors.append("Every action must be pinned to a commit; no floating tag or branch.")
    if not JOB_GUARD.search(text):
        errors.append("The job must run only for the repository owner's main branch.")
    if not PERMISSIONS.search(text) or re.search(r":\s*write\b", text):
        errors.append("The workflow must grant `contents: read` and nothing writable.")
    if not re.search(r"(?m)^\s*persist-credentials:\s*false\s*$", text):
        errors.append("The checkout step must set persist-credentials: false.")
    if "secrets.REGISTRY_ACCESS_TOKEN" not in text:
        errors.append("The publish step must use the REGISTRY_ACCESS_TOKEN secret.")
    if "pull_request_target" in text or not re.search(r"(?ms)^\s*branches:\s*\n\s*-\s*main\s*\n\s*paths:", text):
        errors.append("The workflow must run on a push to main (pyproject.toml) or by hand only.")
    publish = text.find("Comfy-Org/publish-node-action@")
    for script in ("scripts/validate_registry_metadata.py", "scripts/registry_publish_guard.py"):
        position = text.find(script)
        if position < 0 or (publish >= 0 and position > publish):
            errors.append(f"{script} must run before the publish step.")
    if PUBLISH_CONDITION not in text:
        errors.append("The publish step must run only when the guard says so.")
    return errors


def validate_names(root: Path, pattern_file: Path | None = None) -> list[str]:
    """The metadata files carry no upstream name. The names come from the local, git-ignored pattern file."""
    pattern_file = NAMES_PATTERN_FILE if pattern_file is None else pattern_file
    if not pattern_file.is_file():
        return []
    pattern = re.compile(pattern_file.read_text(encoding="utf-8").strip(), re.IGNORECASE)
    errors = []
    for relative in ("pyproject.toml", ".github/workflows/publish.yml"):
        path = root / relative
        if path.is_file() and pattern.search(path.read_text(encoding="utf-8")):
            errors.append(f"{relative} carries an upstream name.")
    return errors


def validate_repository(root: Path, pattern_file: Path | None = None) -> list[str]:
    return [*validate_pyproject(root), *validate_workflow(root), *validate_names(root, pattern_file)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=str(REPO_ROOT), help="Repository root to validate.")
    args = parser.parse_args(argv)
    errors = validate_repository(Path(args.root).resolve())
    for error in errors:
        print(f"ERROR: {error}", file=sys.stderr)
    if errors:
        return 1
    print("Registry metadata validation passed; nothing was published.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
