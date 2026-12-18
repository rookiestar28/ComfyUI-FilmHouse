"""The metadata check: the repository passes it, and each rule fails on a copy that breaks it."""

from __future__ import annotations

import re
import shutil
import sys

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import validate_registry_metadata as check


@pytest.fixture
def copy(tmp_path):
    """The three files the check reads, in a throwaway root."""
    (tmp_path / ".github" / "workflows").mkdir(parents=True)
    for name in ("pyproject.toml", "LICENSE", ".github/workflows/publish.yml"):
        shutil.copyfile(REPO_ROOT / name, tmp_path / name)
    return tmp_path


def edit(root, name, old, new, count=1):
    path = root / name
    text = path.read_text(encoding="utf-8")
    assert text.count(old) >= 1, old
    path.write_text(text.replace(old, new, count), encoding="utf-8")


def test_the_repository_passes():
    assert check.validate_repository(REPO_ROOT) == []


def test_the_command_line_passes_and_publishes_nothing(capsys):
    assert check.main([]) == 0
    assert "nothing was published" in capsys.readouterr().out


@pytest.mark.parametrize(
    "name, old, new, message",
    [
        ("pyproject.toml", 'name = "comfyui-filmhouse"', 'name = "another-name"', "name must be"),
        ("pyproject.toml", 'version = "1.0.0"', 'version = "1.0"', "version must use"),
        ("pyproject.toml", "Pro-grade", "Pro grade", "description"),
        ("pyproject.toml", 'license = { file = "LICENSE" }', 'license = "MIT"', "license must be exactly"),
        ("pyproject.toml", 'PublisherId = "rookiestar"', 'PublisherId = "someone"', "PublisherId"),
        ("pyproject.toml", 'DisplayName = "ComfyUI-FilmHouse"', 'DisplayName = "Film"', "DisplayName"),
        ("pyproject.toml", 'Icon = ""', 'Icon = "https://example.org/i.png"', "Icon"),
        ("pyproject.toml", "ComfyUI-FilmHouse#readme", "ComfyUI-FilmHouse/wiki", "Documentation"),
        ("pyproject.toml", "ComfyUI-FilmHouse/issues", "ComfyUI-FilmHouse/pulls", "Bug Tracker"),
        (
            ".github/workflows/publish.yml",
            "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09",
            "actions/checkout@v5",
            "checkout action",
        ),
        (
            ".github/workflows/publish.yml",
            "actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1",
            "actions/setup-python@v6",
            "setup-python action",
        ),
        (".github/workflows/publish.yml", '"comfy-cli==1.32.0"', "comfy-cli", "comfy-cli must be installed"),
        (
            ".github/workflows/publish.yml",
            "      - name: Install comfy-cli\n",
            (
                "      - uses: Comfy-Org/publish-node-action@d2366e7abb6ab16f3bb03e3520ae25c8cf749bc9\n"
                "      - name: Install comfy-cli\n"
            ),
            "must not use publish-node-action",
        ),
        (
            ".github/workflows/publish.yml",
            'comfy node publish --token "$REGISTRY_ACCESS_TOKEN"',
            "comfy node publish --token ${{ secrets.REGISTRY_ACCESS_TOKEN }}",
            "through its environment",
        ),
        (
            ".github/workflows/publish.yml",
            "comfy --skip-prompt --no-enable-telemetry env",
            "echo ${{ secrets.OTHER }}\n          comfy --skip-prompt --no-enable-telemetry env",
            "A secret may appear only",
        ),
        (
            ".github/workflows/publish.yml",
            "persist-credentials: false",
            "persist-credentials: true",
            "persist-credentials",
        ),
        (".github/workflows/publish.yml", "contents: read", "contents: write", "contents: read"),
        (
            ".github/workflows/publish.yml",
            "github.ref == 'refs/heads/main'",
            "github.ref != 'refs/heads/x'",
            "main branch",
        ),
        (
            ".github/workflows/publish.yml",
            "github.repository_owner == 'rookiestar28'",
            "github.repository_owner == 'other'",
            "main branch",
        ),
        (".github/workflows/publish.yml", "secrets.REGISTRY_ACCESS_TOKEN", "secrets.OTHER", "REGISTRY_ACCESS_TOKEN"),
        (".github/workflows/publish.yml", "  push:", "  pull_request_target:\n  push:", "push to main"),
        (
            ".github/workflows/publish.yml",
            "should_publish == 'true'\n        env:",
            "should_publish != 'false'\n        env:",
            "only when the guard",
        ),
    ],
)
def test_each_rule_fails_on_a_copy_that_breaks_it(copy, name, old, new, message):
    edit(copy, name, old, new)
    errors = check.validate_repository(copy)
    assert errors and any(re.search(message, error) for error in errors), errors


def test_the_publish_step_must_come_after_both_scripts(copy):
    text = (copy / ".github/workflows/publish.yml").read_text(encoding="utf-8")
    publish = text[text.index("      - name: Publish Custom Node") :]
    head = text[: text.index("      - name: Publish Custom Node")]
    (copy / ".github/workflows/publish.yml").write_text(
        head.replace("      - name: Validate registry metadata", publish + "      - name: Validate registry metadata"),
        encoding="utf-8",
    )
    assert any("must run before the publish step" in error for error in check.validate_repository(copy))


def test_a_missing_license_fails(copy):
    (copy / "LICENSE").unlink()
    assert any("LICENSE must exist" in error for error in check.validate_repository(copy))


def test_an_upstream_name_in_the_metadata_is_found_through_the_pattern_file(copy, tmp_path_factory):
    pattern = tmp_path_factory.mktemp("pattern") / "names.txt"
    pattern.write_text("filmhouse-marker|zzq", encoding="utf-8")
    assert check.validate_names(copy, pattern) == []
    edit(copy, "pyproject.toml", 'DisplayName = "ComfyUI-FilmHouse"', 'DisplayName = "ComfyUI-FilmHouse-marker"')
    assert check.validate_names(copy, pattern) == ["pyproject.toml carries an upstream name."]
    assert check.validate_names(copy, copy / "missing.txt") == []


def test_the_license_keeps_the_original_text_and_adds_the_new_line():
    text = (REPO_ROOT / "LICENSE").read_bytes().decode("ascii")
    lines = text.replace("\r\n", "\n").split("\n")
    assert lines[0] == "MIT License" and lines[-1] == "" and lines[-2].startswith("SOFTWARE")
    copyrights = [line for line in lines if line.startswith("Copyright (c) 2026 ")]
    assert len(copyrights) == 2 and lines.index(copyrights[0]) == 2 and lines[3] == "Copyright (c) 2026 rookiestar28"
    assert "Permission is hereby granted, free of charge" in text and text.count("SOFTWARE.") == 1
