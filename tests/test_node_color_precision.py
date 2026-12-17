"""CSS Filters, Curves and the Film Grain noise maps and halation work in float32."""

from __future__ import annotations

import io
import json
import os
import subprocess

import color_reference
import fixtures
import golden_cases
import legacy_film_grain
import numpy as np
import pytest
import torch
from PIL import Image, ImageFilter

# The commit before the float32 change, whose goldens the legacy reference must reproduce (a full hash, checked by test_commit_references.py).
BASE = "10ef09d114eecae58a5efbe6c0645399eaac4b3d"  # pragma: allowlist secret
REPO_ROOT = golden_cases.GOLDEN_DIR.parents[1]


def base_goldens(node_type: str) -> tuple[dict, dict]:
    path = f"tests/goldens/{node_type}.npz"
    shown = subprocess.run(["git", "show", f"{BASE}:{path}"], check=False, cwd=REPO_ROOT, capture_output=True)
    if shown.returncode:
        # On GitHub a missing base commit is a defect of the checkout (it needs the full history), never a skip.
        if os.environ.get("GITHUB_ACTIONS") == "true":
            pytest.fail(f"the base commit {BASE} is not in this checkout")
        pytest.skip("the base commit is not in this clone")
    with np.load(io.BytesIO(shown.stdout)) as archive:
        arrays = {name: archive[name] for name in archive.files}
    return json.loads(str(arrays.pop("manifest"))), arrays


def render(loaded, node_type, settings, fixture="rgb_basic") -> np.ndarray:
    node = loaded.node_class(node_type)()
    preset, payload = golden_cases.node_inputs(loaded, node_type, settings)
    return node.apply(fixtures.tensor(fixture), preset, payload)["result"][0].numpy()


@pytest.mark.parametrize("node_type", sorted(color_reference.REFERENCES))
def test_legacy_reference_reproduces_the_previous_goldens(loaded, node_type):
    manifest, arrays = base_goldens(node_type)
    reference = color_reference.REFERENCES[node_type]
    checked = 0
    for case in manifest["cases"]:
        settings = loaded.core.normalize_settings(case["settings"], node_type)
        source = fixtures.array(case["fixture"])
        expected = np.stack([reference(frame, settings, legacy=True) for frame in source])
        for variant in case["variants"]:
            if variant == "mask":
                alpha = arrays[f"{case['name']}|mask|mask"][..., None] * settings["mask_opacity"]
                wanted = source * (1 - alpha) + expected * alpha
            else:
                wanted = expected
            difference = np.abs(wanted - arrays[f"{case['name']}|{variant}|image"])
            assert difference.max() <= 1 / 255 + 1e-6, (case["name"], variant, difference.max() * 255)
            checked += 1
    assert checked >= len(manifest["cases"]) > 0


ALL_FILTERS = {
    "blur": 2.5,
    "brightness": 110.0,
    "contrast": 130.0,
    "saturate": 140.0,
    "grayscale": 20.0,
    "sepia": 30.0,
    "hue_rotate": 45.0,
    "invert": 10.0,
}
CURVE = [[0.05, 0.0], [0.3, 0.12], [0.501, 0.7], [0.72, 0.64], [0.9, 1.0]]
EXTRA_CASES = {
    "color_fx_css_filters": [ALL_FILTERS, {"blur": 0.4}, {"blur": 40.0}],
    "color_fx_curves": [
        {"curve_mode": mode, "all_curves_json": json.dumps({"rgb": CURVE, "r": CURVE, "g": CURVE, "b": CURVE})}
        for mode in ("Smooth", "Linear")
    ],
}


@pytest.mark.parametrize("node_type", sorted(color_reference.REFERENCES))
def test_render_matches_the_float64_reference(loaded, node_type):
    cases = [
        (c.name, c.settings, c.fixture) for c in golden_cases.cases_for(loaded, node_type) if c.variants != ("mask",)
    ]
    extras = enumerate(EXTRA_CASES[node_type])
    cases += [(f"extra{i}", settings, fixture) for i, settings in extras for fixture in ("rgb_basic", "grad_float")]
    for name, settings, fixture in cases:
        normalized = loaded.core.normalize_settings(settings, node_type)
        source = fixtures.array(fixture)
        expected = np.stack([color_reference.REFERENCES[node_type](frame, normalized) for frame in source])
        np.testing.assert_allclose(
            render(loaded, node_type, settings, fixture), expected, atol=1e-5, rtol=0, err_msg=f"{name} {fixture}"
        )


@pytest.mark.parametrize(
    ("node_type", "settings"),
    [
        ("color_fx_css_filters", {}),
        ("color_fx_curves", {}),
        ("color_fx_curves", {"curve_mode": "Linear"}),
    ],
)
def test_neutral_settings_keep_every_float_value(loaded, node_type, settings):
    source = fixtures.array("grad_float")
    np.testing.assert_array_equal(render(loaded, node_type, settings, "grad_float"), source)


def test_bad_pixels_do_not_spread_through_the_blur(loaded):
    image = fixtures.array("rgb_basic")[0].copy()
    image[10, 10] = np.nan
    params = loaded.core.normalize_settings({"blur": 2.0}, "color_fx_css_filters")
    out = loaded.fx_torch.TORCH_REGISTRY["css_filters"](torch.from_numpy(image)[None], params)
    assert torch.isfinite(out).all()


@pytest.mark.parametrize("sigma", [0.6, 5.0, 30.0])
def test_gaussian_blur_matches_direct_convolution(loaded, sigma):
    image = np.random.default_rng(3).random((37, 53, 3), dtype=np.float32)
    out = loaded.fx._gauss_blur_f32(image, sigma)
    assert out.dtype == np.float32 and out.shape == image.shape
    np.testing.assert_allclose(out, color_reference.gaussian(image, sigma), atol=1e-6, rtol=0)


@pytest.mark.parametrize("radius", [1, 2, 4, 5, 8])
def test_direct_and_fft_blur_agree(loaded, radius):
    """Both sides of DIRECT_BLUR_RADIUS give the same blur, on images and on single maps."""
    offsets = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (offsets / (radius / 4)) ** 2)
    kernel = (kernel / kernel.sum()).astype(np.float32)
    rng = np.random.default_rng(radius)
    for shape in ((37, 53, 3), (37, 53)):
        image = rng.random(shape, dtype=np.float32)
        direct, fft = loaded.fx._blur_direct(image, kernel), loaded.fx._blur_fft(image, kernel)
        assert direct.dtype == fft.dtype == np.float32 and direct.shape == fft.shape == shape
        np.testing.assert_allclose(direct, fft, atol=1e-6, rtol=0)


def test_grain_noise_maps_are_not_quantized(loaded):
    fx = loaded.fx
    rng = np.random.default_rng(5)
    noise = rng.normal(0.0, 1.0, (48, 64)).astype(np.float32)
    np.testing.assert_allclose(fx._resize_map(noise, 64, 48), noise, atol=1e-6, rtol=0)
    image = rng.random((48, 64, 3), dtype=np.float32)
    np.testing.assert_allclose(fx._box_downsample_rgb(image, 64, 48), image, atol=1e-6, rtol=0)
    softened = fx._normalize_noise(color_reference.gaussian(noise, 1.5))
    np.testing.assert_allclose(fx._soften_noise(noise, 1.5), softened, atol=1e-5, rtol=0)


def _lag_correlations(residual: np.ndarray) -> list[float]:
    centred = residual - residual.mean()
    power = float((centred * centred).mean())
    pairs = (centred[:, 1:] * centred[:, :-1], centred[1:] * centred[:-1])
    return [float(pair.mean()) / power for pair in pairs]


def test_legacy_film_grain_reproduces_the_previous_goldens(loaded, monkeypatch):
    """With the former 8-bit helpers put back, every old golden returns: nothing else changed."""
    node_type = "color_fx_film_grain"
    manifest, arrays = base_goldens(node_type)
    legacy_film_grain.install(loaded.fx, loaded.fx_torch, monkeypatch)
    for case in manifest["cases"]:
        node = loaded.node_class(node_type)()
        preset, payload = golden_cases.node_inputs(loaded, node_type, case["settings"])
        for variant in case["variants"]:
            mask = fixtures.tensor(case["mask"]) if variant == "mask" else None
            result = node.apply(fixtures.tensor(case["fixture"]), preset, payload, mask=mask)["result"]
            out = result[0].numpy()
            key = f"{case['name']}|{variant}|image"
            np.testing.assert_allclose(out, arrays[key], atol=1 / 255, rtol=0, err_msg=key)


def test_grain_statistics_stay_close_to_the_previous_goldens(loaded, monkeypatch):
    """The precision change alters the noise pattern; its strength, texture and offset stay."""
    node_type = "color_fx_film_grain"
    manifest, arrays = base_goldens(node_type)
    cases = [case for case in manifest["cases"] if "nomask" in case["variants"]]

    def clean(case):
        return render(loaded, node_type, {**case["settings"], "grain_amount": 0.0}, case["fixture"])

    with monkeypatch.context() as patch:
        legacy_film_grain.install(loaded.fx, loaded.fx_torch, patch)
        clean_before = {case["name"]: clean(case) for case in cases}
    checked = 0
    for case in cases:
        before = arrays[f"{case['name']}|nomask|image"].astype(np.float64)
        after = render(loaded, node_type, case["settings"], case["fixture"]).astype(np.float64)
        old, new = before - clean_before[case["name"]], after - clean(case)
        if old.std() < 1e-6:  # no grain in this case
            continue
        assert abs(new.std() / old.std() - 1) <= 0.10, case["name"]
        # The pattern differs, and on a fixture this small the residual mean itself varies by 0.5/255.
        assert abs(new.mean() - old.mean()) <= 1 / 255, case["name"]
        for frame_old, frame_new in zip(old, new, strict=True):
            for was, now in zip(_lag_correlations(frame_old), _lag_correlations(frame_new), strict=True):
                assert abs(now - was) <= 0.1, (case["name"], was, now)
        checked += 1
    assert checked > 0


@pytest.mark.parametrize(
    "changes",
    [{}, {"grain_amount": 1.0}, {"grain_softness": 3.0}, {"grain_size": 3.2, "grain_amount": 0.38}],
)
def test_grain_is_centred_on_a_large_image(loaded, changes):
    y, x = np.mgrid[0:512, 0:512].astype(np.float32) / 511
    image = np.stack([0.1 + 0.8 * x, 0.1 + 0.8 * y, 0.9 - 0.8 * x], axis=-1)
    effect = loaded.fx_torch.TORCH_REGISTRY["film_grain"]

    def grain(params):
        return effect(torch.from_numpy(image)[None], params)[0].numpy()

    for seed in (12345, 7):
        params = {**loaded.core.normalize_settings(changes, "color_fx_film_grain"), "grain_seed": seed}
        residual = grain(params).astype(np.float64) - grain({**params, "grain_amount": 0.0})
        assert abs(residual.mean()) <= 0.25 / 255, (seed, residual.mean() * 255)


def step_and_noise_levels() -> np.ndarray:
    levels = np.zeros((512, 512), np.uint8)
    levels[:, 256:] = 255
    levels[100:140] = np.random.default_rng(0).integers(0, 256, (40, 512))
    return levels


@pytest.mark.parametrize("sigma", [0.5, 1.0, 2.0, 5.0, 10.0, 20.0])
def test_gaussian_stays_close_to_the_former_pillow_blur(loaded, sigma):
    levels = step_and_noise_levels()
    before = np.asarray(Image.fromarray(levels).filter(ImageFilter.GaussianBlur(radius=sigma)), dtype=np.float64)
    difference = np.abs(loaded.fx._gauss_blur_f32(levels.astype(np.float32), sigma) - before)
    # Near a border Pillow's three box passes each replicate the previous pass, which is no Gaussian of
    # the image: up to 14/255 there, so the maximum is taken inside a margin of the blur's reach.
    margin = int(4 * sigma) + 2
    assert difference[margin:-margin, margin:-margin].max() <= 5
    assert difference.mean() <= 0.6


@pytest.mark.parametrize("strength", [0.06, 0.18, 1.0])
def test_halation_matches_a_float64_reference(loaded, strength):
    image = np.random.default_rng(9).random((180, 320, 3), dtype=np.float32) * 0.3 + 0.7
    luma = 0.2126 * image[..., 0] + 0.7152 * image[..., 1] + 0.0722 * image[..., 2]
    glow = image[..., 0].astype(np.float64) * np.clip((luma - 0.72) * 4.0, 0.0, 1.0)
    glow = color_reference.gaussian(glow, max(1.0, strength * 320 / 45.0))
    expected = image.astype(np.float64)
    expected[..., 0] += glow * strength
    expected[..., 1] += glow * strength * 0.08
    out = loaded.fx_torch._halation(torch.from_numpy(image)[None], strength)[0].numpy()
    np.testing.assert_allclose(out, np.clip(expected, 0, 1), atol=1e-5, rtol=0)
