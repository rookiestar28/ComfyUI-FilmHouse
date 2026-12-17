"""The commits that tracked files name must exist in the published history (they once named hashes that a rewrite removed)."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import deploy_runtime

FULL_HASH = re.compile(r"^[0-9a-f]{40}$")
ON_GITHUB = os.environ.get("GITHUB_ACTIONS") == "true"


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=False)


def base_commit() -> str:
    """`BASE` of tests/test_node_color_precision.py, read from its text so that this test needs no heavy import."""
    text = (REPO_ROOT / "tests" / "test_node_color_precision.py").read_text(encoding="utf-8")
    return re.search(r'^BASE = "([^"]+)"', text, re.MULTILINE).group(1)


def reference_problems(root: Path, base: str, upstream: str) -> list[str]:
    """What is wrong with the two commits the tracked files name: the base of the precision tests and the import commit."""
    problems = []
    for label, commit in (("base", base), ("import", upstream)):
        if not FULL_HASH.match(commit):
            problems.append(f"the {label} commit is not a full 40-hex hash")
        elif git(root, "cat-file", "-e", f"{commit}^{{commit}}").returncode != 0:
            problems.append(f"the {label} commit is not in this clone")
        elif git(root, "merge-base", "--is-ancestor", commit, "HEAD").returncode != 0:
            problems.append(f"the {label} commit is not an ancestor of HEAD")
    if not problems and len(git(root, "rev-list", "--parents", "-n", "1", upstream).stdout.split()) != 1:
        problems.append("the import commit has a parent")
    return problems


def make_repository(path: Path) -> tuple[Path, str, str, str]:
    """A throwaway repository: a root commit, a child on the main line, and a commit on a side branch."""
    path.mkdir()

    def run(*args):
        result = git(path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args)
        assert result.returncode == 0, result.stderr
        return result.stdout.strip()

    run("init", "-q", "-b", "main")
    for name, text in (("a.txt", "1"), ("b.txt", "2")):
        (path / name).write_text(text, encoding="utf-8")
        run("add", name)
        run("commit", "-q", "-m", name)
        if name == "a.txt":
            root_commit = run("rev-parse", "HEAD")
    child = run("rev-parse", "HEAD")
    run("checkout", "-q", "-b", "side", root_commit)
    (path / "c.txt").write_text("3", encoding="utf-8")
    run("add", "c.txt")
    run("commit", "-q", "-m", "side")
    side = run("rev-parse", "HEAD")
    run("checkout", "-q", "main")
    return path, root_commit, child, side


@pytest.fixture
def repository(tmp_path):
    return make_repository(tmp_path / "repo")


def test_the_rules_accept_a_root_and_a_child(repository):
    root, first, child, _ = repository
    assert reference_problems(root, child, first) == []


@pytest.mark.parametrize(
    "pick, message",
    [
        (lambda first, child, side: (child[:8], first), "base commit is not a full 40-hex hash"),
        (lambda first, child, side: (child, first[:8]), "import commit is not a full 40-hex hash"),
        (lambda first, child, side: ("0" * 40, first), "base commit is not in this clone"),
        (lambda first, child, side: (child, "f" * 40), "import commit is not in this clone"),
        (lambda first, child, side: (side, first), "base commit is not an ancestor of HEAD"),
        (lambda first, child, side: (child, side), "import commit is not an ancestor of HEAD"),
        (lambda first, child, side: (first, child), "import commit has a parent"),
    ],
)
def test_each_rule_has_a_case_that_breaks_it(repository, pick, message):
    root, first, child, side = repository
    base, upstream = pick(first, child, side)
    assert any(message in problem for problem in reference_problems(root, base, upstream))


def is_shallow() -> bool:
    return git(REPO_ROOT, "rev-parse", "--is-shallow-repository").stdout.strip() == "true"


def test_the_commits_named_by_tracked_files_are_in_the_published_history():
    if is_shallow() and not ON_GITHUB:
        pytest.skip("a shallow clone does not hold the history")
    assert reference_problems(REPO_ROOT, base_commit(), deploy_runtime.UPSTREAM_COMMIT) == []


def test_the_deploy_script_accepts_the_branch_that_holds_reviewed_commits():
    assert deploy_runtime.ACCEPTED_BRANCH == "main"
