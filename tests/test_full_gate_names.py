"""The gate's names stage: where the upstream names may not appear, tested on a throwaway repository."""

from __future__ import annotations

import subprocess
import sys

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import full_gate

SYNTHETIC = "alphaq|betaq"


def repository(tmp_path, files: dict[str, str], ignored: tuple[str, ...] = (), tracked: bool = True):
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / ".gitignore").write_text("\n".join(ignored) + "\n", encoding="utf-8")
    for name, text in files.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    if tracked:
        subprocess.run(["git", "add", "-A"], cwd=tmp_path, check=True)
    return tmp_path


def test_a_clean_tree_has_no_hit(tmp_path):
    root = repository(tmp_path, {"a.py": "print(1)\n", "docs/b.md": "text\n"})
    assert full_gate.names_problems(SYNTHETIC, root) == []


def test_a_name_in_a_tracked_file_is_reported_with_its_line(tmp_path):
    root = repository(tmp_path, {"a.py": "x = 1\n# ALPHAQ here\n", "b.py": "y = 2\n"})
    assert full_gate.names_problems(SYNTHETIC, root) == ["a.py:2"]


def test_a_name_in_a_path_is_reported(tmp_path):
    root = repository(tmp_path, {"web/betaq.js": "x\n"})
    assert full_gate.names_problems(SYNTHETIC, root) == ["path: web/betaq.js"]


def test_the_license_and_the_notice_may_name_the_upstream_project(tmp_path):
    root = repository(tmp_path, {"LICENSE": "alphaq\n", "NOTICE.md": "betaq\n", "docs/NOTICE.md": "betaq\n"})
    assert full_gate.names_problems(SYNTHETIC, root) == ["docs/NOTICE.md:1"]


def test_a_new_untracked_file_is_checked_and_an_ignored_one_is_not(tmp_path):
    root = repository(tmp_path, {"new.txt": "alphaq\n", "skip/out.txt": "alphaq\n"}, ignored=("skip/",), tracked=False)
    assert full_gate.names_problems(SYNTHETIC, root) == ["new.txt:1"]


def test_the_stage_is_skipped_without_the_local_pattern_file(tmp_path, monkeypatch):
    monkeypatch.setattr(full_gate, "NAMES_PATTERN_FILE", tmp_path / "missing.txt")
    assert full_gate.stage_names(tmp_path, {}).startswith("SKIPPED")


def test_an_empty_pattern_file_fails_the_stage(tmp_path, monkeypatch):
    empty = tmp_path / "pattern.txt"
    empty.write_text("\n", encoding="utf-8")
    monkeypatch.setattr(full_gate, "NAMES_PATTERN_FILE", empty)
    with pytest.raises(full_gate.StageFailed, match="empty"):
        full_gate.stage_names(tmp_path, {})


def test_every_name_of_the_local_pattern_file_is_caught(tmp_path):
    """The names come from the git-ignored file at run time: no tracked file spells them. Skipped when the file is absent."""
    if not full_gate.NAMES_PATTERN_FILE.is_file():
        pytest.skip("no local pattern file")
    pattern = full_gate.NAMES_PATTERN_FILE.read_text(encoding="utf-8").strip()
    for index, token in enumerate(pattern.split("|")):
        fresh = tmp_path / f"case{index}"
        fresh.mkdir()
        root = repository(fresh, {"a.py": f"x = '{token.upper()}'\n", f"dir/{token}.txt": "clean\n"})
        assert sorted(full_gate.names_problems(pattern, root)) == ["a.py:1", f"path: dir/{token}.txt"]
