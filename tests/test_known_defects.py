"""Strict xfail pins for known defects.

Each test states the intended behavior and fails on the current code for the stated reason. The item
that fixes a defect makes its pin XPASS, which fails the run; that item then removes the marker.
"""

from __future__ import annotations

import fixtures
import golden_cases
import numpy as np
import pytest
import torch


def run(loaded, node_type, settings=None, fixture="rgb_basic", mask=None):
    node = loaded.node_class(node_type)()
    payload = golden_cases.raw_settings(node_type, "golden", settings or {})
    return node.apply(fixtures.tensor(fixture), "golden", payload, mask=mask)


def pin(reason: str, raises=AssertionError):
    return pytest.mark.xfail(strict=True, raises=raises, reason=reason)


# batch2_same, not batch2: with shifted frames the residual already differs through the
# luma-dependent response, and the pin would pass while the defect is still there.
@pin("D2 (M1-02): film grain repeats on every frame of a batch")
@pytest.mark.parametrize("grain_type", ["gaussian", "poisson", "perlin"])
def test_grain_changes_per_frame(loaded, grain_type):
    image = run(loaded, "color_fx_film_grain", {"grain_type": grain_type}, fixture="batch2_same")[0]
    assert not torch.equal(image[0], image[1])


# grad_float, not a k/255 fixture: exact 8-bit values survive the floor truncation.
@pin("D3 (M1-03): neutral CSS Filters and Curves quantize float input")
@pytest.mark.parametrize("node_type", ["color_fx_css_filters", "color_fx_curves"])
def test_neutral_is_identity_on_float_input(loaded, node_type):
    image = run(loaded, node_type, fixture="grad_float")[0]
    np.testing.assert_allclose(image.numpy(), fixtures.array("grad_float"), atol=1e-6)


@pin("D4 (M1-01): the alpha channel is dropped")
@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_alpha_is_preserved(loaded, node_type):
    image = run(loaded, node_type, fixture="rgba")[0]
    assert image.shape[-1] == 4
    assert torch.equal(image[..., 3], fixtures.tensor("rgba")[..., 3])


# How each node type fails on a 1-channel input today. AssertionError means it returns without an
# error: clarity, texture, unsharp_mask and high_pass return a 0-channel image, the DCTL tone mapper
# a 1-channel one.
GRAY1_FAILURES = {
    "sharpnessmax": RuntimeError,
    "clarity": AssertionError,
    "texture": AssertionError,
    "smart_sharpen": RuntimeError,
    "unsharp_mask": AssertionError,
    "high_pass": AssertionError,
    "color_fx_channel_mixer": IndexError,
    "color_fx_color_balance": IndexError,
    "color_fx_css_filters": TypeError,
    "color_fx_dctl_tone_mapper": AssertionError,
    "color_fx_hsl": IndexError,
    "color_fx_matrix_3x3": ValueError,
    "color_fx_photo_filter": IndexError,
    "color_fx_vibrance": IndexError,
    "color_fx_curves": TypeError,
    "color_fx_film_grain": IndexError,
}


@pytest.mark.parametrize(
    "node_type",
    [
        pytest.param(node_type, marks=pin("D4 (M1-01, OD-6): 1-channel input does not return RGB", raises=error))
        for node_type, error in GRAY1_FAILURES.items()
    ],
)
def test_gray_input_returns_rgb(loaded, node_type):
    image = run(loaded, node_type, fixture="gray1")[0]
    assert image.shape == (1, 64, 96, 3)


# Today's silent failures, asserted explicitly: no error, but the colour channels are lost or not
# expanded. M1-01 removes this test together with the pin above.
@pytest.mark.parametrize(
    "node_type, channels",
    [("clarity", 0), ("texture", 0), ("unsharp_mask", 0), ("high_pass", 0), ("color_fx_dctl_tone_mapper", 1)],
)
def test_gray_input_silent_output_today(loaded, node_type, channels):
    image = run(loaded, node_type, fixture="gray1")[0]
    assert image.shape == (1, 64, 96, channels)


@pin("M1-08: Curves in Linear mode uses only the first two points")
def test_linear_curve_uses_every_point(loaded):
    points = [[0.0, 0.0], [0.25, 0.1], [0.75, 0.9], [1.0, 1.0]]
    curves = {"rgb": points, "r": [[0, 0], [1, 1]], "g": [[0, 0], [1, 1]], "b": [[0, 0], [1, 1]]}
    settings = {"curve_mode": "Linear", "all_curves_json": curves}
    image = run(loaded, "color_fx_curves", settings)[0].numpy()
    xs, ys = zip(*points)
    expected = np.interp(fixtures.array("rgb_basic"), xs, ys)
    np.testing.assert_allclose(image, expected, atol=2 / 255)


@pin("M1-09 (OD-10): the MASK output is black when no mask is connected")
@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_unconnected_mask_output_is_white(loaded, node_type):
    mask = run(loaded, node_type)[1]
    assert torch.all(mask == 1)


@pin("M1-05: reflect padding reaches the image size", raises=RuntimeError)
def test_large_radius_on_a_small_image(loaded):
    image = run(loaded, "clarity", {"clarity_radius": 200.0})[0]
    assert image.shape == (1, 64, 96, 3)


@pin("D8 (M1-04): a missing preset is silently replaced by another one")
def test_missing_preset_is_rejected(loaded, presets_dir):
    result = loaded.node_class("clarity").VALIDATE_INPUTS(preset="No Such Preset", raw_settings="")
    assert isinstance(result, str) and "No Such Preset" in result
