"""M1-06: the PyTorch Color FX against the NumPy implementation they replace."""

from __future__ import annotations

import json

import color_fx_numpy
import color_reference
import fixtures
import golden_cases
import numpy as np
import pytest
import torch

GRAIN = "color_fx_film_grain"
PORTED = golden_cases.COLOR_TYPES
# The NumPy reference has no `Fast` noise.
OPTICS = {"halation_strength": 0.6, "lens_distortion": -0.3, "vignette_strength": 0.5, "chromatic_aberration": 3.0}
# The golden cases are the matrix; these add large random frames and settings no case combines.
CURVE = [[0.05, 0.0], [0.3, 0.12], [0.501, 0.7], [0.72, 0.64], [0.9, 1.0]]
CURVES = json.dumps({"rgb": CURVE, "r": CURVE, "g": [[0.2, 0.9], [0.8, 0.1]], "b": CURVE})
EXTRA = {
    GRAIN: [
        *[{"grain_type": g, "grain_amount": 0.7, "grain_size": 2.3} for g in ("gaussian", "poisson", "perlin")],
        {"grain_type": "uniform", "grain_monochrome": True, "grain_softness": 1.5, **OPTICS},
        {"grain_type": "laplacian", "grain_motion": "Static", "grain_seed": 9, "lens_distortion": 0.4},
        {"grain_amount": 0.0, **OPTICS},
    ],
    "color_fx_channel_mixer": [
        {"red_source": 40.0, "green_source": 90.0, "constant": -10.0, "preserve_luminosity": True}
    ],
    "color_fx_color_balance": [
        {"adjust_type": zone, "cyan_red": 80.0, "yellow_blue": -60.0} for zone in ("shadows", "highlights")
    ],
    "color_fx_css_filters": [
        {"blur": blur, "brightness": 115.0, "contrast": 140.0, "saturate": 160.0, "sepia": 40.0, "hue_rotate": 70.0}
        for blur in (0.4, 2.5, 20.0)
    ],
    "color_fx_curves": [{"curve_mode": mode, "all_curves_json": CURVES} for mode in ("Smooth", "Linear")],
    "color_fx_dctl_tone_mapper": [
        {
            "mode": mode,
            "exposure": 1.5,
            "contrast": 1.4,
            "shadow_lift": 0.4,
            "saturation": 1.3,
            "preserve_luminosity": True,
        }
        for mode in ("Filmic Soft", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish")
    ],
    "color_fx_hsl": [{"target": "Blues", "hue": -75.0, "saturation": -40.0, "lightness": -30.0}],
    "color_fx_matrix_3x3": [{"m00": 0.4, "m01": 0.8, "m12": -0.6, "offset_b": 0.1, "preserve_luminosity": True}],
    "color_fx_photo_filter": [{"color_hex": "#3a7", "density": 85.0}],
    "color_fx_vibrance": [{"vibrance": -80.0, "saturation": -60.0, "strength": 1.7}],
}


def reference(node_type: str, frames: np.ndarray, params: dict, offset: int = 0) -> np.ndarray:
    fn = color_fx_numpy.FX_REGISTRY[node_type.removeprefix("color_fx_")]
    out = []
    for index, frame in enumerate(frames, offset):
        extra = {"frame_index": index} if node_type == GRAIN else {}
        out.append(np.clip(fn(frame.copy(), params, **extra), 0.0, 1.0))
    return np.stack(out)


def ported(loaded, node_type: str, frames: np.ndarray, params: dict, offset: int = 0) -> np.ndarray:
    fn = loaded.fx_torch.TORCH_REGISTRY[node_type.removeprefix("color_fx_")]
    source = torch.from_numpy(frames.copy())
    out = (fn(source, params, offset) if node_type == GRAIN else fn(source, params)).clamp(0.0, 1.0)
    assert out.dtype == torch.float32 and out.shape == source.shape
    np.testing.assert_array_equal(source.numpy(), frames)  # the input is not changed
    return out.numpy()


def test_every_color_type_is_ported(loaded):
    assert set(loaded.fx_torch.TORCH_REGISTRY) == {node_type.removeprefix("color_fx_") for node_type in PORTED}


@pytest.mark.parametrize("node_type", PORTED)
def test_golden_cases_match_the_numpy_reference(loaded, node_type):
    for case in golden_cases.cases_for(loaded, node_type):
        params = loaded.core.normalize_settings(case.settings, node_type)
        if params.get("grain_noise") == "Fast":
            continue
        frames = fixtures.array(case.fixture)
        np.testing.assert_allclose(
            ported(loaded, node_type, frames, params),
            reference(node_type, frames, params),
            atol=1e-5,
            rtol=0,
            err_msg=case.name,
        )


@pytest.mark.parametrize("node_type", PORTED)
def test_large_batches_match_the_numpy_reference(loaded, node_type):
    rng = np.random.default_rng(11)
    frames = rng.random((3, 96, 128, 3), dtype=np.float32)
    frames[0, :8] = np.linspace(0, 1, 128, dtype=np.float32)[None, :, None]  # greys: no hue
    frames[1, :4] = 0.0
    frames[1, 4:8] = 1.0
    for settings in EXTRA[node_type]:
        params = loaded.core.normalize_settings(settings, node_type)
        batch = ported(loaded, node_type, frames, params)
        np.testing.assert_allclose(
            batch, reference(node_type, frames, params), atol=1e-5, rtol=0, err_msg=str(settings)
        )
        # A frame's result does not depend on the other frames of the batch.
        alone = ported(loaded, node_type, frames[1:2], params, offset=1)
        np.testing.assert_allclose(batch[1:2], alone, atol=1e-6, rtol=0, err_msg=str(settings))


@pytest.mark.parametrize("node_type", sorted(color_reference.REFERENCES))
def test_the_numpy_reference_matches_the_float64_reference(loaded, node_type):
    rng = np.random.default_rng(12)
    frames = rng.random((2, 96, 128, 3), dtype=np.float32)
    for settings in EXTRA[node_type]:
        params = loaded.core.normalize_settings(settings, node_type)
        expected = np.stack([color_reference.REFERENCES[node_type](frame, params) for frame in frames])
        np.testing.assert_allclose(
            reference(node_type, frames, params), expected, atol=1e-5, rtol=0, err_msg=str(settings)
        )


def test_film_grain_keeps_its_frame_index_across_chunks(loaded, monkeypatch):
    node_type = "color_fx_film_grain"
    node = loaded.node_class(node_type)()
    preset, payload = golden_cases.node_inputs(loaded, node_type, {})
    frames = fixtures.tensor("rgb_basic").repeat(5, 1, 1, 1)
    whole = node.apply(frames, preset, payload)["result"][0]
    monkeypatch.setattr(loaded.core, "frames_per_chunk", lambda device, height, width, count, min_frames=1: 2)
    assert torch.equal(node.apply(frames, preset, payload)["result"][0], whole)
    assert not torch.equal(whole[0], whole[2])
