"""No tracked code file names an internal item, decision, design ruling, process role or the ignored planning tree.

The public documents are held to this by the gate stage `docs`. This test holds the code to it: comments, docstrings,
help texts, test names and tool defaults. A reference there is one a reader of the published repository cannot resolve.
Write the plain reason instead, and keep the full invariant of any guard comment you reword.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import full_gate

CODE_SUFFIXES = (".py", ".js", ".mjs", ".json", ".yml", ".toml", ".ps1")
UNSCANNED_TREES = ("tests/goldens/", "presets/")  # data, not code

PATTERNS = {
    "item or decision code": full_gate.INTERNAL_CODES,
    "process word": re.compile(
        r"\b(?:planner|lanes?|roadmap|implementer|reviewer|collaboration mode|owner decision)\b", re.IGNORECASE
    ),
    "AGENTS": re.compile(r"\bAGENTS\b"),
    "OWNER id": re.compile(r"\bOWNER-[0-9]+\b"),
    "design ruling id": re.compile(r"\bR[0-9]{1,2}\b"),
    "board number": re.compile(r"\b[Bb]oards? [0-9]{2}\b"),
    "plan section": re.compile(r"\b[Pp]lan (?:section )?[0-9]"),
    "planning tree": re.compile(r"\.planning"),
    "reference tree": re.compile(r"reference/"),
}

# Whole files, and only these three.
WHOLE_FILES = {
    "tests/app_design_spec.json": "the design spec keeps the ruling and board ids of the design it records",
    "tests/test_full_gate_docs.py": "its fixtures must contain the terms that the docs stage rejects",
    "tests/test_internal_terms_in_code.py": "it defines the patterns and the negative cases",
}

# Everything else is one exact line of one file: the detector definitions of the gate, and the lines that locate the
# local, git-ignored file of the upstream names. That location is part of the contract of the `names` stage.
NAMES_FILE_LINE = '= REPO_ROOT / ".planning" / "release_names_pattern.txt"'
EXACT_LINES = {
    ("scripts/full_gate.py", 'UNWATCHED = {".git", ".venv", ".venv-wsl", ".tmp", ".planning", "reference"}'): (
        "the gate does not walk the ignored trees"
    ),
    ("scripts/full_gate.py", "NAMES_PATTERN_FILE " + NAMES_FILE_LINE): "the location of the names pattern file",
    (
        "scripts/full_gate.py",
        r'    r"\b(?:lanes?|goldens?|owner|reviewer|planner|implementer|roadmap|checkpoint|AGENTS|collaboration mode)\b",',
    ): "the docs stage's word detector",
    ("scripts/full_gate.py", 'INTERNAL_STRINGS = (".planning", "reference/")'): "the docs stage's string detector",
    ("scripts/validate_registry_metadata.py", "NAMES_PATTERN_FILE " + NAMES_FILE_LINE): (
        "the location of the names pattern file"
    ),
    ("tests/harness.py", "    path " + NAMES_FILE_LINE): "the location of the names pattern file",
    (
        "tests/js/app_layout.test.mjs",
        'const NAMES_FILE = new URL("../../.planning/release_names_pattern.txt", import.meta.url);',
    ): "the location of the names pattern file",
    ("tests/app_conformance.mjs", 'const NAMES_FILE = join(ROOT, ".planning", "release_names_pattern.txt");'): (
        "the location of the names pattern file"
    ),
}


def tracked_code_files(root: Path) -> list[str]:
    listed = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"], capture_output=True, text=True, check=True
    ).stdout.split("\0")
    return [
        name
        for name in listed
        if name.endswith(CODE_SUFFIXES) and not name.startswith(UNSCANNED_TREES) and (root / name).is_file()
    ]


def internal_references(root: Path, names: list[str], whole_files=WHOLE_FILES, exact_lines=EXACT_LINES) -> list[str]:
    """`path:line: kind` for every line that names an internal reference and is not an exemption."""
    found = []
    for name in names:
        if name in whole_files:
            continue
        text = (root / name).read_text(encoding="utf-8", errors="replace")
        for number, line in enumerate(text.splitlines(), 1):
            if (name, line.rstrip()) in exact_lines:
                continue
            found.extend(f"{name}:{number}: {kind}" for kind, pattern in PATTERNS.items() if pattern.search(line))
    return found


def test_no_tracked_code_file_names_an_internal_reference():
    names = tracked_code_files(REPO_ROOT)
    assert {"web/filmhouse.js", "scripts/full_gate.py", "tests/app_conformance.mjs"} <= set(names)
    assert not [name for name in names if name.startswith(UNSCANNED_TREES)]
    assert internal_references(REPO_ROOT, names) == []


def test_every_exemption_still_names_a_line_that_exists():
    names = set(tracked_code_files(REPO_ROOT))
    assert set(WHOLE_FILES) <= names
    for name, line in EXACT_LINES:
        assert name in names, name
        lines = [text.rstrip() for text in (REPO_ROOT / name).read_text(encoding="utf-8").splitlines()]
        assert line in lines, f"{name}: the exempt line is gone: {line}"


@pytest.mark.parametrize(
    "kind, line",
    [
        ("item or decision code", "# Fixed by M6-02 together with the routes."),
        ("item or decision code", "# batch 16 cost more (BATCH-1)"),
        ("process word", "# the planner asked for this"),
        ("process word", "# Lane H6 of the harness"),
        ("process word", "# the roadmap says so"),
        ("process word", "# see the Implementer notes"),
        ("process word", "# the reviewer wanted it"),
        ("process word", "# in collaboration mode"),
        ("process word", "# this is owner decision D2"),
        ("AGENTS", "# the rules of AGENTS"),
        ("OWNER id", "# OWNER-356: a single button"),
        ("design ruling id", "// R27: the native select"),
        ("board number", "// Board 01 draws the fade"),
        ("board number", "// boards 02-07 draw it"),
        ("plan section", "// Plan section 11: every one of the 16"),
        ("plan section", "// before its capture (plan 4.3): the chip"),
        ("planning tree", 'out = ROOT / ".planning" / "evidence"'),
        ("reference tree", "# read reference/docs first"),
    ],
)
def test_each_pattern_reports_the_text_it_is_for(tmp_path, kind, line):
    (tmp_path / "a.py").write_text(f"x = 1\n{line}\n", encoding="utf-8")
    assert internal_references(tmp_path, ["a.py"], {}, {}) == [f"a.py:2: {kind}"]


@pytest.mark.parametrize(
    "line",
    [
        "# planes of the frame and one plane",
        "# the road map of the pixels",
        "# R100 is not a ruling id, nor is R",
        "# a border 01 pixel wide",
        "# the dashboard draws a board",
        "# a reference to the mean, not a path",
        "# MAX-1 and M-1 are not item codes",
        "# the owner of the install",
        "# a plan to follow, and a plane 4 units wide",
    ],
)
def test_ordinary_text_is_not_reported(tmp_path, line):
    (tmp_path / "a.py").write_text(f"{line}\n", encoding="utf-8")
    assert internal_references(tmp_path, ["a.py"], {}, {}) == []


def test_a_planning_line_that_is_not_exempt_is_reported(tmp_path):
    (tmp_path / "a.py").write_text('p = ROOT / ".planning" / "x"\n', encoding="utf-8")
    assert internal_references(tmp_path, ["a.py"]) == ["a.py:1: planning tree"]


def test_an_exempt_line_exempts_only_itself(tmp_path):
    exempt = 'p = ROOT / ".planning" / "x"'
    (tmp_path / "a.py").write_text(f"{exempt}\n{exempt} # more\n  {exempt}\n{exempt}  \n", encoding="utf-8")
    (tmp_path / "b.py").write_text(f"{exempt}\n", encoding="utf-8")
    found = internal_references(tmp_path, ["a.py", "b.py"], {}, {("a.py", exempt): "test"})
    # Line 1 and line 4 (trailing blanks are not part of a line) are exempt; a changed or indented line and another file are not.
    assert found == ["a.py:2: planning tree", "a.py:3: planning tree", "b.py:1: planning tree"]


def test_a_whole_file_exemption_covers_that_file_only(tmp_path):
    (tmp_path / "a.py").write_text("# the planner\n", encoding="utf-8")
    (tmp_path / "b.py").write_text("# the planner\n", encoding="utf-8")
    assert internal_references(tmp_path, ["a.py", "b.py"], {"a.py": "test"}, {}) == ["b.py:1: process word"]


def test_only_three_whole_files_are_exempt():
    assert sorted(WHOLE_FILES) == [
        "tests/app_design_spec.json",
        "tests/test_full_gate_docs.py",
        "tests/test_internal_terms_in_code.py",
    ]
