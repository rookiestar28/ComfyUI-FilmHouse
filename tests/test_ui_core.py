"""The APP's numeric fields and JS settings normalization against the Python render path."""

from __future__ import annotations

import json
import re
import shutil
import subprocess

import fixtures
import numpy as np
import pytest
import torch
from harness import REPO_ROOT

NODE = shutil.which("node")

# Loads the module from a data: URL, then answers one JSON request from stdin. Curves are read by the
# preview core, whose import of this module is pointed at the same URL.
PROBE = """
const fs = require("fs");
const request = JSON.parse(fs.readFileSync(0, "utf8"));
const source = fs.readFileSync(request.module, "utf8");
const url = (text) => "data:text/javascript;charset=utf-8," + encodeURIComponent(text);
const preview = fs.readFileSync(request.preview, "utf8").replace('"./filmhouse_ui_core.js"', JSON.stringify(url(source)));
Promise.all([import(url(source)), import(url(preview))]).then(([core, math]) => {
  const schema = JSON.parse(fs.readFileSync(request.schema, "utf8"));
  const results = request.cases.map(([nodeType, raw]) => core.normalizeSettings(raw, nodeType, schema));
  // What the APP edits: a field that repeats another has no control and no range of its own.
  const types = Object.keys(schema.types);
  const numbers = (type) => schema.types[type].fields.filter((f) => (f.kind === "float" || f.kind === "int") && !f.copy_of);
  const specs = Object.fromEntries(types.map((type) => [type, Object.fromEntries(
    numbers(type).map((f) => [f.key, core.numericSpec(schema, type, f.key)]))]));
  const layouts = Object.fromEntries(types.map((type) => [type, core.appLayout(schema, type)]));
  const luts = (request.curves || []).map(([points, mode]) => {
    const curve = math.curveFunction(math.renderCurves({ rgb: points }).rgb, mode === "Smooth");
    return Array.from({ length: 256 }, (_, i) => curve(Math.fround(i / 255)));
  });
  process.stdout.write(JSON.stringify({ specs, layouts, results, luts }));
});
"""


def js(cases: list, curves: list | None = None) -> dict:
    if NODE is None:
        pytest.skip("Node.js not found")
    web = REPO_ROOT / "web"
    request = {
        "module": str(web / "filmhouse_ui_core.js"),
        "preview": str(web / "filmhouse_preview_core.js"),
        "schema": str(REPO_ROOT / "tests" / "schema_snapshot.json"),
        "cases": cases,
        "curves": curves or [],
    }
    done = subprocess.run(
        [NODE, "-e", PROBE], input=json.dumps(request), capture_output=True, encoding="utf-8", check=True
    )
    return json.loads(done.stdout)


def pairs(specs: dict) -> list[tuple[str, str]]:
    return [(node_type, key) for node_type, keys in specs.items() for key in keys]


def test_no_slider_remains_and_every_field_has_one_spec():
    for path in (REPO_ROOT / "web").rglob("*.js"):
        text = path.read_text(encoding="utf-8")
        assert not re.search(r"""type\s*=\s*["']?range|addSlider|createSlider""", text), path.name
    reply = js([])
    specs, layouts = reply["specs"], reply["layouts"]
    numbers = {
        node_type: [(s["id"], c["key"]) for s in layout["sections"] for c in s["controls"] if c["kind"] == "number"]
        for node_type, layout in layouts.items()
    }
    # A field several node types share counts once: the 75 sliders of the base.
    assert len({field for fields in numbers.values() for field in fields}) == 75
    fields = {node_type: [key for _, key in found] for node_type, found in numbers.items()}
    assert len(fields) == 16
    assert set(specs) == set(fields)
    for node_type, keys in fields.items():
        assert len(keys) == len(set(keys)), node_type
        assert set(keys) <= set(specs[node_type]), node_type
    # Sharpness types share one table; each APP shows the fields of its own sections.
    for node_type in (name for name in fields if name.startswith("color_fx_")):
        assert set(fields[node_type]) == set(specs[node_type]), node_type


def test_layout_switches_and_options_are_values_python_keeps(loaded):
    for node_type, layout in js([])["layouts"].items():
        defaults = loaded.core.normalize_settings({}, node_type)
        for control in (c for s in layout["sections"] for c in s["controls"]):
            key = control["key"]
            values = [False, True] if control["kind"] == "switch" else [v for v, _ in control.get("options", [])]
            for value in values:
                assert loaded.core.normalize_settings({key: value}, node_type)[key] == value, (node_type, key, value)
            if control["kind"] == "switch":
                assert isinstance(defaults[key], bool), (node_type, key)


def test_table_js_and_python_clamp_alike(loaded):
    specs = js([])["specs"]
    probes = [(t, k, v) for t, k in pairs(specs) for v in (-1e9, 1e9)]
    results = js([[t, {k: v}] for t, k, v in probes])["results"]
    for (node_type, key, value), result in zip(probes, results):
        bound = specs[node_type][key]["min" if value < 0 else "max"]
        python = loaded.core.normalize_settings({key: value}, node_type)[key]
        assert result[key] == python == bound, (node_type, key, value)


def test_js_and_python_fall_back_alike(loaded):
    specs = js([])["specs"]
    raws = [(t, k, raw) for t, k in pairs(specs) for raw in ({}, {k: None}, {k: ""}, {k: "abc"}, {k: " 0.5 "})]
    results = js([[t, raw] for t, _, raw in raws])["results"]
    for (node_type, key, raw), result in zip(raws, results):
        assert result[key] == loaded.core.normalize_settings(raw, node_type)[key], (node_type, raw)


def test_every_number_python_normalizes_is_equal_in_js(loaded):
    types = list(js([])["specs"])
    for node_type, result in zip(types, js([[t, {}] for t in types])["results"]):
        for key, value in loaded.core.normalize_settings({}, node_type).items():
            if isinstance(value, (int, float)):
                assert result[key] == value, (node_type, key)


def test_grain_motion_is_normalized_alike(loaded):
    raws = [
        {},
        {"grain_motion": "Static"},
        {"grain_motion": "Per frame"},
        {"grain_motion": "static"},
        {"grain_motion": 1},
    ]
    results = js([["color_fx_film_grain", raw] for raw in raws])["results"]
    for raw, result in zip(raws, results):
        assert result["grain_motion"] == loaded.core.normalize_settings(raw, "color_fx_film_grain")["grain_motion"], raw


def test_grain_type_is_normalized_alike(loaded):
    raws = [{"grain_type": t} for t in (*loaded.fx.GRAIN_TYPES, "Uniform", "blue", "", None)]
    results = js([["color_fx_film_grain", raw] for raw in raws])["results"]
    for raw, result in zip(raws, results, strict=True):
        assert result["grain_type"] == loaded.core.normalize_settings(raw, "color_fx_film_grain")["grain_type"], raw


LINEAR_CURVES = [
    [[0.0, 0.1], [1.0, 0.9]],
    [[0.0, 0.0], [0.5, 0.8], [1.0, 1.0]],
    [[0.1, 0.2], [0.25, 0.1], [0.4, 0.7], [0.6, 0.3], [0.75, 0.95], [0.9, 0.6]],
    [[0.0, 0.0], [0.5, 0.2], [0.5, 0.8], [1.0, 1.0]],  # two points at one x
]


def test_linear_curves_are_the_same_in_the_preview_and_the_render(loaded):
    luts = js([], [[points, "Linear"] for points in LINEAR_CURVES])["luts"]
    for points, preview in zip(LINEAR_CURVES, luts, strict=True):
        steps = torch.from_numpy(np.arange(256, dtype=np.float32) / 255.0)
        render = loaded.fx_torch._apply_curve(steps, points, smooth=False).numpy()
        np.testing.assert_allclose(preview, render, atol=1e-6, rtol=0, err_msg=str(points))


def test_integer_fields_are_the_keys_the_render_truncates(loaded):
    specs = js([])["specs"]
    integer = {key for node_type, key in pairs(specs) if specs[node_type][key]["integer"]}
    sources = "".join(
        (REPO_ROOT / name).read_text(encoding="utf-8")
        for name in ("color_fx_common.py", "color_fx_torch.py", "utils.py")
    )
    assert integer == set(re.findall(r'int\(float\(params\.get\("(\w+)"', sources)) == {"grain_seed"}

    image = torch.from_numpy(fixtures.array("rgb_basic"))
    effect = loaded.fx_torch.TORCH_REGISTRY["film_grain"]

    def render(source, params):
        return effect(source, params).numpy()

    np.testing.assert_array_equal(render(image, {"grain_seed": 3.7}), render(image, {"grain_seed": 3}))
    assert not np.array_equal(render(image, {"grain_seed": 3.7}), render(image, {"grain_seed": 4}))
