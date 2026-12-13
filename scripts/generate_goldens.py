"""Check or rewrite the characterization goldens.

`--write` belongs to the item that intends an output change; see tests/TEST_SOP.md.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests"))

import golden_cases
import numpy as np
from harness import load_package


def write_node(loaded, node_type: str, directory: Path) -> bool:
    """Write one node type's golden only when its content changed; report the deltas."""
    meta = golden_cases.manifest(loaded, node_type)
    outputs = golden_cases.compute_outputs(loaded, node_type)
    path = golden_cases.golden_path(node_type, directory)
    if path.is_file():
        old_meta, stored = golden_cases.read_golden(path)
        deltas = golden_cases.differences(stored, outputs, threshold=0.0)
        if not deltas and old_meta["cases"] == meta["cases"]:
            print(f"{node_type}: unchanged")
            return False
        for line in deltas:
            print(f"{node_type}: {line}")
    np.savez_compressed(path, manifest=np.array(json.dumps(meta, sort_keys=True)), **outputs)
    print(f"{node_type}: wrote {len(meta['cases'])} cases, {len(outputs)} arrays, {path.stat().st_size} bytes")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--write", action="store_true")
    parser.add_argument("--only", nargs="+", choices=golden_cases.NODE_TYPES, default=golden_cases.NODE_TYPES)
    parser.add_argument("--dir", type=Path, default=golden_cases.GOLDEN_DIR)
    args = parser.parse_args()

    failed = 0
    with tempfile.TemporaryDirectory() as tmp:
        loaded = load_package(Path(tmp))
        if args.write:
            args.dir.mkdir(parents=True, exist_ok=True)
            for node_type in args.only:
                write_node(loaded, node_type, args.dir)
            return 0
        for node_type in args.only:
            problems = golden_cases.check_node(loaded, node_type, args.dir)
            failed += bool(problems)
            for line in problems:
                print(f"{node_type}: {line}")
    print(f"golden check: {len(args.only) - failed}/{len(args.only)} node types match")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
