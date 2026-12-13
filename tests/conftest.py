"""Shared fixtures. The package under test is always an isolated copy (see harness.py)."""

from __future__ import annotations

import shutil
import sys
import types

import pytest
from harness import load_package


@pytest.fixture(scope="session")
def loaded(tmp_path_factory):
    return load_package(tmp_path_factory.mktemp("package"))


@pytest.fixture
def presets_dir(loaded, tmp_path, monkeypatch):
    """A ComfyUI user directory and a copy of the bundled presets of the test's own. Returns the
    folder the user's presets are written to."""
    package = tmp_path / "package_presets"
    shutil.copytree(loaded.root / "presets", package)
    monkeypatch.setattr(loaded.core, "PRESETS_DIR", package)
    folder_paths = types.ModuleType("folder_paths")
    folder_paths.get_user_directory = lambda: str(tmp_path / "user")
    monkeypatch.setitem(sys.modules, "folder_paths", folder_paths)
    return tmp_path / "user" / "default" / "filmhouse" / "presets"


@pytest.fixture
def preview_cache(loaded):
    loaded.core._PREVIEW_CACHE.clear()
    loaded.core._NODE_INDEX.clear()
    yield loaded.core._PREVIEW_CACHE
    loaded.core._PREVIEW_CACHE.clear()
    loaded.core._NODE_INDEX.clear()
