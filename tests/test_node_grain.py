"""Per-frame film grain (M1-02, OD-1). The file name sorts after test_import on purpose (F-ORDER)."""

from __future__ import annotations

import sys

import color_fx_numpy
import fixtures
import golden_cases
import numpy as np
import pytest
import torch

GRAIN_TYPES = ("gaussian", "poisson", "perlin", "uniform", "laplacian")


def run(loaded, image, **settings):
    node = loaded.node_class("color_fx_film_grain")()
    preset, payload = golden_cases.node_inputs(loaded, "color_fx_film_grain", settings)
    return node.apply(image, preset, payload)["result"][0]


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


def test_legacy_grain_asks_for_a_chunk_that_keeps_its_threads(loaded, monkeypatch):
    """FIX-5b: a CPU chunk of one frame runs the Legacy noise on one thread; the node asks for MAX_GRAIN_WORKERS frames."""
    torch_fx = sys.modules[f"{loaded.package.__name__}.color_fx_torch"]
    assert torch_fx.legacy_noise_threads({}) == torch_fx.MAX_GRAIN_WORKERS == 8  # the default is Legacy, amount 0.18
    assert torch_fx.legacy_noise_threads({"grain_noise": "Legacy", "grain_amount": 1.0}) == 8
    assert torch_fx.legacy_noise_threads({"grain_noise": "Fast"}) == 1
    assert torch_fx.legacy_noise_threads({"grain_amount": 0.0}) == 1
    asked = []

    def spy(device, height, width, count, min_frames=1):
        asked.append(min_frames)
        return count

    monkeypatch.setattr(loaded.core, "frames_per_chunk", spy)
    frames = clip(2)
    run(loaded, frames)
    run(loaded, frames, grain_noise="Fast")
    run(loaded, frames, grain_amount=0.0)
    node = loaded.node_class("color_fx_hsl")()  # any other node
    preset, payload = golden_cases.node_inputs(loaded, "color_fx_hsl", {})
    node.apply(frames, preset, payload)
    assert asked == [8, 1, 1, 1]


def test_grain_motion_is_normalized(loaded):
    normalize = loaded.core.normalize_settings
    assert normalize({}, "color_fx_film_grain")["grain_motion"] == "Per frame"
    assert normalize({"grain_motion": "Static"}, "color_fx_film_grain")["grain_motion"] == "Static"
    assert normalize({"grain_motion": "sometimes"}, "color_fx_film_grain")["grain_motion"] == "Per frame"
    assert "grain_motion" not in normalize({"grain_motion": "Static"}, "color_fx_hsl")


def test_grain_noise_is_normalized(loaded):
    normalize = loaded.core.normalize_settings
    assert normalize({}, "color_fx_film_grain")["grain_noise"] == "Legacy"
    assert normalize({"grain_noise": "Fast"}, "color_fx_film_grain")["grain_noise"] == "Fast"
    assert normalize({"grain_noise": "fastest"}, "color_fx_film_grain")["grain_noise"] == "Legacy"
    frames = clip(2)
    # Payloads with settings: an empty one would fall back to a preset file.
    assert torch.equal(run(loaded, frames, grain_seed=5), run(loaded, frames, grain_seed=5, grain_noise="Legacy"))
    assert not torch.equal(run(loaded, frames, grain_seed=5), run(loaded, frames, grain_seed=5, grain_noise="Fast"))


def legacy_maps(loaded, frames, grain_type, softness, indices):
    """The noise maps of `frames` made one after the other."""
    source = frames.numpy()
    return np.stack(
        [
            loaded.fx.grain_noise_map(frame, grain_type, 1.5, softness, 12345, i)
            for frame, i in zip(source, indices, strict=True)
        ]
    )


@pytest.mark.parametrize("grain_type", GRAIN_TYPES)
def test_legacy_noise_maps_are_the_numpy_generators(loaded, grain_type, monkeypatch):
    """The uploaded noise is bit for bit the seeded NumPy noise, from threads as from one loop."""
    frames = fixtures.tensor("rgb_basic").repeat(4, 1, 1, 1)
    expected = legacy_maps(loaded, frames, grain_type, 0.2, range(4))
    for cpus in (1, 8):
        monkeypatch.setattr(loaded.fx_torch.os, "cpu_count", lambda cpus=cpus: cpus)
        maps = loaded.fx_torch._legacy_noise(frames, grain_type, 1.5, 0.2, 12345, list(range(4)))
        np.testing.assert_array_equal(maps.numpy(), expected)
    # Without softening, they are also the maps of the implementation before this item.
    rng = np.random.default_rng(12345)
    height, width = frames.shape[1:3]
    if grain_type == "poisson":
        before = color_fx_numpy._generate_poisson_grain(frames[0].numpy(), 1.5, rng)
    elif grain_type == "perlin":
        before = np.repeat(color_fx_numpy._generate_perlin_like_grain(height, width, 1.5, rng)[..., None], 3, axis=-1)
    else:
        before = color_fx_numpy._generate_iid_grain(
            height, width, 3, 1.5, rng, color_fx_numpy._IID_SAMPLERS[grain_type]
        )
    np.testing.assert_array_equal(legacy_maps(loaded, frames[:1], grain_type, 0.0, [0])[0], before)


def test_an_error_on_a_noise_thread_reaches_the_node(loaded, monkeypatch):
    def broken(*args):
        raise RuntimeError("no noise")

    monkeypatch.setattr(loaded.fx_torch, "grain_noise_map", broken)
    monkeypatch.setattr(loaded.fx_torch.os, "cpu_count", lambda: 8)
    with pytest.raises(RuntimeError, match="no noise"):
        run(loaded, clip(4))


@pytest.mark.parametrize("grain_type", GRAIN_TYPES)
def test_fast_grain_is_seeded_and_frame_aware(loaded, grain_type, monkeypatch):
    fast = {"grain_noise": "Fast", "grain_type": grain_type}
    frames = clip(5)
    together = run(loaded, frames, **fast)
    assert torch.equal(together, run(loaded, frames, **fast))
    assert torch.equal(together[0], run(loaded, frames[:1], **fast)[0])
    assert not torch.equal(together[1], together[2])
    assert not torch.equal(together, run(loaded, frames, **fast, grain_seed=1))
    static = run(loaded, frames, **fast, grain_motion="Static")
    assert torch.equal(static, together[:1].expand_as(static))
    # A chunk starts at its own frame index.
    monkeypatch.setattr(loaded.core, "frames_per_chunk", lambda device, height, width, count, min_frames=1: 2)
    assert torch.equal(run(loaded, frames, **fast), together)
    # The threads of the CPU's math do not change a bit.
    threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        assert torch.equal(run(loaded, frames, **fast), together)
    finally:
        torch.set_num_threads(threads)


@pytest.mark.parametrize(
    ("grain_type", "excess_kurtosis"),
    [("gaussian", 0.0), ("uniform", -1.2), ("laplacian", 3.0), ("poisson", None), ("perlin", None)],
)
@pytest.mark.parametrize("size", [1.0, 2.5])
def test_fast_noise_statistics(loaded, grain_type, excess_kurtosis, size):
    image = torch.full((1, 1024, 1024, 3), 0.5)
    noise = loaded.fx_torch._fast_noise(image, grain_type, size, 0.0, 12345, [0])[0].double()
    assert noise.shape == (1024, 1024, 3)
    assert abs(noise.mean().item()) <= 0.02 and abs(noise.std().item() - 1.0) <= 0.02
    if excess_kurtosis is not None:
        assert ((noise**4).mean().item() - 3.0) == pytest.approx(excess_kurtosis, abs=0.15)
    if size == 1.0 and grain_type != "perlin":
        # Neighbours are independent, and so are the channels.
        for a, b in ((noise[:, 1:], noise[:, :-1]), (noise[1:], noise[:-1]), (noise[..., 0], noise[..., 1])):
            assert abs((a * b).mean().item()) <= 0.01


def test_fast_poisson_noise_follows_the_brightness(loaded):
    image = torch.full((1, 512, 512, 3), 0.1)
    image[:, :, 256:] = 0.9
    noise = loaded.fx_torch._fast_noise(image, "poisson", 1.0, 0.0, 3, [0])[0].double()
    assert noise[:, 256:].std().item() / noise[:, :256].std().item() == pytest.approx(3.0, rel=0.05)
    assert loaded.fx_torch._fast_noise(image * 0.0, "poisson", 1.0, 0.2, 3, [0]).abs().max().item() == 0.0


def test_the_fast_poisson_table_has_the_distributions_moments(loaded):
    table = loaded.fx_torch._poisson_quantiles().reshape(256, -1).double() * 16.0
    lam = torch.arange(256, dtype=torch.float64)
    assert torch.all(table[0] == 0)
    np.testing.assert_allclose(table.mean(dim=1).numpy(), 0.0, atol=0.05)
    np.testing.assert_allclose((table**2).mean(dim=1)[1:].numpy(), lam[1:].numpy(), rtol=0.02)


@pytest.mark.parametrize("size", [1.01, 1.04, 1.05])
@pytest.mark.parametrize("grain_type", ["gaussian", "uniform", "laplacian"])
def test_a_grain_size_just_above_1_renders(loaded, grain_type, size):
    """These sizes draw a grid smaller than the image, which once reached the image unresized."""
    image = torch.full((2, 64, 96, 3), 0.5)
    out = run(loaded, image, grain_type=grain_type, grain_size=size)
    assert out.shape == image.shape and torch.isfinite(out).all() and 0.0 <= out.min() and out.max() <= 1.0
    assert not torch.equal(out, image)
    assert torch.equal(out, run(loaded, image, grain_type=grain_type, grain_size=size))


def test_bundled_film_grain_presets_load_with_the_default(loaded):
    for name in loaded.core._preset_names("color_fx_film_grain"):
        assert loaded.core.load_preset(name, "color_fx_film_grain")["grain_motion"] == "Per frame", name


@pytest.mark.parametrize(("grain_type", "excess_kurtosis"), [("gaussian", 0.0), ("uniform", -1.2), ("laplacian", 3.0)])
def test_grain_map_statistics(loaded, grain_type, excess_kurtosis):
    sampler = loaded.fx._IID_SAMPLERS[grain_type]
    grain = loaded.fx._generate_iid_grain(1024, 1024, 1, 1.0, np.random.default_rng(12345), sampler)
    values = grain.astype(np.float64).ravel()
    assert abs(values.mean()) <= 0.02 and abs(values.std() - 1) <= 0.02
    centred = values - values.mean()
    assert abs((centred**4).mean() / (centred**2).mean() ** 2 - 3 - excess_kurtosis) <= 0.3


def test_every_grain_type_is_a_setting_and_differs(loaded):
    assert GRAIN_TYPES == loaded.fx.GRAIN_TYPES
    frames = clip(1)
    renders = [run(loaded, frames, grain_type=grain_type) for grain_type in GRAIN_TYPES]
    for index, grain_type in enumerate(GRAIN_TYPES):
        assert (
            loaded.core.normalize_settings({"grain_type": grain_type}, "color_fx_film_grain")["grain_type"]
            == grain_type
        )
        assert all(not torch.equal(renders[index], other) for other in renders[index + 1 :])
    assert loaded.core.normalize_settings({"grain_type": "blue"}, "color_fx_film_grain")["grain_type"] == "poisson"
