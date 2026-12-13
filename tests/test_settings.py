"""Settings normalization, raw_settings resolution, preset storage helpers, and cache keys."""

from __future__ import annotations

import json
import subprocess

import fixtures
import golden_cases
import pytest
from harness import REPO_ROOT


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_normalize_is_idempotent(loaded, node_type):
    once = loaded.core.normalize_settings({}, node_type)
    assert loaded.core.normalize_settings(once, node_type) == once


@pytest.mark.parametrize(
    "node_type, key, low, high",
    [
        ("sharpnessmax", "clarity_radius", 1.0, 200.0),
        ("sharpnessmax", "highpass_radius", 0.0, 100.0),
        ("color_fx_channel_mixer", "red_source", -200.0, 200.0),
        ("color_fx_css_filters", "blur", 0.0, 20.0),
        ("color_fx_dctl_tone_mapper", "exposure", -5.0, 5.0),
        ("color_fx_matrix_3x3", "m12", -3.0, 3.0),
        ("color_fx_film_grain", "grain_size", 0.5, 16.0),
        ("color_fx_curves", "mask_blur", 0.0, 100.0),
    ],
)
def test_numbers_are_clamped(loaded, node_type, key, low, high):
    assert loaded.core.normalize_settings({key: -1e9}, node_type)[key] == low
    assert loaded.core.normalize_settings({key: 1e9}, node_type)[key] == high


def test_invalid_values_fall_back_to_defaults(loaded):
    normalize = loaded.core.normalize_settings
    assert normalize({"pipeline": "nope"})["pipeline"] == "Balanced"
    assert normalize({"clarity_radius": "abc"})["clarity_radius"] == 22.0
    assert normalize({"mode": "nope"}, "color_fx_dctl_tone_mapper")["mode"] == "Filmic Soft"
    assert normalize({"color_hex": "red"}, "color_fx_photo_filter")["color_hex"] == "#EC8A3C"
    assert normalize({"color_hex": "00ff00"}, "color_fx_photo_filter")["color_hex"] == "#00FF00"
    assert normalize({"monochrome": "yes"}, "color_fx_channel_mixer")["monochrome"] is True
    assert normalize({}, "unknown_type") == normalize({}, "sharpnessmax")


def test_legacy_luma_only(loaded):
    normalize = loaded.core.normalize_settings
    assert normalize({"luma_only": "No"}, "texture")["mode_color"] == "RGB"
    assert normalize({"luma_only": "Yes"}, "texture")["mode_color"] == "Luma"
    assert normalize({"luma_only": "No", "mode_color": "Luma"}, "texture")["mode_color"] == "Luma"


def test_grain_chroma_and_saturation_mix_stay_equal(loaded):
    settings = loaded.core.normalize_settings({"saturation_mix": 0.7}, "color_fx_film_grain")
    assert settings["grain_chroma"] == settings["saturation_mix"] == 0.7


def test_curves_json_is_normalized(loaded):
    raw = {"rgb": [{"x": 2, "y": -1}, [0.0, 0.5]], "r": [[0.3, 0.3]], "g": "bad"}
    data = json.loads(loaded.core.normalize_settings({"all_curves_json": raw}, "color_fx_curves")["all_curves_json"])
    assert data["rgb"] == [[0.0, 0.5], [1.0, 0.0]]
    assert data["r"] == data["g"] == data["b"] == [[0.0, 0.0], [1.0, 1.0]]


def _payload(settings, preset="P", node_type="clarity"):
    return json.dumps({"version": 6, "node_type": node_type, "preset": preset, "settings": settings})


def test_embedded_settings_win_when_they_match(loaded, presets_dir):
    loaded.core.save_preset("P", {"clarity_strength": 0.1}, "clarity")
    resolve = loaded.core.resolve_node_settings
    assert resolve("P", _payload({"clarity_strength": 0.9}), "clarity")["clarity_strength"] == 0.9
    assert resolve("P", _payload({"clarity_strength": 0.9}, preset="Q"), "clarity")["clarity_strength"] == 0.1
    assert resolve("P", _payload({"clarity_strength": 0.9}, node_type="texture"), "clarity")["clarity_strength"] == 0.1
    assert resolve("P", "not json", "clarity")["clarity_strength"] == 0.1
    assert resolve("P", "", "clarity")["clarity_strength"] == 0.1
    # Legacy payloads carry no metadata and are accepted as they are.
    assert resolve("P", json.dumps({"clarity_strength": 0.5}), "clarity")["clarity_strength"] == 0.5


def test_embedded_fingerprint(loaded):
    fingerprint = loaded.core.embedded_settings_fingerprint
    first = fingerprint(_payload({"clarity_strength": 0.5}), "P", "clarity")
    assert len(first) == 64
    assert fingerprint(_payload({"clarity_strength": 0.5, "clarity_radius": 24.0}), "P", "clarity") == first
    assert fingerprint(_payload({"clarity_strength": 0.6}), "P", "clarity") != first
    assert fingerprint(_payload({"clarity_strength": 0.5}), "Other", "clarity") == ""
    assert fingerprint("", "P", "clarity") == ""


def test_preset_file_fingerprint_follows_content(loaded, presets_dir):
    core = loaded.core
    core.save_preset("P", {"clarity_strength": 0.1}, "clarity")
    before = core.preset_file_fingerprint("P", "clarity")
    core.save_preset("P", {"clarity_strength": 0.2}, "clarity")
    assert core.preset_file_fingerprint("P", "clarity") != before


def test_is_changed(loaded, presets_dir):
    loaded.core.save_preset("P", {}, "clarity")
    node = loaded.node_class("clarity")
    image = fixtures.tensor("rgb_basic")
    embedded = node.IS_CHANGED(image, "P", _payload({"clarity_strength": 0.5}))
    assert embedded.startswith("embedded:clarity:")
    assert node.IS_CHANGED(image, "P", "").startswith("clarity:P.json:")


def test_validate_inputs_accepts_any_preset(loaded):
    # Characterizes today's behavior; M1-04 changes it (see test_known_defects.py).
    assert loaded.node_class("clarity").VALIDATE_INPUTS(preset="anything", raw_settings="") is True


@pytest.mark.parametrize(
    "name, expected",
    [
        ("../../evil", "_.._evil"),
        ('a<b>:c"d', "a_b_c_d"),
        ("   ", "Custom"),
        ("...", "Custom"),
        ("x" * 200, "x" * 80),
    ],
)
def test_preset_name_sanitization(loaded, name, expected):
    assert loaded.core._safe_preset_name(name) == expected


def test_golden_preset_list_matches_tracked_files():
    listed = subprocess.run(
        ["git", "ls-files", "-z", "presets"], cwd=REPO_ROOT, capture_output=True, check=True
    ).stdout.decode("utf-8")
    tracked = {name for name in listed.split("\0") if name.endswith(".json")}
    expected = {
        f"presets/{golden_cases.PRESET_FOLDERS[node_type]}/{name}.json"
        for node_type, names in golden_cases.PRESET_NAMES.items()
        for name in names
    }
    assert tracked == expected


def test_generated_preset_names_are_code_defaults(loaded):
    for node_type, names in golden_cases.GENERATED_PRESET_NAMES.items():
        for name in names:
            assert name in loaded.core.DEFAULT_PRESETS[node_type]
            assert name not in golden_cases.PRESET_NAMES[node_type]
