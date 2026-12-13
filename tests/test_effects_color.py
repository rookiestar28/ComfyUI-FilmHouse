"""Invariants of the ten Color FX node types."""

from __future__ import annotations

import fixtures
import golden_cases
import numpy as np
import pytest
import torch

# Settings that leave a `k/255` image unchanged. DCTL Tone Mapper has no neutral setting.
NEUTRAL = {
    "color_fx_channel_mixer": {},
    "color_fx_color_balance": {},
    "color_fx_css_filters": {},
    "color_fx_hsl": {},
    "color_fx_matrix_3x3": {},
    "color_fx_photo_filter": {"density": 0.0},
    "color_fx_vibrance": {},
    "color_fx_curves": {},
    "color_fx_film_grain": {"grain_amount": 0.0},
}


def run(loaded, node_type, settings=None, fixture="rgb_basic", mask=None):
    node = loaded.node_class(node_type)()
    payload = golden_cases.raw_settings(node_type, "golden", settings or {})
    return node.apply(fixtures.tensor(fixture), "golden", payload, mask=mask)


@pytest.mark.parametrize("node_type", golden_cases.COLOR_TYPES)
def test_shape_range_and_determinism(loaded, node_type):
    image, mask = run(loaded, node_type)
    source = fixtures.tensor("rgb_basic")
    assert image.shape == source.shape and image.dtype == torch.float32
    assert mask.shape == source.shape[:3]
    assert torch.isfinite(image).all()
    assert image.min() >= 0 and image.max() <= 1
    assert torch.equal(run(loaded, node_type)[0], image)


@pytest.mark.parametrize("node_type", sorted(NEUTRAL))
def test_neutral_is_identity_on_8bit_values(loaded, node_type):
    # Float inputs off the k/255 grid are not preserved by CSS Filters and Curves (defect D3).
    image, _ = run(loaded, node_type, NEUTRAL[node_type])
    np.testing.assert_allclose(image.numpy(), fixtures.array("rgb_basic"), atol=2e-6)


@pytest.mark.parametrize("node_type", golden_cases.COLOR_TYPES)
def test_mask_semantics(loaded, node_type):
    source = fixtures.tensor("rgb_basic")
    full = run(loaded, node_type)[0]
    torch.testing.assert_close(run(loaded, node_type, mask=torch.ones(1, 64, 96))[0], full, atol=1e-6, rtol=0)
    torch.testing.assert_close(run(loaded, node_type, mask=torch.zeros(1, 64, 96))[0], source, atol=1e-6, rtol=0)


@pytest.mark.parametrize("node_type", golden_cases.COLOR_TYPES)
def test_batch_frames_are_processed_independently(loaded, node_type):
    batch = run(loaded, node_type, fixture="batch2")[0]
    assert batch.shape == (2, 64, 96, 3)
    torch.testing.assert_close(batch[0:1], run(loaded, node_type)[0], atol=1e-6, rtol=0)


def test_film_grain_seed_selects_the_noise(loaded):
    first = run(loaded, "color_fx_film_grain", {"grain_seed": 1})[0]
    assert torch.equal(run(loaded, "color_fx_film_grain", {"grain_seed": 1})[0], first)
    assert not torch.equal(run(loaded, "color_fx_film_grain", {"grain_seed": 2})[0], first)


@pytest.mark.parametrize(
    "node_type, low, high",
    [
        ("color_fx_css_filters", {"brightness": 80}, {"brightness": 130}),
        ("color_fx_dctl_tone_mapper", {"exposure": -1}, {"exposure": 1}),
        ("color_fx_hsl", {"lightness": -30}, {"lightness": 30}),
        ("color_fx_channel_mixer", {"constant": -20}, {"constant": 20}),
    ],
)
def test_direction(loaded, node_type, low, high):
    assert run(loaded, node_type, low)[0].mean() < run(loaded, node_type, high)[0].mean()


def test_matrix_matches_float64_reference(loaded):
    settings = {"m00": 0.5, "m01": 0.25, "m12": -0.3, "offset_b": 0.1}
    matrix = np.array([[0.5, 0.25, 0.0], [0.0, 1.0, -0.3], [0.0, 0.0, 1.0]])
    expected = fixtures.array("rgb_basic").astype(np.float64) @ matrix.T + np.array([0.0, 0.0, 0.1])
    actual = run(loaded, "color_fx_matrix_3x3", settings)[0].numpy()
    np.testing.assert_allclose(actual, np.clip(expected, 0, 1), atol=1e-6)


def test_fixtures_quantization():
    for name in ("rgb_basic", "rgb_dark", "rgb_bright", "rgb_large", "rgba", "gray1", "mask_soft", "mask_large"):
        values = fixtures.array(name) * 255.0
        np.testing.assert_allclose(values, np.round(values), atol=1e-4, err_msg=name)
    off_grid = fixtures.array("grad_float") * 255.0
    assert np.abs(off_grid - np.round(off_grid)).max() > 0.4


@pytest.mark.parametrize(
    "points",
    [
        [[0.0, 0.1], [1.0, 0.9]],
        [[0.0, 0.0], [0.5, 0.8], [1.0, 1.0]],
        [[0.1, 0.2], [0.25, 0.1], [0.4, 0.7], [0.6, 0.3], [0.75, 0.95], [0.9, 0.6]],
    ],
)
def test_linear_curves_match_a_float64_reference(loaded, points):
    identity = [[0.0, 0.0], [1.0, 1.0]]
    curves = {"rgb": points, "r": identity, "g": identity, "b": identity}
    image = run(loaded, "color_fx_curves", {"curve_mode": "Linear", "all_curves_json": curves})[0].numpy()
    xs, ys = zip(*points)
    expected = np.interp(fixtures.array("rgb_basic").astype(np.float64), xs, ys)
    np.testing.assert_allclose(image, expected, atol=1 / 255 + 1e-6, rtol=0)
