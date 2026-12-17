"""Write tests/schema_snapshot.json from filmhouse_schema.py, one field per line.

    .venv/Scripts/python.exe -B scripts/export_schema.py

The snapshot makes a change of the schema visible in review, and the Node tests load it as the schema the
server sends. Run this only after a deliberate change, and read the diff. The content hash is left out.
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

SNAPSHOT = REPO_ROOT / "tests" / "schema_snapshot.json"


def render(payload: dict) -> str:
    def line(value) -> str:
        return json.dumps(value, ensure_ascii=False)

    def block(rows: list, indent: str) -> str:
        return ",\n".join(indent + line(row) for row in rows)

    types = [
        f"  {line(node_type)}: {{\n"
        f'   "title": {line(entry["title"])}, "category": {line(entry["category"])}, "icon": {line(entry["icon"])},\n'
        f'   "sections": [\n{block(entry["sections"], "    ")}\n   ],\n'
        f'   "fields": [\n{block(entry["fields"], "    ")}\n   ]\n  }}'
        for node_type, entry in payload["types"].items()
    ]
    return f'{{\n "version": {payload["version"]},\n "types": {{\n' + ",\n".join(types) + "\n }\n}\n"


def main() -> None:
    with tempfile.TemporaryDirectory() as temporary:
        payload = load_package(Path(temporary), fake_server=False).schema.payload()
    SNAPSHOT.write_bytes(render(payload).encode("utf-8"))
    print(f"wrote {SNAPSHOT.relative_to(REPO_ROOT).as_posix()}")


if __name__ == "__main__":
    main()
