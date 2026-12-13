"""Per-frame film grain (M1-02, OD-1). The file name sorts after test_import on purpose (F-ORDER)."""

from __future__ import annotations

import fixtures
import golden_cases
import pytest
import torch

GRAIN_TYPES = ("gaussian", "poisson", "perlin")


def run(loaded, image, **settings):
    node = loaded.node_class("color_fx_film_grain")()
    payload = golden_cases.raw_settings("color_fx_film_grain", "golden", settings)
    return node.apply(image, "golden", payload)[0]


def clip(frames: int) -> torch.Tensor:
    return fixtures.tensor("rgb_basic").repeat(frames, 1, 1, 1)


@pytest.mark.parametrize("grain_type", GRAIN_TYPES)
def test_per_frame_grain_is_repeatable_and_frame_0_is_the_single_image(loaded, grain_type):
    frames = clip(3)
    first = run(loaded, frames, grain_type=grain_type)
    assert torch.equal(first, run(loaded, frames, grain_type=grain_type))
    assert torch.equal(first[0], run(loaded, frames[:1], grain_type=grain_type)[0])
    assert not torch.equal(first[1], first[2])


def test_a_frames_grain_depends_on_its_index_not_the_batch_length(loaded):
    assert torch.equal(run(loaded, clip(3))[2], run(loaded, clip(5))[2])


@pytest.mark.parametrize("grain_type", GRAIN_TYPES)
def test_static_gives_every_frame_the_single_image_grain(loaded, grain_type):
    frames = torch.cat((clip(1), clip(1).roll(3, dims=2)))
    together = run(loaded, frames, grain_type=grain_type, grain_motion="Static")
    for index in range(2):
        alone = run(loaded, frames[index : index + 1], grain_type=grain_type)[0]
        assert torch.equal(together[index], alone)


@pytest.mark.parametrize("grain_type", GRAIN_TYPES)
def test_later_frames_keep_the_same_grain_distribution(loaded, grain_type):
    gray = torch.full((2, 384, 384, 3), 0.5)
    first, second = run(loaded, gray, grain_type=grain_type) - gray
    assert second.std().item() == pytest.approx(first.std().item(), rel=0.05)
    assert abs(second.mean().item() - first.mean().item()) <= 0.05 * first.std().item()


def test_grain_motion_is_normalized(loaded):
    normalize = loaded.core.normalize_settings
    assert normalize({}, "color_fx_film_grain")["grain_motion"] == "Per frame"
    assert normalize({"grain_motion": "Static"}, "color_fx_film_grain")["grain_motion"] == "Static"
    assert normalize({"grain_motion": "sometimes"}, "color_fx_film_grain")["grain_motion"] == "Per frame"
    assert "grain_motion" not in normalize({"grain_motion": "Static"}, "color_fx_hsl")


def test_bundled_film_grain_presets_load_with_the_default(loaded):
    for name in loaded.core._preset_names("color_fx_film_grain"):
        assert loaded.core.load_preset(name, "color_fx_film_grain")["grain_motion"] == "Per frame", name
