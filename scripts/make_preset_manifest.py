"""Write presets/bundled_manifest.json: the digest of every shipped preset's normalized settings, by
which an install's changed copy is recognized as the user's own.

Run it after a preset file, or a normalize_settings change that alters a digest, is committed:
    .venv/Scripts/python.exe -B scripts/make_preset_manifest.py
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tests"))
sys.dont_write_bytecode = True  # importing the test helpers must not add files to the tree

from harness import load_package


def manifest(core, presets: Path) -> dict:
    files = {}
    for node_type, spec in core.NODE_TYPE_SPECS.items():
        files[spec["folder"]] = {
            path.stem: core._preset_digest(core.preset_store.read(path), node_type)
            for path in sorted((presets / spec["folder"]).glob("*.json"), key=lambda p: p.name.lower())
        }
    return {"version": 1, "files": files}


def main() -> None:
    with tempfile.TemporaryDirectory() as directory:
        core = load_package(Path(directory), fake_server=False).core
        payload = manifest(core, REPO_ROOT / "presets")
        target = REPO_ROOT / "presets" / core.preset_store.MANIFEST_NAME
    target.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"{target.name}: {sum(map(len, payload['files'].values()))} presets")


if __name__ == "__main__":
    main()
