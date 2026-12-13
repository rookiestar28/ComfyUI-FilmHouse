"""Characterization cases for all node types, and the golden comparison shared by tests and tooling.

A golden records what the code does today, defects included. It changes only in the item that intends
to change that output (see tests/TEST_SOP.md). Cases that raise on the current code are not goldens;
they are strict xfail pins in test_known_defects.py.
"""

from __future__ import annotations

import json
import platform
from dataclasses import dataclass, field
from pathlib import Path

import fixtures
import numpy as np
import PIL
import torch
from harness import REPO_ROOT, LoadedPackage

GOLDEN_DIR = REPO_ROOT / "tests" / "goldens"
SHARPNESS_TYPES = ("sharpnessmax", "clarity", "texture", "smart_sharpen", "unsharp_mask", "high_pass")
COLOR_TYPES = (
    "color_fx_channel_mixer",
    "color_fx_color_balance",
    "color_fx_css_filters",
    "color_fx_dctl_tone_mapper",
    "color_fx_hsl",
    "color_fx_matrix_3x3",
    "color_fx_photo_filter",
    "color_fx_vibrance",
    "color_fx_curves",
    "color_fx_film_grain",
)
NODE_TYPES = SHARPNESS_TYPES + COLOR_TYPES
# Maximum absolute error. The Color FX goldens were written by the NumPy implementation; the PyTorch
# one is held to them at this tolerance.
THRESHOLDS = dict.fromkeys(NODE_TYPES, 1e-5)

# Preset cases are listed explicitly, so that untracked preset files in a working tree cannot change
# the case list. test_goldens.py checks this list against the tracked preset files.
PRESET_FOLDERS = {
    "sharpnessmax": "Sharpness_SharpnessMax",
    "clarity": "Sharpness_Clarity",
    "texture": "Sharpness_Texture",
    "smart_sharpen": "Sharpness_SmartSharpen",
    "unsharp_mask": "Sharpness_UnsharpMask",
    "high_pass": "Sharpness_HighPass",
    **{key: key for key in COLOR_TYPES},
    "color_fx_film_grain": "filters_film_grain",
}
PRESET_NAMES = {
    "sharpnessmax": ("Clean Upscale", "Landscape Max", "Micro Texture", "Product Crisp", "Soft Portrait"),
    "clarity": ("Natural Clarity", "Soft Portrait Clarity", "Strong Local Contrast"),
    "texture": ("Fine Texture", "Natural Texture", "Strong Texture"),
    "smart_sharpen": ("Clean Upscale Smart", "Crisp Smart Sharpen", "Natural Smart Sharpen"),
    "unsharp_mask": ("Fine USM", "Natural Unsharp Mask", "Strong USM"),
    "high_pass": ("Crisp High Pass", "Natural High Pass", "Soft Light High Pass"),
    "color_fx_channel_mixer": ("Mono Red Luma", "Neutral"),
    "color_fx_color_balance": ("Cool Shadows", "Neutral", "Warm Midtones"),
    "color_fx_css_filters": ("Neutral", "Punchy", "Soft Sepia"),
    "color_fx_dctl_tone_mapper": ("Filmic Strong Contrast", "Neutral Filmic"),
    "color_fx_hsl": ("Cyan Blues", "Muted Colors", "Neutral"),
    "color_fx_matrix_3x3": ("Identity", "Warm Matrix"),
    "color_fx_photo_filter": ("Cooling Blue", "Warming 85"),
    "color_fx_vibrance": ("Desaturated Film", "Natural Vibrance", "Neutral"),
    "color_fx_curves": ("Linear", "Matte Lift", "Negative", "New Preset", "Soft Contrast"),
    "color_fx_film_grain": ("Classic 400 ISO", "Fine Film Grain", "Push Process Coarse"),
}
# In DEFAULT_PRESETS without a tracked file: the package writes it on import.
GENERATED_PRESET_NAMES = {"color_fx_film_grain": ("Vintage Lens",)}


@dataclass(frozen=True)
class Case:
    name: str
    settings: dict = field(default_factory=dict)
    preset: str = "golden"
    fixture: str = "rgb_basic"
    mask: str = "mask_soft"
    # Compositing is one shared path (_PresetAppNodeBase.apply), so only `neutral` and the mask-control
    # cases also store a masked output.
    variants: tuple = ("nomask",)


def _value_cases(key: str, *values, **extra) -> list[Case]:
    return [Case(f"{key}={value}", {**extra, key: value}) for value in values]


def _large(name: str, settings: dict, variants: tuple = ("nomask",)) -> Case:
    return Case(name, settings, fixture="rgb_large", mask="mask_large", variants=variants)


def _curves(rgb: list, r: list | None = None, b: list | None = None) -> str:
    identity = [[0.0, 0.0], [1.0, 1.0]]
    return json.dumps({"rgb": rgb, "r": r or identity, "g": identity, "b": b or identity})


def _mask_controls(**settings) -> Case:
    return Case(
        "mask_invert_blur_opacity",
        {**settings, "invert_mask": "Yes", "mask_blur": 4.0, "mask_opacity": 0.5},
        mask="mask_hard",
        variants=("mask",),
    )


def _boundary_cases(node_type: str) -> list[Case]:
    if node_type == "sharpnessmax":
        pipelines = ("USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack")
        return [
            *_value_cases("pipeline", *pipelines),
            Case("rgb_maximum_stack", {"pipeline": "Maximum Stack", "mode_color": "RGB"}),
            Case("sharpen_amount=5", {"sharpen_amount": 5.0}),
            _mask_controls(),
        ]
    if node_type == "clarity":
        return [
            *_value_cases("clarity_strength", -1.0, 1.0),
            *_value_cases("clarity_radius", 1.0),
            Case("rgb_mode", {"mode_color": "RGB"}),
            _large("clarity_radius=200", {"clarity_radius": 200.0, "clarity_strength": 0.35}),
            Case("batch2", fixture="batch2"),
        ]
    if node_type == "texture":
        return [
            *_value_cases("texture_strength", -1.0, 1.0),
            *_value_cases("texture_radius", 0.3, 10.0),
            Case("rgb_mode", {"mode_color": "RGB"}),
        ]
    if node_type == "smart_sharpen":
        return [
            *_value_cases("smart_amount", 0.0, 5.0),
            *_value_cases("smart_radius", 0.0),
            *_value_cases("reduce_noise", 0.0, 1.0),
            _large("smart_radius=50", {"smart_radius": 50.0, "smart_amount": 1.2}),
        ]
    if node_type == "unsharp_mask":
        return [
            *_value_cases("sharpen_amount", 0.0, 5.0),
            *_value_cases("sharpen_radius", 0.0),
            *_value_cases("threshold", 0.2),
            Case("rgb_mode_threshold", {"mode_color": "RGB", "threshold": 0.01}),
            _large("sharpen_radius=50", {"sharpen_radius": 50.0}),
            _large(
                "mask_blur=100",
                {"sharpen_radius": 2.0, "mask_blur": 100.0},
                variants=("mask",),
            ),
        ]
    if node_type == "high_pass":
        return [
            *_value_cases("highpass_amount", 0.0, 3.0),
            *_value_cases("highpass_radius", 0.0),
            *_value_cases("highpass_opacity", 0.0),
            Case("softlight", {"highpass_blend": "SoftLight"}),
            Case("rgb_mode", {"mode_color": "RGB"}),
            _large("highpass_radius=100", {"highpass_radius": 100.0}),
        ]
    if node_type == "color_fx_channel_mixer":
        return [
            *_value_cases("red_source", -200.0, 200.0),
            *_value_cases("constant", -200.0, 200.0),
            Case("green_output", {"output_channel": "Green", "blue_source": 80.0}),
            Case("blue_output", {"output_channel": "Blue", "green_source": 80.0}),
            Case("preserve_luminosity", {"green_source": 80.0, "preserve_luminosity": True}),
        ]
    if node_type == "color_fx_color_balance":
        cases = [
            Case(f"{zone}_{sign}", {"adjust_type": zone, "cyan_red": sign, "magenta_green": -sign, "yellow_blue": sign})
            for zone in ("shadows", "midtones", "highlights")
            for sign in (-100.0, 100.0)
        ]
        return [*cases, Case("no_preserve", {"cyan_red": 60.0, "preserve_luminosity": False})]
    if node_type == "color_fx_css_filters":
        return [
            *_value_cases("blur", 20.0),
            *_value_cases("brightness", 0.0, 300.0),
            *_value_cases("contrast", 0.0, 300.0),
            *_value_cases("saturate", 0.0, 300.0),
            *_value_cases("grayscale", 100.0),
            *_value_cases("sepia", 100.0),
            *_value_cases("hue_rotate", -180.0, 180.0),
            *_value_cases("invert", 100.0),
            Case("dark_contrast", {"contrast": 150.0}, fixture="rgb_dark"),
            Case("grad_float_neutral", fixture="grad_float"),
        ]
    if node_type == "color_fx_dctl_tone_mapper":
        return [
            *_value_cases("mode", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish"),
            *_value_cases("exposure", -5.0, 5.0),
            *_value_cases("contrast", 0.0, 3.0),
            *_value_cases("shadow_lift", -1.0, 1.0),
            *_value_cases("black_floor", 0.25),
            *_value_cases("saturation", 0.0, 3.0),
            Case("saturation_preserve", {"saturation": 2.0, "preserve_luminosity": True}),
            Case("strength_2_unclamped", {"strength": 2.0, "clamp_output": False}),
            Case("dark", fixture="rgb_dark"),
            Case("bright", fixture="rgb_bright"),
        ]
    if node_type == "color_fx_hsl":
        targets = ("Reds", "Yellows", "Greens", "Cyans", "Blues", "Magentas")
        return [
            *_value_cases("hue", -180.0, 180.0),
            *_value_cases("saturation", -100.0, 100.0),
            *_value_cases("lightness", -100.0, 100.0),
            *[Case(f"target_{t}", {"target": t, "hue": 60.0, "saturation": 40.0, "lightness": 20.0}) for t in targets],
            Case("colorize", {"colorize": True, "colorize_hue": 210.0, "colorize_saturation": 60.0}),
            Case("colorize_light", {"colorize": True, "colorize_hue": 30.0, "lightness": 40.0}),
        ]
    if node_type == "color_fx_matrix_3x3":
        return [
            *_value_cases("m00", -3.0, 3.0),
            *_value_cases("offset_r", -1.0, 1.0),
            *_value_cases("strength", 0.0, 2.0, m01=0.5),
            Case("preserve_luminosity", {"m01": 0.8, "preserve_luminosity": True}),
            Case("unclamped", {"m00": 2.0, "clamp_output": False}),
        ]
    if node_type == "color_fx_photo_filter":
        return [
            *_value_cases("density", 0.0, 100.0),
            *_value_cases("color_hex", "#000000", "#FFFFFF", "#FF0000"),
            Case("no_preserve", {"density": 60.0, "preserve_luminosity": False}),
        ]
    if node_type == "color_fx_vibrance":
        return [
            *_value_cases("vibrance", -100.0, 100.0),
            *_value_cases("saturation", -100.0, 100.0),
            *_value_cases("strength", 0.0, 2.0, vibrance=50.0),
            Case("no_skin_protect", {"vibrance": 60.0, "protect_skin_tones": False}),
        ]
    if node_type == "color_fx_curves":
        s_curve = [[0.0, 0.0], [0.25, 0.15], [0.75, 0.85], [1.0, 1.0]]
        lift = [[0.0, 0.1], [1.0, 0.9]]
        return [
            Case("smooth_s", {"all_curves_json": _curves(s_curve)}),
            Case("per_channel", {"all_curves_json": _curves(lift, r=s_curve, b=lift)}),
            Case("linear_two_points", {"curve_mode": "Linear", "all_curves_json": _curves(lift)}),
            Case("grad_float_neutral", fixture="grad_float"),
            Case("linear_multi_point", {"curve_mode": "Linear", "all_curves_json": _curves(s_curve)}),
        ]
    if node_type == "color_fx_film_grain":
        grain_types = ("gaussian", "poisson", "perlin", "uniform", "laplacian")
        return [
            *_value_cases("grain_amount", 0.0, 1.0),
            *_value_cases("grain_size", 0.5, 16.0),
            *_value_cases("grain_softness", 0.0, 3.0),
            *_value_cases("halation_strength", 1.0),
            *_value_cases("vignette_strength", 1.0),
            *_value_cases("chromatic_aberration", 5.0),
            *_value_cases("lens_distortion", -0.5, 0.5),
            *_value_cases("grain_seed", 999999.0),
            Case("monochrome", {"grain_monochrome": True}),
            Case("bright_halation", {"halation_strength": 0.5}, fixture="rgb_bright"),
            # Frame-to-frame behavior today; M1-02 compares its Static mode with these.
            *[Case(f"batch2_{g}", {"grain_type": g}, fixture="batch2") for g in grain_types],
            *[Case(f"type_{g}", {"grain_type": g}) for g in grain_types],
            # The hash noise of `grain_noise` Fast, which is another pattern than Legacy.
            *[Case(f"fast_{g}", {"grain_noise": "Fast", "grain_type": g}) for g in grain_types],
            Case("fast_batch2", {"grain_noise": "Fast"}, fixture="batch2"),
            Case("fast_coarse", {"grain_noise": "Fast", "grain_size": 3.0, "grain_softness": 1.0}),
            _mask_controls(),
        ]
    raise KeyError(node_type)


def _preset_settings(loaded: LoadedPackage, node_type: str, name: str) -> dict:
    path = loaded.root / "presets" / PRESET_FOLDERS[node_type] / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8"))


def cases_for(loaded: LoadedPackage, node_type: str) -> list[Case]:
    names = PRESET_NAMES[node_type] + GENERATED_PRESET_NAMES.get(node_type, ())
    # `neutral` has no settings, so it renders the type's first default preset (node_inputs), not neutral
    # settings; so do the other cases without settings.
    cases = [Case("neutral", variants=("nomask", "mask"))]
    cases += [Case(f"preset {name}", _preset_settings(loaded, node_type, name), preset=name) for name in names]
    cases += _boundary_cases(node_type)
    if len({case.name for case in cases}) != len(cases):
        raise ValueError(f"duplicate case name in {node_type}")
    return cases


def raw_settings(node_type: str, preset: str, settings: dict) -> str:
    return json.dumps({"version": 6, "node_type": node_type, "preset": preset, "settings": settings})


def node_inputs(loaded: LoadedPackage, node_type: str, settings: dict, preset: str = "golden") -> tuple[str, str]:
    """The `preset` and `raw_settings` a node is run with.

    Empty settings are not embedded settings, so the node reads a preset file: name the type's first
    default preset. A preset that does not exist is refused.
    """
    if not settings:
        preset = next(iter(loaded.core.DEFAULT_PRESETS[node_type]))
        bundled = REPO_ROOT / "presets" / PRESET_FOLDERS[node_type] / f"{preset}.json"
        assert bundled.is_file(), f"{node_type}: {preset} is not a bundled preset"
    return preset, raw_settings(node_type, preset, settings)


def run_case(loaded: LoadedPackage, node_type: str, case: Case, variant: str) -> tuple[np.ndarray, np.ndarray]:
    """Run one case through the node's apply(), the same entry point ComfyUI calls."""
    node = loaded.node_class(node_type)()
    preset, payload = node_inputs(loaded, node_type, case.settings, case.preset)
    image, mask = node.apply(
        fixtures.tensor(case.fixture),
        preset,
        payload,
        mask=fixtures.tensor(case.mask) if variant == "mask" else None,
    )["result"]
    return image.detach().cpu().numpy().copy(), mask.detach().cpu().numpy().copy()


def compute_outputs(loaded: LoadedPackage, node_type: str) -> dict[str, np.ndarray]:
    outputs: dict[str, np.ndarray] = {}
    for case in cases_for(loaded, node_type):
        for variant in case.variants:
            image, mask = run_case(loaded, node_type, case, variant)
            outputs[f"{case.name}|{variant}|image"] = image
            outputs[f"{case.name}|{variant}|mask"] = mask
    return outputs


def manifest(loaded: LoadedPackage, node_type: str) -> dict:
    return {
        "node_type": node_type,
        "cases": [
            {
                "name": case.name,
                "preset": case.preset,
                "fixture": case.fixture,
                "mask": case.mask,
                "variants": list(case.variants),
                "settings": case.settings,
            }
            for case in cases_for(loaded, node_type)
        ],
        "versions": {
            "python": platform.python_version(),
            "torch": torch.__version__,
            "numpy": np.__version__,
            "pillow": PIL.__version__,
        },
        "platform": platform.platform(),
    }


def golden_path(node_type: str, directory: Path = GOLDEN_DIR) -> Path:
    return Path(directory) / f"{node_type}.npz"


def read_golden(path: Path) -> tuple[dict, dict[str, np.ndarray]]:
    with np.load(path, allow_pickle=False) as data:
        stored = {key: data[key] for key in data.files if key != "manifest"}
        meta = json.loads(str(data["manifest"]))
    return meta, stored


def differences(expected: dict[str, np.ndarray], actual: dict[str, np.ndarray], threshold: float) -> list[str]:
    """Describe every output that is missing, extra, reshaped, or beyond the threshold."""
    problems = [f"{key}: missing from current cases" for key in sorted(expected.keys() - actual.keys())]
    problems += [f"{key}: has no golden" for key in sorted(actual.keys() - expected.keys())]
    for key in sorted(expected.keys() & actual.keys()):
        old, new = expected[key], actual[key]
        if old.shape != new.shape or old.dtype != new.dtype:
            problems.append(f"{key}: {old.dtype}{old.shape} became {new.dtype}{new.shape}")
            continue
        delta = np.abs(old.astype(np.float64) - new.astype(np.float64))
        if not np.isfinite(delta).all() or delta.max(initial=0.0) > threshold:
            problems.append(f"{key}: max |d|={delta.max():.3e} mean |d|={delta.mean():.3e}")
    return problems


def check_node(loaded: LoadedPackage, node_type: str, directory: Path = GOLDEN_DIR) -> list[str]:
    path = golden_path(node_type, directory)
    if not path.is_file():
        return [f"{path.name}: golden file is missing"]
    meta, stored = read_golden(path)
    problems = []
    if meta["cases"] != manifest(loaded, node_type)["cases"]:
        problems.append("case definitions differ from the golden manifest")
    return problems + differences(stored, compute_outputs(loaded, node_type), THRESHOLDS[node_type])
