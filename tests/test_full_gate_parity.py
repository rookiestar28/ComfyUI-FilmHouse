"""M3-01: the gate's js stage exports the parity fixtures and lets the report neither fail quietly nor skip."""

from __future__ import annotations

import shutil
import sys

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import full_gate

SKIPPING = 'import { test } from "node:test";\ntest("left out", { skip: "no export" }, () => {});\n'
PASSING = 'import { test } from "node:test";\ntest("ran", () => {});\n'
FAILING = 'import { test } from "node:test";\ntest("broken", () => { throw new Error("harness"); });\n'

node = shutil.which("node")
needs_node = pytest.mark.skipif(node is None, reason="Node.js not found")


@needs_node
@pytest.mark.parametrize("source, refusal", [(PASSING, None), (SKIPPING, "skipped"), (FAILING, "exit code 1")])
def test_a_report_run_must_pass_and_skip_nothing(tmp_path, source, refusal):
    suite = tmp_path / "made.test.mjs"
    suite.write_text(source, encoding="utf-8")
    command = [node, "--test", "--test-reporter=tap", suite]
    if refusal is None:
        full_gate.run_without_skips(command, None)
    else:
        with pytest.raises(full_gate.StageFailed, match=refusal):
            full_gate.run_without_skips(command, None)


@needs_node
def test_the_js_stage_exports_first_and_hands_the_directory_to_node(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(full_gate, "run", lambda command, env: calls.append(([str(p) for p in command], env)))
    monkeypatch.setattr(
        full_gate, "run_without_skips", lambda command, env: calls.append(([str(p) for p in command], env))
    )
    full_gate.STAGES["js"](tmp_path, {})
    export, suites, parity = calls
    assert export[0][2:] == ["scripts/export_parity_fixtures.py", str(tmp_path / "parity")]
    assert not any(part.endswith("preview_parity.test.mjs") for part in suites[0])
    assert parity[0][-1].endswith("preview_parity.test.mjs")
    assert suites[1]["FILMHOUSE_PARITY_DIR"] == parity[1]["FILMHOUSE_PARITY_DIR"] == str(tmp_path / "parity")
