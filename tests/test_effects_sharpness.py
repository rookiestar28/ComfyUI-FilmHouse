"""Invariants of the six sharpness node types."""

from __future__ import annotations

import fixtures
import golden_cases
import numpy as np
import pytest
import torch

NEUTRAL = {
    "sharpnessmax": {
        "texture_strength": 0.0,
        "clarity_strength": 0.0,
        "sharpen_amount": 0.0,
        "smart_amount": 0.0,
        "highpass_amount": 0.0,
    },
    "clarity": {"clarity_strength": 0.0},
    "texture": {"texture_strength": 0.0},
    "smart_sharpen": {"smart_amount": 0.0},
    "unsharp_mask": {"sharpen_amount": 0.0},
    "high_pass": {"highpass_amount": 0.0},
}


def run(loaded, node_type, settings=None, fixture="rgb_basic", mask=None):
    node = loaded.node_class(node_type)()
    preset, payload = golden_cases.node_inputs(loaded, node_type, settings or {})
    return node.apply(fixtures.tensor(fixture), preset, payload, mask=mask)["result"]


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
def test_shape_range_and_determinism(loaded, node_type):
    image, mask = run(loaded, node_type)
    source = fixtures.tensor("rgb_basic")
    assert image.shape == source.shape and image.dtype == torch.float32
    assert mask.shape == source.shape[:3]
    assert torch.isfinite(image).all()
    assert image.min() >= 0 and image.max() <= 1
    assert torch.equal(run(loaded, node_type)[0], image)
    assert not torch.equal(image, source), "type defaults are expected to change the image"


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
def test_zero_strength_is_identity(loaded, node_type):
    image, _ = run(loaded, node_type, NEUTRAL[node_type])
    np.testing.assert_allclose(image.numpy(), fixtures.array("rgb_basic"), atol=1e-6)


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
def test_mask_semantics(loaded, node_type):
    source = fixtures.tensor("rgb_basic")
    ones, zeros = torch.ones(1, 64, 96), torch.zeros(1, 64, 96)
    full = run(loaded, node_type)[0]
    torch.testing.assert_close(run(loaded, node_type, mask=ones)[0], full, atol=1e-6, rtol=0)
    torch.testing.assert_close(run(loaded, node_type, mask=zeros)[0], source, atol=1e-6, rtol=0)
    inverted = run(loaded, node_type, {"invert_mask": "Yes"}, mask=ones)[0]
    torch.testing.assert_close(inverted, source, atol=1e-6, rtol=0)
    transparent = run(loaded, node_type, {"mask_opacity": 0.0}, mask=ones)[0]
    torch.testing.assert_close(transparent, source, atol=1e-6, rtol=0)


def test_mask_output_follows_invert_and_resize(loaded):
    small = torch.zeros(32, 48)
    mask = run(loaded, "clarity", {"invert_mask": "Yes"}, mask=small)[1]
    assert mask.shape == (1, 64, 96) and torch.all(mask == 1)


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
def test_batch_frames_are_processed_independently(loaded, node_type):
    batch = run(loaded, node_type, fixture="batch2")[0]
    first = run(loaded, node_type)[0]
    assert batch.shape == (2, 64, 96, 3)
    torch.testing.assert_close(batch[0:1], first, atol=1e-6, rtol=0)


def test_sharpening_increases_edge_contrast(loaded):
    def detail(image):
        return float(torch.diff(image, dim=2).abs().mean())

    source = fixtures.tensor("rgb_basic")
    weak = run(loaded, "unsharp_mask", {"sharpen_amount": 0.5})[0]
    strong = run(loaded, "unsharp_mask", {"sharpen_amount": 2.0})[0]
    assert detail(source) < detail(weak) < detail(strong)


def test_gaussian_blur_matches_float64_reference(loaded):
    rng = np.random.default_rng(5)
    image = rng.random((1, 1, 21, 23)).astype(np.float32)
    radius = 3.0
    sigma = max(0.15, radius * 0.5 + 0.25)
    half = int(3 * sigma + 0.5)
    x = np.arange(-half, half + 1, dtype=np.float64)
    kernel = np.exp(-(x**2) / (2 * sigma * sigma))
    kernel /= kernel.sum()
    padded = np.pad(image[0, 0].astype(np.float64), half, mode="reflect")
    rows = np.apply_along_axis(lambda v: np.convolve(v, kernel, mode="valid"), 0, padded)
    expected = np.apply_along_axis(lambda v: np.convolve(v, kernel, mode="valid"), 1, rows)
    actual = loaded.utils.gaussian_blur(torch.from_numpy(image), radius)[0, 0].numpy()
    np.testing.assert_allclose(actual, expected, atol=1e-6)
