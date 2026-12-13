"""Pytest plugin: collect the repository root as a plain directory, not as a package.

The repository root has an `__init__.py` (it is the ComfyUI node package). Pytest would treat it as a
test package and import it during setup, which writes default preset files into the working tree and
bypasses the isolated copy in harness.py. `collect_ignore`, `--rootdir`, and `--import-mode=importlib`
do not prevent that import, so keep this plugin loaded through `-p` in pytest.ini.

Run tests with `python -m pytest`: a bare `pytest` cannot import this plugin and stops with an error,
which is preferable to a silent write.
"""

from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]


def pytest_collect_directory(path, parent):
    # Guard: the root __init__.py must never be collected. Collecting the root as a package imports the
    # node pack from the working tree, and the import writes preset files beside the sources.
    if path == REPO_ROOT:
        return pytest.Dir.from_parent(parent, path=path)
    return None
