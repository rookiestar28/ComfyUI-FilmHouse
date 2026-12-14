"""Shared fixtures. The package under test is always an isolated copy (see harness.py)."""

from __future__ import annotations

import shutil
import sys
import types

import pytest
from harness import PACKAGE_NAME, load_package


@pytest.fixture(scope="session")
def loaded(tmp_path_factory):
    return load_package(tmp_path_factory.mktemp("package"))


def package_modules() -> dict:
    return {name: module for name, module in sys.modules.items() if name.split(".")[0] == PACKAGE_NAME}


@pytest.fixture(autouse=True)
def keep_package_modules():
    # Another copy loaded by a test (`e2e.main`, `load_package`) must not stay in `sys.modules`: tests that
    # look a module up by name there would get that copy instead of the session's `loaded` one.
    before = package_modules()
    yield
    if before:  # empty only until the first load, which replaces whatever is there
        for name in package_modules():
            del sys.modules[name]
        sys.modules.update(before)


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
    stores = (loaded.core._PREVIEW_CACHE, loaded.core._NODE_INDEX, loaded.core._FULL_FRAMES, loaded.core._FULL_RENDERS)
    for store in stores:
        store.clear()
    yield loaded.core._PREVIEW_CACHE
    for store in stores:
        store.clear()
