"""Alpha and channel counts (M1-01, OD-6): effects get exactly 3 channels; alpha passes untouched.

These replace the D4 pins of test_known_defects.py and its test of the silent 0/1-channel outputs.

The file name sorts after test_import on purpose: the session `loaded` fixture must not be first used
before the e2e harness tests reload the package (known order dependence, F-ORDER).
"""

from __future__ import annotations

import fixtures
import golden_cases
import pytest
import torch


def run(loaded, node_type, image, mask=None, unique_id=None):
    node = loaded.node_class(node_type)()
    preset, payload = golden_cases.node_inputs(loaded, node_type, {})
    return node.apply(image, preset, payload, mask=mask, unique_id=unique_id)["result"]


def rgba() -> torch.Tensor:
    return fixtures.tensor("rgba")


def gray() -> torch.Tensor:
    return fixtures.tensor("gray1")


def gray_alpha() -> torch.Tensor:
    return torch.cat((gray(), rgba()[..., 3:]), dim=-1)


def test_split_and_merge(loaded):
    split, merge = loaded.utils.split_channels, loaded.utils.merge_channels
    image = torch.rand(2, 5, 7, 4)
    rgb, alpha = split(image, "texture")
    assert torch.equal(rgb, image[..., :3]) and torch.equal(alpha, image[..., 3:])
    assert torch.equal(merge(rgb, alpha), image)
    three = image[..., :3]
    assert split(three, "texture")[1] is None and torch.equal(merge(three, None), three)
    for channels in (1, 2):
        rgb, alpha = split(image[..., :channels], "texture")
        assert rgb.shape == (2, 5, 7, 3)
        assert all(torch.equal(rgb[..., index], image[..., 0]) for index in range(3))
        assert alpha is None if channels == 1 else torch.equal(alpha, image[..., 1:2])


@pytest.mark.parametrize("shape", [(1, 8, 8, 5), (1, 8, 8, 0), (1, 3, 8, 8)])
def test_other_channel_counts_are_refused(loaded, shape):
    with pytest.raises(ValueError, match=rf"texture: .*got {shape[-1]}$"):
        loaded.utils.split_channels(torch.zeros(shape), "texture")


def test_an_image_needs_four_dimensions(loaded):
    with pytest.raises(ValueError, match="B,H,W,C"):
        loaded.utils.split_channels(torch.zeros(8, 8, 3), "texture")
    with pytest.raises(TypeError):
        loaded.utils.split_channels("image", "texture")


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_rgba_keeps_its_alpha_and_processes_rgb_alone(loaded, node_type):
    source = rgba()
    mask = fixtures.tensor("mask_soft")
    for given in (None, mask):
        image = run(loaded, node_type, source, mask=given)[0]
        assert image.shape == source.shape
        assert torch.equal(image[..., 3], source[..., 3])
        assert torch.equal(image[..., :3], run(loaded, node_type, source[..., :3], mask=given)[0])


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_gray_is_processed_as_rgb(loaded, node_type):
    repeated = gray().repeat(1, 1, 1, 3)
    expected = run(loaded, node_type, repeated)[0]
    one = run(loaded, node_type, gray())[0]
    assert one.shape == (1, 64, 96, 3) and torch.equal(one, expected)
    two = run(loaded, node_type, gray_alpha())[0]
    assert two.shape == (1, 64, 96, 4) and torch.equal(two[..., :3], expected)
    assert torch.equal(two[..., 3], rgba()[..., 3])


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_five_channels_are_refused_by_every_node(loaded, node_type):
    with pytest.raises(ValueError, match=f"{node_type}: .*got 5"):
        run(loaded, node_type, torch.zeros(1, 64, 96, 5))


def test_alpha_is_kept_per_frame(loaded):
    frames = torch.cat((rgba(), rgba().flip(2)))
    image = run(loaded, "color_fx_film_grain", frames)[0]
    assert torch.equal(image[..., 3], frames[..., 3])


@pytest.mark.parametrize("source", [rgba, gray, gray_alpha])
def test_the_preview_cache_holds_rgb_only(loaded, preview_cache, source):
    image = source()
    run(loaded, "clarity", image, unique_id="7")
    (entry,) = preview_cache.values()
    assert entry["original"].shape == entry["processed"].shape == (1, 64, 96, 3)
    expected = image[..., :3] if image.shape[-1] == 4 else image[..., :1].repeat(1, 1, 1, 3)
    assert torch.equal(entry["original"], (expected * 255.0 + 0.5).to(torch.uint8))
