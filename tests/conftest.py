"""Shared fixtures. The package under test is always an isolated copy (see harness.py)."""

from __future__ import annotations

import pytest
from harness import load_package


@pytest.fixture(scope="session")
def loaded(tmp_path_factory):
    return load_package(tmp_path_factory.mktemp("package"))


@pytest.fixture
def presets_dir(loaded, tmp_path, monkeypatch):
    """Redirect preset reads and writes to a per-test directory."""
    directory = tmp_path / "presets"
    monkeypatch.setattr(loaded.core, "PRESETS_DIR", directory)
    return directory


@pytest.fixture
def preview_cache(loaded):
    loaded.core._PREVIEW_CACHE.clear()
    loaded.core._NODE_INDEX.clear()
    yield loaded.core._PREVIEW_CACHE
    loaded.core._PREVIEW_CACHE.clear()
    loaded.core._NODE_INDEX.clear()
