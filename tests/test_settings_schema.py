"""The settings schema (filmhouse_schema.py): one definition for the render path and the APP (M4-01)."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import sys

import pytest
import settings_payloads
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

from export_schema import SNAPSHOT, render

NODE = shutil.which("node")

# Taken from the normalization the schema replaced (commit dc90ff09), over the seeded payloads: the move
# changed no output. Replace one only with an item that means to change what a stored workflow renders.
BASE_DIGESTS = {
    "clarity": "8693299556bb2f1841ae521a",  # pragma: allowlist secret
    "color_fx_channel_mixer": "568374772862404d96db7c58",  # pragma: allowlist secret
    "color_fx_color_balance": "afc3c6d28df133aaf6b5001c",  # pragma: allowlist secret
    "color_fx_css_filters": "87a1e5a42a081f295f0b9bee",  # pragma: allowlist secret
    "color_fx_curves": "1f3f1d7383e5e3bc205a91a1",  # pragma: allowlist secret
    "color_fx_dctl_tone_mapper": "224c50a56f2ccc2499d36699",  # pragma: allowlist secret
    "color_fx_film_grain": "e903cdf8857d2fe2d3343d5a",  # pragma: allowlist secret
    "color_fx_hsl": "8f0517a5bbeedee3fc3886be",  # pragma: allowlist secret
    "color_fx_matrix_3x3": "804fa25fb0f15a5becf2eabf",  # pragma: allowlist secret
    "color_fx_photo_filter": "6869c451cf714f244da868b2",  # pragma: allowlist secret
    "color_fx_vibrance": "5a89f2c7b2169957e8eaefb7",  # pragma: allowlist secret
    "high_pass": "ec3c14b6eec2a2d49e579161",  # pragma: allowlist secret
    "sharpness": "7b8f4591a24b3f368f676868",  # pragma: allowlist secret
    "smart_sharpen": "ea724ed453d526f3c4e5c040",  # pragma: allowlist secret
    "texture": "eeb48ab9f8bda54dfe8caf2a",  # pragma: allowlist secret
    "unsharp_mask": "1aa545ba49039e96e86c5f8f",  # pragma: allowlist secret
}

# Normalizes every case with the APP's own function and the snapshot as the schema.
PROBE = """
const fs = require("fs");
const request = JSON.parse(fs.readFileSync(0, "utf8"));
const read = (name) => fs.readFileSync(name, "utf8");
const url = "data:text/javascript;charset=utf-8," + encodeURIComponent(read(request.module));
const schema = JSON.parse(read(request.schema));
import(url).then((core) => {
  process.stdout.write(JSON.stringify(request.cases.map(([type, raw]) => core.normalizeSettings(raw, type, schema))));
});
"""


def js(cases: list) -> list:
    if NODE is None:
        pytest.skip("Node.js not found")
    request = {"module": str(REPO_ROOT / "web" / "filmhouse_ui_core.js"), "schema": str(SNAPSHOT), "cases": cases}
    done = subprocess.run(
        [NODE, "-e", PROBE], input=json.dumps(request), capture_output=True, encoding="utf-8", check=True
    )
    return json.loads(done.stdout)


def differences(node_type: str, python: dict, app: dict) -> list:
    """Where the APP's normalized settings are not Python's: the key set, a type or a value."""
    if set(python) != set(app):
        return [(node_type, "keys", sorted(set(python) ^ set(app)))]
    out = []
    for key, value in python.items():
        other = app[key]
        if key == "all_curves_json":
            same = json.loads(value) == json.loads(other)  # Python writes 0.0 where JavaScript writes 0
        elif isinstance(value, float):
            same = isinstance(other, (int, float)) and not isinstance(other, bool) and other == value
        else:
            same = type(other) is type(value) and other == value
        if not same:
            out.append((node_type, key, value, other))
    return out


def assert_alike(core, cases):
    cases = [list(case) for case in cases]
    found = []
    for (node_type, raw), app in zip(cases, js(cases), strict=True):
        found += [
            (*difference, raw) for difference in differences(node_type, core.normalize_settings(raw, node_type), app)
        ]
    assert not found, f"{len(found)} differences, first: {found[:5]}"


def test_normalized_outputs_are_those_of_the_replaced_code(loaded):
    cases = settings_payloads.payloads(loaded.core)
    assert len(cases) == settings_payloads.COUNT
    assert settings_payloads.digests(loaded.core, cases) == BASE_DIGESTS


def test_the_app_normalizes_random_payloads_as_python_does(loaded):
    assert_alike(loaded.core, settings_payloads.payloads(loaded.core))


# Where Python's conversions differ from JavaScript's own.
NUMBERS = [
    "1_000", "1_0.5_0", "1__0", "_1", "1_", "+.5", "5.", ".", "  7 ", "　8　", "\x1c3", "\x853", "﻿3",
    "1e+1", "1e_1", "\u0663\u0664", "\uff17.\uff15", "\U0001d7d7", "Infinity", "-Infinity", "+nan", "NaN", "infinit", "1e400", "-1e400", "0x10", "1,5", "--1",
]  # fmt: skip
COLORS = [123456, 1234567, 0, -1, True, [], ["123456"], "abc123 ", " #AbCdEf", "##123456", "ﬀﬀﬀ"]
BOOLS = [0, 1, 2.5, [], {}, [0], {"a": 1}, " TRUE ", "On", "y", None]
CURVES = [
    {"rgb": [[0.2, 0.1], [0.8, 0.9]]},
    {"rgb": [[1, 1], [0, 0], [0.5, 0.2]]},
    {"rgb": [[0, 0], [0.5, 0.2], [0.5, 0.8], [1, 1]]},
    {"rgb": [[-1, 2], [2, -1]]},
    {"rgb": [[0.5, 0.5]]},
    {"rgb": []},
    {"rgb": None, "r": "01", "g": ["01", "10"], "b": [5, None]},
    {"rgb": [{"x": 0, "y": 1}, {"x": 1}, {"y": None}, {}]},
    {"rgb": [["0", "0.2"], ["1_0", "nan"]]},
    {"rgb": [[0], [1, 1], [0, 0, 9]]},
    {"RGB": [[0, 1], [1, 0]], "red": [[0, 1], [1, 0]]},
]


def test_the_app_converts_the_odd_values_as_python_does(loaded):
    cases = [("clarity", {"clarity_radius": value}) for value in NUMBERS]
    cases += [("color_fx_photo_filter", {"color_hex": value}) for value in COLORS]
    cases += [("color_fx_color_balance", {"preserve_luminosity": value}) for value in BOOLS]
    cases += [("color_fx_channel_mixer", {"monochrome": value}) for value in BOOLS]
    for curves in CURVES:
        cases += [("color_fx_curves", {"all_curves_json": form}) for form in (curves, json.dumps(curves))]
    cases += [("color_fx_curves", {"all_curves_json": value}) for value in ("", "not json", "5", "[1]", 5, [], None)]
    luma = ("Yes", "No", "", False, None)
    cases += [("texture", {"luma_only": value}) for value in luma]
    cases += [("texture", {"luma_only": "No", "mode_color": value}) for value in (None, "", "RGB", "rgb")]
    cases += [("color_fx_film_grain", {"grain_chroma": 0.7}), ("color_fx_film_grain", {"saturation_mix": 0.7})]
    cases += [("no_such_type", {"texture_radius": 3})]
    assert_alike(loaded.core, cases)


def test_the_snapshot_is_the_schema_and_the_hash_names_it(loaded):
    payload = loaded.schema.payload()
    assert SNAPSHOT.read_bytes().decode().replace("\r\n", "\n") == render(payload), "run scripts/export_schema.py"
    body = {key: value for key, value in payload.items() if key != "hash"}
    text = json.dumps(body, sort_keys=True, separators=(",", ":"))
    assert payload["hash"] == hashlib.sha256(text.encode()).hexdigest()
    assert json.loads(SNAPSHOT.read_text(encoding="utf-8")) == json.loads(json.dumps(body))


def test_every_layout_control_is_a_field_of_its_type(loaded):
    schema = loaded.schema
    assert list(schema.LAYOUTS) == list(schema.FIELDS) == list(loaded.core.NODE_TYPE_SPECS)
    for node_type, layout in schema.LAYOUTS.items():
        fields = {f.key: f for f in schema.FIELDS[node_type]}
        assert len(fields) == len(schema.FIELDS[node_type]), node_type
        shown = [key for section in layout["sections"] for key in section["keys"]]
        assert len(shown) == len(set(shown)), node_type
        for key in shown:
            assert fields[key].label, (node_type, key)
            assert not fields[key].copy_of, (node_type, key)


def test_the_pixel_settings_are_the_flagged_fields(loaded):
    expected = {
        "texture_radius", "clarity_radius", "sharpen_radius", "smart_radius", "highpass_radius", "mask_blur", "blur",
        "grain_size", "grain_softness", "chromatic_aberration",
    }  # fmt: skip
    assert loaded.core.PIXEL_SETTINGS == expected
    snapshot = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    flagged = {f["key"] for entry in snapshot["types"].values() for f in entry["fields"] if f.get("pixel")}
    assert flagged == expected


def test_the_web_files_define_no_settings_of_their_own():
    names = r"DEFAULT_SETTINGS|DEFAULT_SETTINGS_BY_TYPE|NUMERIC_SPECS|APP_LAYOUTS|PIXEL_SETTINGS|PIPELINES|GRAIN_TYPES"
    literals = r"#EC8A3C|Per frame"  # the default color and motion; code may still branch on a choice
    for path in (REPO_ROOT / "web").rglob("*.js"):
        found = re.findall(f"{names}|{literals}", path.read_text(encoding="utf-8"))
        assert not found, (path.name, found)


def test_a_preset_shipped_both_ways_has_one_meaning(loaded):
    core, shared = loaded.core, 0
    for node_type, presets in core.DEFAULT_PRESETS.items():
        for name, declared in presets.items():
            path = REPO_ROOT / "presets" / core.NODE_TYPE_SPECS[node_type]["folder"] / f"{name}.json"
            if not path.exists():
                continue
            shared += 1
            shipped = json.loads(path.read_text(encoding="utf-8"))
            assert core.normalize_settings(shipped, node_type) == core.normalize_settings(declared, node_type), (
                path.name
            )
    assert shared > 30
