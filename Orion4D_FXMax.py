# Orion4D_FXMax/Orion4D_FXMax.py
# Preset-driven receiver nodes + HTML/JS app bridge for ComfyUI.

import asyncio
import io
import json
import hashlib
import logging
import re
import secrets
import threading
from concurrent.futures import ThreadPoolExecutor

from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import torch
import torch.nn.functional as F

try:
    from aiohttp import web
    from server import PromptServer
except Exception:  # ComfyUI is not available during static checks.
    web = None
    PromptServer = None

try:
    from PIL import Image
except Exception:
    Image = None

from .utils import (
    ensure_tensor_bchw,
    to_bhwc,
    clamp01,
    gaussian_blur,
    guided_smooth,
    rgb_to_luma,
    luma_to_rgb,
    midtone_mask,
    blend_overlay,
    blend_soft_light,
    apply_opacity,
    ensure_mask_b1hw,
    blur_mask,
    apply_mask_to_effect,
    split_channels,
    merge_channels,
)
from ._host import compute_device, frames_per_chunk, intermediate_device, map_frames
from . import preset_store
from .color_fx_common import GRAIN_TYPES
from .color_fx_torch import FRAME_AWARE_FX, TORCH_REGISTRY
from .preset_store import safe_name as _safe_preset_name

ROOT_DIR = Path(__file__).resolve().parent
PRESETS_DIR = ROOT_DIR / "presets"

PIPELINES = ["Balanced", "USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack"]
MODE_COLORS = ["Luma", "RGB"]
HIGH_PASS_BLEND = ["Overlay", "SoftLight"]
YES_NO = ["No", "Yes"]
CURVES_DEFAULT_JSON = json.dumps({"rgb": [[0.0, 0.0], [1.0, 1.0]], "r": [[0.0, 0.0], [1.0, 1.0]], "g": [[0.0, 0.0], [1.0, 1.0]], "b": [[0.0, 0.0], [1.0, 1.0]]})

DEFAULT_SETTINGS: Dict[str, Any] = {
    "pipeline": "Balanced",
    "mode_color": "Luma",
    "texture_strength": 0.20,
    "texture_radius": 1.2,
    "clarity_strength": 0.18,
    "clarity_radius": 22.0,
    "midtone_softness": 0.35,
    "sharpen_amount": 0.75,
    "sharpen_radius": 1.4,
    "threshold": 0.005,
    "smart_amount": 0.65,
    "smart_radius": 1.8,
    "reduce_noise": 0.15,
    "fade_shadows": 0.15,
    "fade_highlights": 0.15,
    "highpass_amount": 0.20,
    "highpass_radius": 2.4,
    "highpass_blend": "SoftLight",
    "highpass_opacity": 0.45,
    "mask_blur": 0.0,
    "mask_opacity": 1.0,
    "invert_mask": "No",
}

NODE_TYPE_SPECS: Dict[str, Dict[str, str]] = {
    "sharpnessmax": {"folder": "Sharpness_SharpnessMax", "label": "SharpnessMax"},
    "clarity": {"folder": "Sharpness_Clarity", "label": "Clarity"},
    "texture": {"folder": "Sharpness_Texture", "label": "Texture"},
    "smart_sharpen": {"folder": "Sharpness_SmartSharpen", "label": "Smart Sharpen"},
    "unsharp_mask": {"folder": "Sharpness_UnsharpMask", "label": "Unsharp Mask"},
    "high_pass": {"folder": "Sharpness_HighPass", "label": "High Pass"},
}

# Color FX app nodes. Preset folders follow the requested color_fx_xxx convention.
COLOR_NODE_TYPE_SPECS: Dict[str, Dict[str, str]] = {
    "color_fx_channel_mixer": {"folder": "color_fx_channel_mixer", "label": "Channel Mixer"},
    "color_fx_color_balance": {"folder": "color_fx_color_balance", "label": "Color Balance"},
    "color_fx_css_filters": {"folder": "color_fx_css_filters", "label": "CSS Filters"},
    "color_fx_dctl_tone_mapper": {"folder": "color_fx_dctl_tone_mapper", "label": "DCTL Tone Mapper"},
    "color_fx_hsl": {"folder": "color_fx_hsl", "label": "HSL"},
    "color_fx_matrix_3x3": {"folder": "color_fx_matrix_3x3", "label": "Matrix 3x3"},
    "color_fx_photo_filter": {"folder": "color_fx_photo_filter", "label": "Photo Filter"},
    "color_fx_vibrance": {"folder": "color_fx_vibrance", "label": "Vibrance"},
    "color_fx_curves": {"folder": "color_fx_curves", "label": "Curves"},
    "color_fx_film_grain": {"folder": "filters_film_grain", "label": "Film Grain"},
}
NODE_TYPE_SPECS.update(COLOR_NODE_TYPE_SPECS)

TYPE_DEFAULT_SETTINGS: Dict[str, Dict[str, Any]] = {
    "sharpnessmax": {},
    "clarity": {
        "mode_color": "Luma",
        "clarity_strength": 0.35,
        "clarity_radius": 24.0,
        "midtone_softness": 0.35,
    },
    "texture": {
        "mode_color": "Luma",
        "texture_strength": 0.40,
        "texture_radius": 2.0,
    },
    "smart_sharpen": {
        "smart_amount": 1.20,
        "smart_radius": 1.8,
        "reduce_noise": 0.15,
        "fade_shadows": 0.20,
        "fade_highlights": 0.20,
    },
    "unsharp_mask": {
        "mode_color": "Luma",
        "sharpen_amount": 1.00,
        "sharpen_radius": 2.0,
        "threshold": 0.0,
    },
    "high_pass": {
        "mode_color": "Luma",
        "highpass_amount": 1.00,
        "highpass_radius": 3.0,
        "highpass_blend": "Overlay",
        "highpass_opacity": 1.00,
    },
    "color_fx_channel_mixer": {"output_channel": "Red", "red_source": 100.0, "green_source": 0.0, "blue_source": 0.0, "constant": 0.0, "monochrome": False, "preserve_luminosity": False},
    "color_fx_color_balance": {"adjust_type": "midtones", "cyan_red": 0.0, "magenta_green": 0.0, "yellow_blue": 0.0, "preserve_luminosity": True},
    "color_fx_css_filters": {"blur": 0.0, "brightness": 100.0, "contrast": 100.0, "saturate": 100.0, "grayscale": 0.0, "sepia": 0.0, "hue_rotate": 0.0, "invert": 0.0},
    "color_fx_dctl_tone_mapper": {"mode": "Filmic Soft", "exposure": 0.0, "contrast": 1.0, "pivot": 0.18, "highlight_rolloff": 0.65, "shadow_lift": 0.0, "black_floor": 0.0, "saturation": 1.0, "preserve_luminosity": False, "strength": 1.0, "clamp_output": True},
    "color_fx_hsl": {"target": "Master", "hue": 0.0, "saturation": 0.0, "lightness": 0.0, "colorize": False, "colorize_hue": 0.0, "colorize_saturation": 25.0},
    "color_fx_matrix_3x3": {"m00": 1.0, "m01": 0.0, "m02": 0.0, "m10": 0.0, "m11": 1.0, "m12": 0.0, "m20": 0.0, "m21": 0.0, "m22": 1.0, "offset_r": 0.0, "offset_g": 0.0, "offset_b": 0.0, "strength": 1.0, "preserve_luminosity": False, "clamp_output": True},
    "color_fx_photo_filter": {"color_hex": "#EC8A3C", "density": 25.0, "preserve_luminosity": True},
    "color_fx_vibrance": {"vibrance": 0.0, "saturation": 0.0, "protect_skin_tones": True, "strength": 1.0},
    "color_fx_curves": {"all_curves_json": CURVES_DEFAULT_JSON, "curve_mode": "Smooth"},
    "color_fx_film_grain": {
        "grain_type": "poisson",
        "grain_motion": "Per frame",
        "grain_noise": "Legacy",
        "grain_amount": 0.18,
        "grain_size": 1.5,
        "grain_softness": 0.20,
        "grain_monochrome": False,
        "grain_chroma": 0.22,
        "saturation_mix": 0.22,
        "adaptive_grain": 0.30,
        "grain_shadow_boost": 0.65,
        "grain_highlight_protect": 0.45,
        "halation_strength": 0.0,
        "vignette_strength": 0.0,
        "chromatic_aberration": 0.0,
        "lens_distortion": 0.0,
        "grain_seed": 0.0,
    },
}

DEFAULT_PRESETS: Dict[str, Dict[str, Dict[str, Any]]] = {
    "sharpnessmax": {
        "Soft Portrait": {
            **DEFAULT_SETTINGS,
            "pipeline": "Balanced",
            "mode_color": "Luma",
            "texture_strength": 0.10,
            "texture_radius": 1.2,
            "clarity_strength": 0.08,
            "clarity_radius": 18.0,
            "sharpen_amount": 0.35,
            "smart_amount": 0.45,
            "highpass_amount": 0.0,
        },
        "Product Crisp": {
            **DEFAULT_SETTINGS,
            "pipeline": "Balanced",
            "mode_color": "Luma",
            "texture_strength": 0.25,
            "clarity_strength": 0.18,
            "sharpen_amount": 0.85,
            "smart_amount": 0.70,
            "highpass_amount": 0.30,
            "highpass_opacity": 0.45,
        },
        "Landscape Max": {
            **DEFAULT_SETTINGS,
            "pipeline": "Maximum Stack",
            "mode_color": "Luma",
            "texture_strength": 0.35,
            "texture_radius": 1.7,
            "clarity_strength": 0.32,
            "clarity_radius": 34.0,
            "sharpen_amount": 1.05,
            "smart_amount": 0.90,
            "highpass_amount": 0.45,
            "highpass_opacity": 0.55,
        },
        "Micro Texture": {
            **DEFAULT_SETTINGS,
            "pipeline": "Texture + Clarity",
            "mode_color": "Luma",
            "texture_strength": 0.55,
            "texture_radius": 0.9,
            "clarity_strength": 0.05,
            "sharpen_amount": 0.35,
            "smart_amount": 0.30,
            "highpass_amount": 0.15,
        },
        "Clean Upscale": {
            **DEFAULT_SETTINGS,
            "pipeline": "Balanced",
            "mode_color": "Luma",
            "texture_strength": 0.18,
            "clarity_strength": 0.12,
            "sharpen_amount": 0.70,
            "smart_amount": 0.60,
            "reduce_noise": 0.25,
            "fade_shadows": 0.20,
            "fade_highlights": 0.20,
            "highpass_amount": 0.20,
        },
    },
    "clarity": {
        "Natural Clarity": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["clarity"]},
        "Soft Portrait Clarity": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["clarity"], "clarity_strength": 0.12, "clarity_radius": 18.0},
        "Strong Local Contrast": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["clarity"], "clarity_strength": 0.65, "clarity_radius": 36.0},
    },
    "texture": {
        "Natural Texture": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["texture"]},
        "Fine Texture": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["texture"], "texture_strength": 0.25, "texture_radius": 1.0},
        "Strong Texture": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["texture"], "texture_strength": 0.75, "texture_radius": 1.6},
    },
    "smart_sharpen": {
        "Natural Smart Sharpen": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["smart_sharpen"]},
        "Clean Upscale Smart": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["smart_sharpen"], "smart_amount": 0.90, "reduce_noise": 0.30, "fade_shadows": 0.25, "fade_highlights": 0.25},
        "Crisp Smart Sharpen": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["smart_sharpen"], "smart_amount": 1.70, "reduce_noise": 0.10},
    },
    "unsharp_mask": {
        "Natural Unsharp Mask": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["unsharp_mask"]},
        "Fine USM": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["unsharp_mask"], "sharpen_amount": 0.65, "sharpen_radius": 1.0, "threshold": 0.005},
        "Strong USM": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["unsharp_mask"], "sharpen_amount": 1.75, "sharpen_radius": 2.8, "threshold": 0.008},
    },
    "high_pass": {
        "Natural High Pass": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["high_pass"]},
        "Soft Light High Pass": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["high_pass"], "highpass_amount": 0.55, "highpass_radius": 2.4, "highpass_blend": "SoftLight", "highpass_opacity": 0.65},
        "Crisp High Pass": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["high_pass"], "highpass_amount": 1.35, "highpass_radius": 3.2, "highpass_blend": "Overlay", "highpass_opacity": 0.85},
    },
    "color_fx_channel_mixer": {
        "Neutral": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_channel_mixer"]},
        "Mono Red Luma": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_channel_mixer"], "monochrome": True, "red_source": 40.0, "green_source": 40.0, "blue_source": 20.0},
    },
    "color_fx_color_balance": {
        "Neutral": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_color_balance"]},
        "Warm Midtones": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_color_balance"], "cyan_red": 8.0, "yellow_blue": -8.0},
        "Cool Shadows": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_color_balance"], "adjust_type": "shadows", "cyan_red": -8.0, "yellow_blue": 10.0},
    },
    "color_fx_css_filters": {
        "Neutral": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_css_filters"]},
        "Punchy": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_css_filters"], "brightness": 103.0, "contrast": 115.0, "saturate": 112.0},
        "Soft Sepia": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_css_filters"], "sepia": 28.0, "contrast": 92.0},
    },
    "color_fx_dctl_tone_mapper": {
        "Neutral Filmic": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_dctl_tone_mapper"]},
        "Filmic Strong Contrast": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_dctl_tone_mapper"], "mode": "Filmic Strong", "contrast": 1.25, "saturation": 1.10},
    },
    "color_fx_hsl": {
        "Neutral": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_hsl"]},
        "Muted Colors": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_hsl"], "saturation": -25.0},
        "Cyan Blues": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_hsl"], "target": "Blues", "hue": -20.0, "saturation": 15.0},
    },
    "color_fx_matrix_3x3": {
        "Identity": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_matrix_3x3"]},
        "Warm Matrix": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_matrix_3x3"], "m00": 1.08, "m11": 1.0, "m22": 0.92},
    },
    "color_fx_photo_filter": {
        "Warming 85": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_photo_filter"]},
        "Cooling Blue": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_photo_filter"], "color_hex": "#4A7DFF", "density": 18.0},
    },
    "color_fx_vibrance": {
        "Neutral": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_vibrance"]},
        "Natural Vibrance": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_vibrance"], "vibrance": 35.0, "saturation": 5.0},
        "Desaturated Film": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_vibrance"], "vibrance": -10.0, "saturation": -25.0},
    },
    "color_fx_curves": {
        "Linear": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_curves"], "curve_mode": "Linear"},
        "Soft Contrast": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_curves"], "curve_mode": "Smooth", "all_curves_json": json.dumps({"rgb": [[0.0, 0.0], [0.25, 0.20], [0.50, 0.50], [0.75, 0.82], [1.0, 1.0]], "r": [[0.0, 0.0], [1.0, 1.0]], "g": [[0.0, 0.0], [1.0, 1.0]], "b": [[0.0, 0.0], [1.0, 1.0]]})},
        "Matte Lift": {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS["color_fx_curves"], "curve_mode": "Smooth", "all_curves_json": json.dumps({"rgb": [[0.0, 0.08], [0.25, 0.23], [0.50, 0.50], [0.80, 0.78], [1.0, 0.96]], "r": [[0.0, 0.0], [1.0, 1.0]], "g": [[0.0, 0.0], [1.0, 1.0]], "b": [[0.0, 0.0], [1.0, 1.0]]})},
    },
    "color_fx_film_grain": {
        "Fine Film Grain": {
            **DEFAULT_SETTINGS,
            **TYPE_DEFAULT_SETTINGS["color_fx_film_grain"],
            "grain_type": "gaussian",
            "grain_amount": 0.12,
            "grain_size": 1.0,
            "grain_softness": 0.10,
            "saturation_mix": 0.08,
            "grain_shadow_boost": 0.45,
            "grain_highlight_protect": 0.55,
        },
        "Classic 400 ISO": {
            **DEFAULT_SETTINGS,
            **TYPE_DEFAULT_SETTINGS["color_fx_film_grain"],
            "grain_type": "poisson",
            "grain_amount": 0.22,
            "grain_size": 1.7,
            "grain_softness": 0.25,
            "saturation_mix": 0.22,
            "adaptive_grain": 0.30,
            "grain_shadow_boost": 0.70,
            "grain_highlight_protect": 0.45,
            "halation_strength": 0.06,
            "vignette_strength": 0.08,
        },
        "Push Process Coarse": {
            **DEFAULT_SETTINGS,
            **TYPE_DEFAULT_SETTINGS["color_fx_film_grain"],
            "grain_type": "poisson",
            "grain_amount": 0.38,
            "grain_size": 3.2,
            "grain_softness": 0.35,
            "saturation_mix": 0.30,
            "adaptive_grain": 0.65,
            "grain_shadow_boost": 1.15,
            "grain_highlight_protect": 0.35,
            "halation_strength": 0.10,
            "vignette_strength": 0.18,
            "chromatic_aberration": 0.30,
        },
        "Vintage Lens": {
            **DEFAULT_SETTINGS,
            **TYPE_DEFAULT_SETTINGS["color_fx_film_grain"],
            "grain_type": "perlin",
            "grain_amount": 0.18,
            "grain_size": 2.2,
            "grain_softness": 0.45,
            "saturation_mix": 0.18,
            "adaptive_grain": 0.35,
            "halation_strength": 0.18,
            "vignette_strength": 0.24,
            "chromatic_aberration": 0.45,
            "lens_distortion": -0.08,
        },
    },
}

_CACHE_LOCK = threading.Lock()
# token -> {"original", "processed", "mask", "node_id"}: one entry per execution, oldest first.
_PREVIEW_CACHE: Dict[str, Dict[str, Any]] = {}
# node id -> the token of its latest entry, for the deprecated node-id routes only.
_NODE_INDEX: Dict[str, str] = {}
PREVIEW_CACHE_MAX_ITEMS = 32
PREVIEW_CACHE_MAX_BYTES = 128 * 1024 * 1024
PREVIEW_CACHE_MAX_LONG_EDGE = 1024
PREVIEW_KINDS = ("original", "processed", "mask")
_PREVIEW_TOKEN = re.compile(r"[A-Za-z0-9_-]{22}")  # secrets.token_urlsafe(16): 128 bits
_ROUTES_REGISTERED = False
MAX_PRESET_BODY = 64 * 1024

log = logging.getLogger(__name__)

# The settings measured in pixels: a render of a downscaled frame multiplies them by its scale.
PIXEL_SETTINGS = frozenset({
    "texture_radius", "clarity_radius", "sharpen_radius", "smart_radius", "highpass_radius", "mask_blur",
    "blur", "grain_size", "grain_softness", "chromatic_aberration",
})

# Guard: an exact preview render runs on these threads, never on the event loop, which would freeze the
# whole server. A slot is free again only when its render thread ends, not when a request is dropped.
RENDER_WORKERS = 2
_RENDER_POOL = ThreadPoolExecutor(max_workers=RENDER_WORKERS, thread_name_prefix="filmhouse-preview")
_RENDER_SLOTS = threading.BoundedSemaphore(RENDER_WORKERS)


def _safe_node_type(node_type: str) -> str:
    key = str(node_type or "sharpnessmax").strip().lower()
    return key if key in NODE_TYPE_SPECS else "sharpnessmax"


def _user_home() -> Optional[Path]:
    """<ComfyUI user directory>/default/filmhouse, or None outside ComfyUI: never a guessed path."""
    try:
        import folder_paths
    except ImportError:
        return None
    return Path(folder_paths.get_user_directory()) / "default" / "filmhouse"


def _preset_digest(settings: Dict[str, Any], node_type: str) -> str:
    return preset_store.digest(normalize_settings(settings, node_type))


def _preset_index(node_type: str) -> Dict[str, preset_store.Entry]:
    """The one list of a node type's presets. The first use copies older user presets out of the
    package: never at import."""
    key = _safe_node_type(node_type)
    home = _user_home()
    if home is not None:
        folders = {name: spec["folder"] for name, spec in NODE_TYPE_SPECS.items()}
        preset_store.migrate_once(PRESETS_DIR, home, folders, _preset_digest)
    return preset_store.index(PRESETS_DIR, home, NODE_TYPE_SPECS[key]["folder"], DEFAULT_PRESETS[key])


def _find_preset(name: str, node_type: str) -> Optional[preset_store.Entry]:
    return _preset_index(node_type).get(preset_store.key_of(name))


def _preset_names(node_type: str = "sharpnessmax") -> list[str]:
    return [entry.name for entry in _preset_index(node_type).values()]


def _choice(value: Any, allowed: list[str] | tuple[str, ...], fallback: str) -> str:
    value = str(value or fallback)
    return value if value in allowed else fallback


def _float(value: Any, fallback: float, min_value: float, max_value: float) -> float:
    try:
        value = float(value)
    except Exception:
        value = float(fallback)
    return max(min_value, min(max_value, value))



def _bool(value: Any, fallback: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value) if value is not None else bool(fallback)

def _color_hex(value: Any, fallback: str = "#FFFFFF") -> str:
    value = str(value or fallback).strip().upper()
    if not value.startswith("#"):
        value = "#" + value
    return value if re.match(r"^#[0-9A-F]{6}$", value) else fallback



def _curves_json(value: Any) -> str:
    """Normalize Curves JSON for storage in presets/raw_settings."""
    default = {"rgb": [[0.0, 0.0], [1.0, 1.0]], "r": [[0.0, 0.0], [1.0, 1.0]], "g": [[0.0, 0.0], [1.0, 1.0]], "b": [[0.0, 0.0], [1.0, 1.0]]}
    if isinstance(value, dict):
        data = value
    else:
        try:
            data = json.loads(str(value or ""))
        except Exception:
            data = default
    if not isinstance(data, dict):
        data = default

    def pts(key):
        raw = data.get(key, default[key])
        out = []
        if isinstance(raw, (list, tuple)):
            for p in raw:
                try:
                    if isinstance(p, dict):
                        x = float(p.get("x", 0.0))
                        y = float(p.get("y", 0.0))
                    else:
                        x = float(p[0])
                        y = float(p[1])
                    out.append([max(0.0, min(1.0, x)), max(0.0, min(1.0, y))])
                except Exception:
                    pass
        if len(out) < 2:
            out = default[key]
        out.sort(key=lambda q: q[0])
        return out

    normalized = {"rgb": pts("rgb"), "r": pts("r"), "g": pts("g"), "b": pts("b")}
    return json.dumps(normalized, separators=(",", ":"))

def normalize_settings(raw: Optional[Dict[str, Any]] = None, node_type: str = "sharpnessmax") -> Dict[str, Any]:
    key = _safe_node_type(node_type)
    raw = raw or {}
    merged = {**DEFAULT_SETTINGS, **TYPE_DEFAULT_SETTINGS.get(key, {}), **raw}

    # Backward compatibility with older JSON/widget wording.
    if "mode_color" not in raw and "luma_only" in raw:
        merged["mode_color"] = "Luma" if raw.get("luma_only") == "Yes" else "RGB"

    if key.startswith("color_fx_"):
        if key == "color_fx_channel_mixer":
            return {"output_channel": _choice(merged.get("output_channel"), ["Red", "Green", "Blue"], "Red"), "red_source": _float(merged.get("red_source"), 100.0, -200.0, 200.0), "green_source": _float(merged.get("green_source"), 0.0, -200.0, 200.0), "blue_source": _float(merged.get("blue_source"), 0.0, -200.0, 200.0), "constant": _float(merged.get("constant"), 0.0, -200.0, 200.0), "monochrome": _bool(merged.get("monochrome"), False), "preserve_luminosity": _bool(merged.get("preserve_luminosity"), False), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_color_balance":
            return {"adjust_type": _choice(merged.get("adjust_type"), ["shadows", "midtones", "highlights"], "midtones"), "cyan_red": _float(merged.get("cyan_red"), 0.0, -100.0, 100.0), "magenta_green": _float(merged.get("magenta_green"), 0.0, -100.0, 100.0), "yellow_blue": _float(merged.get("yellow_blue"), 0.0, -100.0, 100.0), "preserve_luminosity": _bool(merged.get("preserve_luminosity"), True), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_css_filters":
            return {"blur": _float(merged.get("blur"), 0.0, 0.0, 20.0), "brightness": _float(merged.get("brightness"), 100.0, 0.0, 300.0), "contrast": _float(merged.get("contrast"), 100.0, 0.0, 300.0), "saturate": _float(merged.get("saturate"), 100.0, 0.0, 300.0), "grayscale": _float(merged.get("grayscale"), 0.0, 0.0, 100.0), "sepia": _float(merged.get("sepia"), 0.0, 0.0, 100.0), "hue_rotate": _float(merged.get("hue_rotate"), 0.0, -180.0, 180.0), "invert": _float(merged.get("invert"), 0.0, 0.0, 100.0), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_dctl_tone_mapper":
            return {"mode": _choice(merged.get("mode"), ["Filmic Soft", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish"], "Filmic Soft"), "exposure": _float(merged.get("exposure"), 0.0, -5.0, 5.0), "contrast": _float(merged.get("contrast"), 1.0, 0.0, 3.0), "pivot": _float(merged.get("pivot"), 0.18, 0.01, 1.0), "highlight_rolloff": _float(merged.get("highlight_rolloff"), 0.65, 0.0, 2.0), "shadow_lift": _float(merged.get("shadow_lift"), 0.0, -1.0, 1.0), "black_floor": _float(merged.get("black_floor"), 0.0, 0.0, 0.25), "saturation": _float(merged.get("saturation"), 1.0, 0.0, 3.0), "preserve_luminosity": _bool(merged.get("preserve_luminosity"), False), "strength": _float(merged.get("strength"), 1.0, 0.0, 2.0), "clamp_output": _bool(merged.get("clamp_output"), True), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_hsl":
            return {"target": _choice(merged.get("target"), ["Master", "Reds", "Yellows", "Greens", "Cyans", "Blues", "Magentas"], "Master"), "hue": _float(merged.get("hue"), 0.0, -180.0, 180.0), "saturation": _float(merged.get("saturation"), 0.0, -100.0, 100.0), "lightness": _float(merged.get("lightness"), 0.0, -100.0, 100.0), "colorize": _bool(merged.get("colorize"), False), "colorize_hue": _float(merged.get("colorize_hue"), 0.0, 0.0, 360.0), "colorize_saturation": _float(merged.get("colorize_saturation"), 25.0, 0.0, 100.0), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_matrix_3x3":
            return {"m00": _float(merged.get("m00"), 1.0, -3.0, 3.0), "m01": _float(merged.get("m01"), 0.0, -3.0, 3.0), "m02": _float(merged.get("m02"), 0.0, -3.0, 3.0), "m10": _float(merged.get("m10"), 0.0, -3.0, 3.0), "m11": _float(merged.get("m11"), 1.0, -3.0, 3.0), "m12": _float(merged.get("m12"), 0.0, -3.0, 3.0), "m20": _float(merged.get("m20"), 0.0, -3.0, 3.0), "m21": _float(merged.get("m21"), 0.0, -3.0, 3.0), "m22": _float(merged.get("m22"), 1.0, -3.0, 3.0), "offset_r": _float(merged.get("offset_r"), 0.0, -1.0, 1.0), "offset_g": _float(merged.get("offset_g"), 0.0, -1.0, 1.0), "offset_b": _float(merged.get("offset_b"), 0.0, -1.0, 1.0), "strength": _float(merged.get("strength"), 1.0, 0.0, 2.0), "preserve_luminosity": _bool(merged.get("preserve_luminosity"), False), "clamp_output": _bool(merged.get("clamp_output"), True), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_photo_filter":
            return {"color_hex": _color_hex(merged.get("color_hex"), "#EC8A3C"), "density": _float(merged.get("density"), 25.0, 0.0, 100.0), "preserve_luminosity": _bool(merged.get("preserve_luminosity"), True), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_vibrance":
            return {"vibrance": _float(merged.get("vibrance"), 0.0, -100.0, 100.0), "saturation": _float(merged.get("saturation"), 0.0, -100.0, 100.0), "protect_skin_tones": _bool(merged.get("protect_skin_tones"), True), "strength": _float(merged.get("strength"), 1.0, 0.0, 2.0), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_curves":
            return {"all_curves_json": _curves_json(merged.get("all_curves_json", CURVES_DEFAULT_JSON)), "curve_mode": _choice(merged.get("curve_mode"), ["Linear", "Smooth"], "Smooth"), "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0), "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0), "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No")}
        if key == "color_fx_film_grain":
            saturation_mix = _float(merged.get("saturation_mix", merged.get("grain_chroma")), 0.22, 0.0, 1.0)
            return {
                "grain_type": _choice(merged.get("grain_type"), GRAIN_TYPES, "poisson"),
                "grain_motion": _choice(merged.get("grain_motion"), ["Per frame", "Static"], "Per frame"),
                "grain_noise": _choice(merged.get("grain_noise"), ["Legacy", "Fast"], "Legacy"),
                "grain_amount": _float(merged.get("grain_amount"), 0.18, 0.0, 1.0),
                "grain_size": _float(merged.get("grain_size"), 1.5, 0.5, 16.0),
                "grain_softness": _float(merged.get("grain_softness"), 0.20, 0.0, 3.0),
                "grain_monochrome": _bool(merged.get("grain_monochrome"), False),
                "grain_chroma": saturation_mix,
                "saturation_mix": saturation_mix,
                "adaptive_grain": _float(merged.get("adaptive_grain"), 0.30, 0.0, 2.0),
                "grain_shadow_boost": _float(merged.get("grain_shadow_boost"), 0.65, 0.0, 2.0),
                "grain_highlight_protect": _float(merged.get("grain_highlight_protect"), 0.45, 0.0, 1.0),
                "halation_strength": _float(merged.get("halation_strength"), 0.0, 0.0, 1.0),
                "vignette_strength": _float(merged.get("vignette_strength"), 0.0, 0.0, 1.0),
                "chromatic_aberration": _float(merged.get("chromatic_aberration"), 0.0, 0.0, 5.0),
                "lens_distortion": _float(merged.get("lens_distortion"), 0.0, -0.5, 0.5),
                "grain_seed": _float(merged.get("grain_seed"), 0.0, 0.0, 999999.0),
                "mask_blur": _float(merged.get("mask_blur"), 0.0, 0.0, 100.0),
                "mask_opacity": _float(merged.get("mask_opacity"), 1.0, 0.0, 1.0),
                "invert_mask": _choice(merged.get("invert_mask"), YES_NO, "No"),
            }

    return {
        "pipeline": _choice(merged.get("pipeline"), PIPELINES, DEFAULT_SETTINGS["pipeline"]),
        "mode_color": _choice(merged.get("mode_color"), MODE_COLORS, DEFAULT_SETTINGS["mode_color"]),
        "texture_strength": _float(merged.get("texture_strength"), DEFAULT_SETTINGS["texture_strength"], -1.0, 1.0),
        "texture_radius": _float(merged.get("texture_radius"), DEFAULT_SETTINGS["texture_radius"], 0.3, 10.0),
        "clarity_strength": _float(merged.get("clarity_strength"), DEFAULT_SETTINGS["clarity_strength"], -1.0, 1.0),
        "clarity_radius": _float(merged.get("clarity_radius"), DEFAULT_SETTINGS["clarity_radius"], 1.0, 200.0),
        "midtone_softness": _float(merged.get("midtone_softness"), DEFAULT_SETTINGS["midtone_softness"], 0.05, 0.5),
        "sharpen_amount": _float(merged.get("sharpen_amount"), DEFAULT_SETTINGS["sharpen_amount"], 0.0, 5.0),
        "sharpen_radius": _float(merged.get("sharpen_radius"), DEFAULT_SETTINGS["sharpen_radius"], 0.0, 50.0),
        "threshold": _float(merged.get("threshold"), DEFAULT_SETTINGS["threshold"], 0.0, 0.2),
        "smart_amount": _float(merged.get("smart_amount"), DEFAULT_SETTINGS["smart_amount"], 0.0, 5.0),
        "smart_radius": _float(merged.get("smart_radius"), DEFAULT_SETTINGS["smart_radius"], 0.0, 50.0),
        "reduce_noise": _float(merged.get("reduce_noise"), DEFAULT_SETTINGS["reduce_noise"], 0.0, 1.0),
        "fade_shadows": _float(merged.get("fade_shadows"), DEFAULT_SETTINGS["fade_shadows"], 0.0, 1.0),
        "fade_highlights": _float(merged.get("fade_highlights"), DEFAULT_SETTINGS["fade_highlights"], 0.0, 1.0),
        "highpass_amount": _float(merged.get("highpass_amount"), DEFAULT_SETTINGS["highpass_amount"], 0.0, 3.0),
        "highpass_radius": _float(merged.get("highpass_radius"), DEFAULT_SETTINGS["highpass_radius"], 0.0, 100.0),
        "highpass_blend": _choice(merged.get("highpass_blend"), HIGH_PASS_BLEND, DEFAULT_SETTINGS["highpass_blend"]),
        "highpass_opacity": _float(merged.get("highpass_opacity"), DEFAULT_SETTINGS["highpass_opacity"], 0.0, 1.0),
        "mask_blur": _float(merged.get("mask_blur"), DEFAULT_SETTINGS["mask_blur"], 0.0, 100.0),
        "mask_opacity": _float(merged.get("mask_opacity"), DEFAULT_SETTINGS["mask_opacity"], 0.0, 1.0),
        "invert_mask": _choice(merged.get("invert_mask"), YES_NO, DEFAULT_SETTINGS["invert_mask"]),
    }


# The names the APP shows for the node types; a test holds them equal to APP_LAYOUTS in
# web/fxmax_ui_core.js.
NODE_TITLES = {
    "sharpnessmax": "Sharpness",
    "clarity": "Clarity",
    "texture": "Texture",
    "smart_sharpen": "Smart Sharpen",
    "unsharp_mask": "Unsharp Mask",
    "high_pass": "High Pass",
    "color_fx_channel_mixer": "Channel Mixer",
    "color_fx_color_balance": "Color Balance",
    "color_fx_css_filters": "CSS Filters",
    "color_fx_dctl_tone_mapper": "DCTL Tone Mapper",
    "color_fx_hsl": "HSL",
    "color_fx_matrix_3x3": "Matrix 3x3",
    "color_fx_photo_filter": "Photo Filter",
    "color_fx_vibrance": "Vibrance",
    "color_fx_curves": "Curves",
    "color_fx_film_grain": "Film Grain",
}


def _look_up(name: str, node_type: str) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """A preset's settings, or why it cannot be read. Both from one look at the files: a route may delete
    or replace the preset meanwhile. No path in the reason: a workflow's error gets shared."""
    title = NODE_TITLES[node_type]
    entry = _find_preset(name, node_type)
    if entry is None:
        return None, f"preset '{name}' was not found for {title}"
    try:
        data = DEFAULT_PRESETS[node_type][entry.name] if entry.path is None else preset_store.read(entry.path)
    except preset_store.Unreadable:
        return None, f"preset '{name}' for {title} cannot be read (its {entry.source} file is not a JSON object)"
    return normalize_settings(data, node_type), None


def _refusal(problem: str) -> str:
    return f"FilmHouse: {problem}, and the workflow has no embedded settings for it."


def _substitute_preset(name: str, node_type: str) -> Optional[str]:
    """The preset load_preset reads in place of a `name` it cannot; None when it can."""
    key = _safe_node_type(node_type)
    return None if _look_up(name, key)[1] is None else _preset_names(key)[0]


def missing_preset_error(preset: str, raw_settings: Any, node_type: str) -> Optional[str]:
    """Why a render cannot start: the preset is missing or unreadable and no embedded settings replace it.

    None when the render can go on. The text is what VALIDATE_INPUTS returns and what execution raises.
    """
    key = _safe_node_type(node_type)
    if _raw_settings_matches_preset(raw_settings, preset, key) and _parse_raw_settings(raw_settings, key) is not None:
        return None
    problem = _look_up(preset, key)[1]
    return None if problem is None else _refusal(problem)


def load_preset(name: str, node_type: str = "sharpnessmax") -> Dict[str, Any]:
    """The settings of a preset. A missing or unreadable one reads as the first preset: for the APP's
    routes only, which say so; a render goes through resolve_node_settings, which refuses."""
    key = _safe_node_type(node_type)
    settings = _look_up(name, key)[0]
    if settings is None:
        settings = _look_up(_preset_names(key)[0], key)[0]
    if settings is None:
        settings = normalize_settings(next(iter(DEFAULT_PRESETS[key].values())), key)
    return settings


def _preset_payload(node_type: str, name: str) -> Dict[str, Any]:
    """What the APP reads for a preset; `fallback` and `substituted` say that another one was read."""
    payload = {"node_type": node_type, "name": name, "settings": load_preset(name, node_type)}
    substitute = _substitute_preset(name, node_type)
    if substitute is not None:
        payload.update(fallback=True, substituted=substitute)
    return payload


def save_preset(name: str, settings: Dict[str, Any], node_type: str = "sharpnessmax") -> str:
    key = _safe_node_type(node_type)
    _preset_index(key)  # copy older user presets first, so a new one is never mistaken for them
    return preset_store.save(_user_home(), NODE_TYPE_SPECS[key]["folder"], name, normalize_settings(settings, key))


def _raw_settings_payload(raw_settings: Any) -> Optional[Dict[str, Any]]:
    if raw_settings is None:
        return None
    if isinstance(raw_settings, dict):
        payload = raw_settings
    else:
        text = str(raw_settings or "").strip()
        if not text:
            return None
        try:
            payload = json.loads(text)
        except Exception:
            return None
    return payload if isinstance(payload, dict) else None


def _raw_settings_matches_preset(raw_settings: Any, preset: str, node_type: str = "sharpnessmax") -> bool:
    """Return True only when embedded settings belong to the current preset.

    This prevents a stale raw_settings payload from a previous APP edit from
    overriding a preset selected directly from the ComfyUI node dropdown.
    Plain legacy raw settings without metadata are accepted for backward
    compatibility.
    """
    payload = _raw_settings_payload(raw_settings)
    if not payload:
        return False
    payload_node_type = payload.get("node_type")
    if payload_node_type and str(payload_node_type) != _safe_node_type(node_type):
        return False
    payload_preset = payload.get("preset")
    if payload_preset and _safe_preset_name(str(payload_preset)) != _safe_preset_name(str(preset or "")):
        return False
    return True


def _parse_raw_settings(raw_settings: Any, node_type: str = "sharpnessmax") -> Optional[Dict[str, Any]]:
    """Parse embedded workflow settings from the hidden raw_settings widget.

    Accepts either a plain settings dict or a wrapper such as:
    {"version": 6, "node_type": "...", "preset": "...", "settings": {...}}
    """
    payload = _raw_settings_payload(raw_settings)
    if not isinstance(payload, dict):
        return None
    if isinstance(payload.get("settings"), dict):
        payload = payload["settings"]
    if not isinstance(payload, dict) or not payload:
        return None
    return normalize_settings(payload, node_type)


def resolve_node_settings(preset: str, raw_settings: Any = "", node_type: str = "sharpnessmax") -> Dict[str, Any]:
    if _raw_settings_matches_preset(raw_settings, preset, node_type):
        embedded = _parse_raw_settings(raw_settings, node_type)
        if embedded is not None:
            return embedded
    # A render never takes another preset's settings for a missing one, so it does not use load_preset.
    settings, problem = _look_up(preset, _safe_node_type(node_type))
    if problem is not None:
        raise ValueError(_refusal(problem))
    return settings


def embedded_settings_fingerprint(raw_settings: Any, preset: str = "", node_type: str = "sharpnessmax") -> str:
    if not _raw_settings_matches_preset(raw_settings, preset, node_type):
        return ""
    embedded = _parse_raw_settings(raw_settings, node_type)
    if embedded is None:
        return ""
    stable = json.dumps(embedded, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(stable.encode("utf-8")).hexdigest()


def preset_file_fingerprint(name: str, node_type: str = "sharpnessmax") -> str:
    key = _safe_node_type(node_type)
    entry = _find_preset(name, key)
    if entry is None:
        return f"{key}:{_safe_preset_name(name)}:missing"
    if entry.path is None:
        return f"{key}:default:{entry.name}:{_preset_digest(DEFAULT_PRESETS[key][entry.name], key)}"
    try:
        data, stat = entry.path.read_bytes(), entry.path.stat()
    except OSError as exc:
        return f"{key}:{entry.name}:missing:{type(exc).__name__}"
    # The layer is part of it: a user preset that appears or goes changes what the name means.
    return f"{key}:{entry.source}:{entry.path.name}:{stat.st_mtime_ns}:{stat.st_size}:{hashlib.sha256(data).hexdigest()}"


def delete_preset(name: str, node_type: str = "sharpnessmax") -> None:
    preset_store.delete(_find_preset(name, _safe_node_type(node_type)))


def _tensor_to_png_bytes(tensor: torch.Tensor, kind: str) -> bytes:
    """A stored 8-bit plane ([1,1,H,W] mask or [1,H,W,3] image) as PNG, its bytes unchanged."""
    if Image is None:
        raise RuntimeError("Pillow is required to encode preview PNGs")
    if kind == "mask":
        image = Image.fromarray(tensor[0, 0].numpy(), mode="L")
    else:
        image = Image.fromarray(tensor[0].numpy(), mode="RGB")
    buff = io.BytesIO()
    image.save(buff, format="PNG")
    return buff.getvalue()


def _tensor_nbytes(tensor: torch.Tensor) -> int:
    return int(tensor.element_size() * tensor.nelement())


def _cache_nbytes() -> int:
    total = 0
    for entry in _PREVIEW_CACHE.values():
        for tensor in entry.values():
            if isinstance(tensor, torch.Tensor):
                total += _tensor_nbytes(tensor)
    return total


def _downscale_bhwc_for_preview(tensor: torch.Tensor, max_long_edge: int = PREVIEW_CACHE_MAX_LONG_EDGE) -> torch.Tensor:
    if tensor.ndim != 4:
        return tensor.detach().cpu().float().clamp(0, 1)
    bhwc = tensor if tensor.shape[-1] in (1, 3, 4) else to_bhwc(tensor)
    b, h, w, c = bhwc.shape
    long_edge = max(int(h), int(w))
    out = bhwc.detach().float().clamp(0, 1)
    if long_edge > max_long_edge:
        scale = float(max_long_edge) / float(long_edge)
        nh = max(1, int(round(h * scale)))
        nw = max(1, int(round(w * scale)))
        nchw = out.permute(0, 3, 1, 2).contiguous()
        try:
            nchw = F.interpolate(nchw, size=(nh, nw), mode="bilinear", align_corners=False, antialias=True)
        except TypeError:
            nchw = F.interpolate(nchw, size=(nh, nw), mode="bilinear", align_corners=False)
        out = nchw.permute(0, 2, 3, 1).contiguous()
    return out.cpu()


def _downscale_mask_for_preview(mask: torch.Tensor, max_long_edge: int = PREVIEW_CACHE_MAX_LONG_EDGE) -> torch.Tensor:
    if mask is None:
        return mask
    if mask.ndim == 2:
        mask = mask.unsqueeze(0).unsqueeze(0)
    elif mask.ndim == 3:
        mask = mask.unsqueeze(1)
    elif mask.ndim == 4 and mask.shape[-1] == 1:
        mask = mask.permute(0, 3, 1, 2).contiguous()
    elif mask.ndim == 4 and mask.shape[1] != 1:
        mask = mask[:, :1]
    mask = mask.detach().float().clamp(0, 1)
    _, _, h, w = mask.shape
    long_edge = max(int(h), int(w))
    if long_edge > max_long_edge:
        scale = float(max_long_edge) / float(long_edge)
        nh = max(1, int(round(h * scale)))
        nw = max(1, int(round(w * scale)))
        try:
            mask = F.interpolate(mask, size=(nh, nw), mode="bilinear", align_corners=False, antialias=True)
        except TypeError:
            mask = F.interpolate(mask, size=(nh, nw), mode="bilinear", align_corners=False)
    return mask.cpu()


def _trim_preview_cache() -> None:
    while _PREVIEW_CACHE and (
        len(_PREVIEW_CACHE) > PREVIEW_CACHE_MAX_ITEMS or _cache_nbytes() > PREVIEW_CACHE_MAX_BYTES
    ):
        token = next(iter(_PREVIEW_CACHE))
        node_id = _PREVIEW_CACHE.pop(token)["node_id"]
        if _NODE_INDEX.get(node_id) == token:
            del _NODE_INDEX[node_id]


def _first_frame(tensor: torch.Tensor) -> torch.Tensor:
    # Only a 4-D tensor has a batch axis here; slicing anything else would drop rows.
    return tensor[:1] if tensor.ndim == 4 else tensor


def _to_uint8(tensor: torch.Tensor) -> torch.Tensor:
    return (tensor * 255.0 + 0.5).clamp(0, 255).to(torch.uint8)


def _store_preview(unique_id: Optional[str], original_bhwc: torch.Tensor, processed_bhwc: torch.Tensor,
                   mask_b1hw: Optional[torch.Tensor], node_type: str = "sharpnessmax") -> Optional[str]:
    """Store frame 0 of a run and return the token that reads it back."""
    if unique_id is None:
        return None
    # The APP shows frame 0 only. Slice before downscaling: a video batch over the byte cap would
    # evict its own entry. The slice is a view, so what is stored must be a copy (_to_uint8 makes
    # one), or the whole batch stays alive without being counted by the cap.
    payload: Dict[str, Any] = {
        "node_id": str(unique_id),
        "node_type": node_type,
        # The size before downscaling: the APP scales the settings measured in pixels by it.
        "width": int(original_bhwc.shape[2]),
        "height": int(original_bhwc.shape[1]),
        "original": _to_uint8(_downscale_bhwc_for_preview(_first_frame(original_bhwc))),
        "processed": _to_uint8(_downscale_bhwc_for_preview(_first_frame(processed_bhwc))),
    }
    if mask_b1hw is not None:
        payload["mask"] = _to_uint8(_downscale_mask_for_preview(_first_frame(mask_b1hw)))
    # Guard: the key is a fresh token per execution, never the node id, or two workflows with the same
    # node id show each other's images.
    token = secrets.token_urlsafe(16)
    with _CACHE_LOCK:
        _PREVIEW_CACHE[token] = payload
        _NODE_INDEX[payload["node_id"]] = token
        _trim_preview_cache()
    return token


def _preview_entry(token: str) -> Optional[Dict[str, Any]]:
    if not _PREVIEW_TOKEN.fullmatch(token):
        return None
    with _CACHE_LOCK:
        return _PREVIEW_CACHE.get(token)


def _latest_entry(node_id: str) -> Optional[Dict[str, Any]]:
    with _CACHE_LOCK:
        return _PREVIEW_CACHE.get(_NODE_INDEX.get(node_id, ""))


def _preview_kinds(entry: Optional[Dict[str, Any]]) -> list[str]:
    return sorted(kind for kind in PREVIEW_KINDS if entry and kind in entry)


def _preview_size(entry: Optional[Dict[str, Any]]) -> Dict[str, int]:
    return {} if entry is None else {"width": entry["width"], "height": entry["height"]}


def _preview_response(entry: Optional[Dict[str, Any]], kind: str, missing: str):
    if kind not in PREVIEW_KINDS:
        kind = "original"
    tensor = None if entry is None else entry.get(kind)
    if tensor is None:
        return web.Response(status=404, text=missing)
    try:
        return web.Response(body=_tensor_to_png_bytes(tensor, kind), content_type="image/png")
    except Exception as exc:
        return web.Response(status=500, text=str(exc))


def _preset_list(node_type: str) -> Dict[str, Any]:
    """The names, and for each where it comes from."""
    entries = _preset_index(node_type).values()
    return {
        "presets": [entry.name for entry in entries],
        "sources": {
            entry.name: {
                "source": "bundled" if entry.source == "default" else entry.source,
                "overrides_bundled": entry.overrides_bundled,
            }
            for entry in entries
        },
    }


def _written_type(request) -> str:
    """The node type a write names. Unlike a read, a name that is not one acts on nothing."""
    key = request.match_info.get("node_type", "").strip().lower()
    if key not in NODE_TYPE_SPECS:
        raise preset_store.PresetError("Unknown node type.", 404)
    return key


async def _posted_object(request, too_large: str) -> Dict[str, Any]:
    """The JSON object in a body of at most 64 KiB."""
    body = bytearray()
    async for chunk in request.content.iter_chunked(8192):
        body += chunk
        if len(body) > MAX_PRESET_BODY:
            raise preset_store.PresetError(too_large, 413)
    try:
        return preset_store.parse(bytes(body))
    except preset_store.Unreadable:
        raise preset_store.PresetError("The body is not a JSON object.") from None


async def _posted_settings(request) -> Dict[str, Any]:
    """The settings a save sends. Anything else is refused, so that it cannot replace a preset with
    default settings."""
    payload = await _posted_object(request, "The preset is larger than 64 KiB.")
    settings = payload.get("settings", payload)
    if not isinstance(settings, dict):
        raise preset_store.PresetError("'settings' is not a JSON object.")
    return settings


def _render_preview_png(entry: Dict[str, Any], settings: Dict[str, Any], node_type: str) -> bytes:
    """The stored frame rendered with these settings, on the CPU, as frame 0 of a run."""
    settings = normalize_settings(settings, node_type)
    scale = entry["original"].shape[2] / entry["width"]
    with torch.inference_mode():
        base = ensure_tensor_bchw(entry["original"].float() / 255.0)
        mask = entry.get("mask")
        if mask is not None:
            mask = _prepare_mask(mask.float() / 255.0, settings, scale)
        out = _render_effect(base, mask, settings, node_type, 0, scale)
    return _tensor_to_png_bytes(_to_uint8(out), "processed")


async def _render_preview(entry: Dict[str, Any], settings: Dict[str, Any], node_type: str) -> bytes:
    if not _RENDER_SLOTS.acquire(blocking=False):
        raise preset_store.PresetError("The server is rendering other previews.", 429)
    job = _RENDER_POOL.submit(_render_preview_png, entry, settings, node_type)
    job.add_done_callback(lambda _: _RENDER_SLOTS.release())
    try:
        return await asyncio.wrap_future(job)
    except Exception:
        log.exception("Preview render of %s failed", node_type)
        raise preset_store.PresetError("The preview could not be rendered.", 500) from None


def _refusing(handler):
    """Answer a refused request with its status and reason."""

    async def answer(request):
        try:
            return await handler(request)
        except preset_store.PresetError as error:
            return web.json_response({"ok": False, "error": str(error)}, status=error.status)

    return answer


def register_preview_routes() -> None:
    global _ROUTES_REGISTERED
    if _ROUTES_REGISTERED or PromptServer is None or web is None:
        return

    @PromptServer.instance.routes.get("/orion4d_fxmax/preview/{token}")
    async def get_orion4d_fxmax_preview(request):
        entry = _preview_entry(request.match_info.get("token", ""))
        return _preview_response(entry, request.query.get("kind", "original"), "No preview is stored for this token.")

    @PromptServer.instance.routes.get("/orion4d_fxmax/preview/{token}/status")
    async def get_orion4d_fxmax_preview_status(request):
        entry = _preview_entry(request.match_info.get("token", ""))
        if entry is None:
            return web.Response(status=404, text="No preview is stored for this token.")
        return web.json_response({"available": _preview_kinds(entry), **_preview_size(entry)})

    @PromptServer.instance.routes.post("/orion4d_fxmax/render/{token}")
    @_refusing
    async def render_orion4d_fxmax_preview(request):
        entry = _preview_entry(request.match_info.get("token", ""))
        if entry is None:
            raise preset_store.PresetError("No preview is stored for this token.", 404)
        payload = await _posted_object(request, "The request is larger than 64 KiB.")
        node_type, settings = payload.get("node_type"), payload.get("settings")
        if not isinstance(node_type, str) or node_type not in NODE_TYPE_SPECS:
            raise preset_store.PresetError("Unknown node type.", 404)
        if node_type != entry["node_type"]:
            raise preset_store.PresetError("This token belongs to another node type.", 409)
        if not isinstance(settings, dict):
            raise preset_store.PresetError("'settings' is not a JSON object.")
        png = await _render_preview(entry, settings, node_type)
        return web.Response(body=png, content_type="image/png")

    # Deprecated, kept for one release: these two serve the latest run of a node id, which may belong
    # to another workflow. The APP asks by token.
    @PromptServer.instance.routes.get("/orion4d_fxmax/image/{node_id}")
    async def get_orion4d_fxmax_image(request):
        entry = _latest_entry(request.match_info.get("node_id", ""))
        kind = request.query.get("kind", "original")
        return _preview_response(entry, kind, "No cached preview is available for this node yet.")

    @PromptServer.instance.routes.get("/orion4d_fxmax/status/{node_id}")
    async def get_orion4d_fxmax_status(request):
        node_id = request.match_info.get("node_id", "")
        entry = _latest_entry(node_id)
        return web.json_response({"node_id": node_id, "available": _preview_kinds(entry), **_preview_size(entry)})

    @PromptServer.instance.routes.get("/orion4d_fxmax/presets/{node_type}")
    async def list_orion4d_presets_for_type(request):
        key = _safe_node_type(request.match_info.get("node_type", "sharpnessmax"))
        return web.json_response({
            "node_type": key,
            **_preset_list(key),
            "defaults": normalize_settings(TYPE_DEFAULT_SETTINGS.get(key, {}), key),
            "folder": NODE_TYPE_SPECS[key]["folder"],
        })

    @PromptServer.instance.routes.get("/orion4d_fxmax/presets")
    async def list_orion4d_presets(request):
        return web.json_response({"node_type": "sharpnessmax", **_preset_list("sharpnessmax"), "defaults": normalize_settings({}, "sharpnessmax")})

    @PromptServer.instance.routes.get("/orion4d_fxmax/preset/{node_type}/{preset_name}")
    async def get_orion4d_preset_for_type(request):
        key = _safe_node_type(request.match_info.get("node_type", "sharpnessmax"))
        name = _safe_preset_name(request.match_info.get("preset_name", ""))
        return web.json_response(_preset_payload(key, name))

    @PromptServer.instance.routes.get("/orion4d_fxmax/preset/{preset_name}")
    async def get_orion4d_preset(request):
        name = _safe_preset_name(request.match_info.get("preset_name", ""))
        return web.json_response(_preset_payload("sharpnessmax", name))

    async def save_for(request, key):
        name = _safe_preset_name(request.match_info.get("preset_name", ""))
        safe = save_preset(name, await _posted_settings(request), key)
        return web.json_response({"ok": True, "node_type": key, "name": safe, "presets": _preset_names(key), "settings": load_preset(safe, key)})

    async def delete_for(request, key):
        delete_preset(_safe_preset_name(request.match_info.get("preset_name", "")), key)
        return web.json_response({"ok": True, "node_type": key, "presets": _preset_names(key)})

    @PromptServer.instance.routes.post("/orion4d_fxmax/preset/{node_type}/{preset_name}")
    @_refusing
    async def save_orion4d_preset_for_type(request):
        return await save_for(request, _written_type(request))

    @PromptServer.instance.routes.post("/orion4d_fxmax/preset/{preset_name}")
    @_refusing
    async def save_orion4d_preset(request):
        return await save_for(request, "sharpnessmax")

    @PromptServer.instance.routes.delete("/orion4d_fxmax/preset/{node_type}/{preset_name}")
    @_refusing
    async def delete_orion4d_preset_for_type(request):
        return await delete_for(request, _written_type(request))

    @PromptServer.instance.routes.delete("/orion4d_fxmax/preset/{preset_name}")
    @_refusing
    async def delete_orion4d_preset(request):
        return await delete_for(request, "sharpnessmax")

    _ROUTES_REGISTERED = True


def _apply_luma_detail(base_bchw: torch.Tensor, detail_b1hw: torch.Tensor, amount: float) -> torch.Tensor:
    L = rgb_to_luma(base_bchw)
    L_out = (L + float(amount) * detail_b1hw).clamp(0.0, 1.0)
    return luma_to_rgb(L_out, base_bchw)


def _texture(base_bchw: torch.Tensor, radius: float, strength: float, luma_only: bool) -> torch.Tensor:
    if abs(float(strength)) < 1e-6:
        return base_bchw
    low = gaussian_blur(base_bchw, radius=radius)
    if luma_only:
        return _apply_luma_detail(base_bchw, rgb_to_luma(base_bchw) - rgb_to_luma(low), strength)
    return clamp01(base_bchw + float(strength) * (base_bchw - low))


def _clarity(base_bchw: torch.Tensor, radius: float, strength: float, midtone_softness: float, luma_only: bool) -> torch.Tensor:
    if abs(float(strength)) < 1e-6:
        return base_bchw
    low = gaussian_blur(base_bchw, radius=radius)
    mask = midtone_mask(base_bchw, softness=midtone_softness)
    if luma_only:
        return _apply_luma_detail(base_bchw, (rgb_to_luma(base_bchw) - rgb_to_luma(low)) * mask, strength)
    return clamp01(base_bchw + float(strength) * ((base_bchw - low) * mask))


def _unsharp(base_bchw: torch.Tensor, radius: float, amount: float, threshold: float, luma_only: bool) -> torch.Tensor:
    if float(amount) <= 0:
        return base_bchw
    low = gaussian_blur(base_bchw, radius=radius)
    if luma_only:
        dL = rgb_to_luma(base_bchw) - rgb_to_luma(low)
        if threshold > 0:
            dL = dL * (dL.abs() > threshold).float()
        return _apply_luma_detail(base_bchw, dL, amount)
    detail = base_bchw - low
    if threshold > 0:
        detail = detail * (detail.abs() > threshold).float()
    return clamp01(base_bchw + float(amount) * detail)


def _smart(base_bchw: torch.Tensor, radius: float, amount: float, reduce_noise: float, fade_shadows: float,
           fade_highlights: float) -> torch.Tensor:
    if float(amount) <= 0:
        return base_bchw
    L = rgb_to_luma(base_bchw)
    smooth_L = guided_smooth(base_bchw, radius=max(1.0, float(radius) * 2.0), eps=1e-3)
    dL = L - smooth_L
    if reduce_noise > 0:
        shrink = (dL.abs() / (dL.abs() + 0.03)).pow(max(0.01, 1.0 - float(reduce_noise)))
        dL = dL * shrink
    shadows = (1.0 - L).clamp(0, 1)
    highlights = L.clamp(0, 1)
    dL = dL * (1.0 - float(fade_shadows) * shadows) * (1.0 - float(fade_highlights) * highlights)
    return _apply_luma_detail(base_bchw, dL, amount)


def _high_pass(base_bchw: torch.Tensor, radius: float, amount: float, blend_mode: str, opacity: float, luma_only: bool) -> torch.Tensor:
    if float(amount) <= 0 or float(opacity) <= 0:
        return base_bchw
    low = gaussian_blur(base_bchw, radius=radius)
    if luma_only:
        detail = rgb_to_luma(base_bchw) - rgb_to_luma(low)
        hp_layer = (0.5 + float(amount) * detail).clamp(0.0, 1.0).repeat(1, 3, 1, 1)
    else:
        hp_layer = (0.5 + float(amount) * (base_bchw - low)).clamp(0.0, 1.0)
    blended = blend_overlay(base_bchw, hp_layer) if blend_mode == "Overlay" else blend_soft_light(base_bchw, hp_layer)
    return apply_opacity(base_bchw, blended, opacity)


def _scaled_pixels(settings: Dict[str, Any], pixel_scale: float) -> Dict[str, Any]:
    """Normalized settings for a frame `pixel_scale` times the size. A scaled value may be below its
    range: normalizing it again would render a wider effect than the preview's."""
    if pixel_scale == 1.0:
        return settings
    return {name: value * pixel_scale if name in PIXEL_SETTINGS else value for name, value in settings.items()}


def apply_settings_for_type(base_bchw: torch.Tensor, settings: Dict[str, Any], node_type: str = "sharpnessmax",
                            frame_offset: int = 0, pixel_scale: float = 1.0) -> torch.Tensor:
    key = _safe_node_type(node_type)
    if key.startswith("color_fx_"):
        return apply_color_settings(base_bchw, settings, key, frame_offset, pixel_scale)
    s = _scaled_pixels(normalize_settings(settings, key), pixel_scale)
    luma_only = s["mode_color"] == "Luma"

    if key == "texture":
        return clamp01(_texture(base_bchw, s["texture_radius"], s["texture_strength"], luma_only))

    if key == "clarity":
        return clamp01(_clarity(base_bchw, s["clarity_radius"], s["clarity_strength"], s["midtone_softness"], luma_only))

    if key == "smart_sharpen":
        return clamp01(_smart(base_bchw, s["smart_radius"], s["smart_amount"], s["reduce_noise"], s["fade_shadows"], s["fade_highlights"]))

    if key == "unsharp_mask":
        return clamp01(_unsharp(base_bchw, s["sharpen_radius"], s["sharpen_amount"], s["threshold"], luma_only))

    if key == "high_pass":
        return clamp01(_high_pass(base_bchw, s["highpass_radius"], s["highpass_amount"], s["highpass_blend"], s["highpass_opacity"], luma_only))

    pipeline = s["pipeline"]
    effect = base_bchw
    if pipeline in {"Balanced", "Texture + Clarity", "Maximum Stack"}:
        effect = _texture(effect, s["texture_radius"], s["texture_strength"], luma_only)
        effect = _clarity(effect, s["clarity_radius"], s["clarity_strength"], s["midtone_softness"], luma_only)

    if pipeline in {"Balanced", "USM Only", "Maximum Stack"}:
        effect = _unsharp(effect, s["sharpen_radius"], s["sharpen_amount"], s["threshold"], luma_only)

    if pipeline in {"Balanced", "Smart Only", "Maximum Stack"}:
        effect = _smart(effect, s["smart_radius"], s["smart_amount"], s["reduce_noise"], s["fade_shadows"], s["fade_highlights"])

    if pipeline in {"HighPass Only", "Maximum Stack"}:
        effect = _high_pass(effect, s["highpass_radius"], s["highpass_amount"], s["highpass_blend"], s["highpass_opacity"], luma_only)
    elif pipeline == "Balanced" and s["highpass_amount"] > 0:
        effect = _high_pass(effect, s["highpass_radius"], s["highpass_amount"], s["highpass_blend"], s["highpass_opacity"], luma_only)

    return clamp01(effect)



def _color_fx_type_from_node_type(node_type: str) -> str:
    key = _safe_node_type(node_type)
    return key.replace("color_fx_", "", 1)

def apply_color_settings(base_bchw: torch.Tensor, settings: Dict[str, Any], node_type: str,
                         frame_offset: int = 0, pixel_scale: float = 1.0) -> torch.Tensor:
    """One chunk of frames through a Color FX; `frame_offset` is the index of its first frame."""
    key = _safe_node_type(node_type)
    params = _scaled_pixels(normalize_settings(settings, key), pixel_scale).copy()
    params.pop("mask_blur", None)
    params.pop("mask_opacity", None)
    params.pop("invert_mask", None)
    fx_type = _color_fx_type_from_node_type(key)

    # Effects let their exceptions propagate: swallowing them made some Color FX look unchanged.
    fn = TORCH_REGISTRY.get(fx_type)
    if fn is None:
        raise ValueError(f"Unknown Color FX type: {fx_type}")
    batch = to_bhwc(base_bchw).to(torch.float32)
    # The frame's index in the whole batch, not in this chunk, or every chunk would restart the grain.
    out = fn(batch, params, frame_offset) if fx_type in FRAME_AWARE_FX else fn(batch, params)
    return ensure_tensor_bchw(out.clamp(0.0, 1.0)).to(base_bchw.device, dtype=base_bchw.dtype)

def _prepare_mask(mask_b1hw: torch.Tensor, settings: Dict[str, Any], pixel_scale: float = 1.0) -> torch.Tensor:
    """The mask as it is blended: inverted, then blurred."""
    if settings["invert_mask"] == "Yes":
        mask_b1hw = 1.0 - mask_b1hw
    if settings["mask_blur"] > 0:
        mask_b1hw = blur_mask(mask_b1hw, settings["mask_blur"] * pixel_scale)
    return mask_b1hw


def _render_effect(base_bchw: torch.Tensor, mask_b1hw: Optional[torch.Tensor], settings: Dict[str, Any],
                   node_type: str, frame_index: int, pixel_scale: float = 1.0) -> torch.Tensor:
    """One chunk of frames as BHWC: the effect, blended through the prepared mask if there is one.
    `apply` and the exact preview both render with this."""
    effect = apply_settings_for_type(base_bchw, settings, node_type, frame_index, pixel_scale)
    if mask_b1hw is None:
        return to_bhwc(clamp01(effect))
    return to_bhwc(apply_mask_to_effect(base_bchw, effect, mask_b1hw, settings["mask_opacity"]))


class _PresetAppNodeBase:
    NODE_TYPE = "sharpnessmax"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "preset": (_preset_names(cls.NODE_TYPE),),
                "raw_settings": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "tooltip": "Embedded JSON settings used for workflow portability. Managed automatically by the APP."
                }),
            },
            "optional": {
                "mask": ("MASK",),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("image", "mask")
    FUNCTION = "apply"
    CATEGORY = "Orion4D_FXMax/Sharpness"

    @classmethod
    def VALIDATE_INPUTS(cls, preset, raw_settings=""):
        # Guard: never add `input_types` or `**kwargs` here. ComfyUI reads this signature: either one
        # silently switches off its link type, range and list checks. `preset` is named to skip only the
        # list check, because a workflow may name a preset kept on another machine.
        # A linked value arrives as None: unknown here, so apply() decides.
        if preset is None or raw_settings is None:
            return True
        return missing_preset_error(preset, raw_settings, cls.NODE_TYPE) or True

    @classmethod
    def IS_CHANGED(cls, image, preset, raw_settings="", mask=None, unique_id=None, **kwargs):
        # Embedded raw_settings makes workflows portable. When present, it is
        # also the primary cache key. If it is empty, fall back to the JSON
        # preset file fingerprint so local preset edits still invalidate cache.
        embedded_fp = embedded_settings_fingerprint(raw_settings, preset, cls.NODE_TYPE)
        if embedded_fp:
            return f"embedded:{cls.NODE_TYPE}:{embedded_fp}"
        return preset_file_fingerprint(preset, cls.NODE_TYPE)

    def apply(self, image, preset, raw_settings="", mask=None, unique_id=None):
        settings = resolve_node_settings(preset, raw_settings, self.NODE_TYPE)
        # Effects get exactly 3 channels; alpha must bypass every effect, mask blend and clamp
        # untouched. Split while the image is still [B,H,W,C]: ensure_tensor_bchw leaves a 2-channel
        # image unpermuted, which would read its height as the channel axis.
        rgb_bhwc, alpha = split_channels(image, self.NODE_TYPE)
        b, h, w, _ = rgb_bhwc.shape
        # IMAGE inputs arrive on the CPU in a default ComfyUI: without the move to the compute device
        # in render() below, both engines silently run on the CPU.
        device, out_device = compute_device(), intermediate_device()

        def chunk_for(frames: int) -> int:
            return frames_per_chunk(device, h, w, frames)

        mask_b1hw = input_mask = None
        if mask is not None:
            raw_mask = ensure_mask_b1hw(mask, h, w, device=rgb_bhwc.device, dtype=torch.float32)
            masks = raw_mask.shape[0]
            # Checked before chunking: a chunk could otherwise match the mask's batch size by chance
            # and blend the wrong frames instead of failing.
            if b > 1 and masks not in (1, b):
                raise ValueError(f"{self.NODE_TYPE}: the mask has {masks} frames and the image has {b}")

            def prepare(start: int, stop: int, target: torch.device) -> torch.Tensor:
                return _prepare_mask(raw_mask[start:stop].to(target), settings)

            mask_b1hw = map_frames(prepare, masks, chunk_for(masks), device, out_device)
            input_mask = raw_mask

        def render(start: int, stop: int, target: torch.device) -> torch.Tensor:
            base = ensure_tensor_bchw(rgb_bhwc[start:stop].to(target, torch.float32))
            frame_masks = None
            if mask_b1hw is not None:
                frame_masks = (mask_b1hw[start:stop] if mask_b1hw.shape[0] == b else mask_b1hw).to(target)
            return _render_effect(base, frame_masks, settings, self.NODE_TYPE, start)

        out_bhwc = map_frames(render, b, chunk_for(b), device, out_device)
        if mask_b1hw is None:
            # The MASK output says where the effect was applied: everywhere. Zeros would switch off the
            # effect of a chained node that takes this output as its mask.
            out_mask = torch.ones((b, h, w), dtype=out_bhwc.dtype, device=out_bhwc.device)
        else:
            out_mask = mask_b1hw[:, 0, :, :]

        # The preview has no alpha display: both sides are stored as RGB.
        # Guard: the APP inverts and blurs the mask itself, so it gets the input mask. Storing the
        # prepared one made its preview invert the mask a second time.
        token = _store_preview(unique_id, rgb_bhwc, out_bhwc, input_mask, self.NODE_TYPE)
        # Interim name, like the routes; M6-02 renames them together.
        ui = {} if token is None else {"orion4d_fxmax_preview": [{"token": token}]}
        return {"ui": ui, "result": (merge_channels(out_bhwc, alpha), out_mask)}


class Orion4DFXMaxNode(_PresetAppNodeBase):
    NODE_TYPE = "sharpnessmax"


class Orion4DClarityAppNode(_PresetAppNodeBase):
    NODE_TYPE = "clarity"


class Orion4DTextureAppNode(_PresetAppNodeBase):
    NODE_TYPE = "texture"


class Orion4DSmartSharpenAppNode(_PresetAppNodeBase):
    NODE_TYPE = "smart_sharpen"


class Orion4DUnsharpMaskAppNode(_PresetAppNodeBase):
    NODE_TYPE = "unsharp_mask"


class Orion4DHighPassAppNode(_PresetAppNodeBase):
    NODE_TYPE = "high_pass"


class Orion4DChannelMixerAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_channel_mixer"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DColorBalanceAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_color_balance"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DCSSFiltersAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_css_filters"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DDCTLToneMapperAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_dctl_tone_mapper"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DHSLAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_hsl"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DMatrix3x3AppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_matrix_3x3"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DPhotoFilterAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_photo_filter"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DVibranceAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_vibrance"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DCurvesAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_curves"
    CATEGORY = "Orion4D_FXMax/Color"

class Orion4DFilmGrainAppNode(_PresetAppNodeBase):
    NODE_TYPE = "color_fx_film_grain"
    CATEGORY = "Orion4D_FXMax/filters"


NODE_CLASS_MAPPINGS = {
    "Orion4D_FXMax": Orion4DFXMaxNode,
    "Orion4D_FXMax_Clarity": Orion4DClarityAppNode,
    "Orion4D_FXMax_Texture": Orion4DTextureAppNode,
    "Orion4D_FXMax_SmartSharpen": Orion4DSmartSharpenAppNode,
    "Orion4D_FXMax_UnsharpMask": Orion4DUnsharpMaskAppNode,
    "Orion4D_FXMax_HighPass": Orion4DHighPassAppNode,
    "Orion4D_FXMax_ChannelMixer": Orion4DChannelMixerAppNode,
    "Orion4D_FXMax_ColorBalance": Orion4DColorBalanceAppNode,
    "Orion4D_FXMax_CSSFilters": Orion4DCSSFiltersAppNode,
    "Orion4D_FXMax_DCTLToneMapper": Orion4DDCTLToneMapperAppNode,
    "Orion4D_FXMax_HSL": Orion4DHSLAppNode,
    "Orion4D_FXMax_Matrix3x3": Orion4DMatrix3x3AppNode,
    "Orion4D_FXMax_PhotoFilter": Orion4DPhotoFilterAppNode,
    "Orion4D_FXMax_Vibrance": Orion4DVibranceAppNode,
    "Orion4D_FXMax_Curves": Orion4DCurvesAppNode,
    "Orion4D_FXMax_FilmGrain": Orion4DFilmGrainAppNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "Orion4D_FXMax": "Orion4D · SharpnessMax APP",
    "Orion4D_FXMax_Clarity": "Orion4D · Clarity APP",
    "Orion4D_FXMax_Texture": "Orion4D · Texture APP",
    "Orion4D_FXMax_SmartSharpen": "Orion4D · Smart Sharpen APP",
    "Orion4D_FXMax_UnsharpMask": "Orion4D · Unsharp Mask APP",
    "Orion4D_FXMax_HighPass": "Orion4D · High Pass APP",
    "Orion4D_FXMax_ChannelMixer": "Orion4D · Channel Mixer APP",
    "Orion4D_FXMax_ColorBalance": "Orion4D · Color Balance APP",
    "Orion4D_FXMax_CSSFilters": "Orion4D · CSS Filters APP",
    "Orion4D_FXMax_DCTLToneMapper": "Orion4D · DCTL Tone Mapper APP",
    "Orion4D_FXMax_HSL": "Orion4D · HSL APP",
    "Orion4D_FXMax_Matrix3x3": "Orion4D · Matrix 3x3 APP",
    "Orion4D_FXMax_PhotoFilter": "Orion4D · Photo Filter APP",
    "Orion4D_FXMax_Vibrance": "Orion4D · Vibrance APP",
    "Orion4D_FXMax_Curves": "Orion4D · Curves APP",
    "Orion4D_FXMax_FilmGrain": "Orion4D · Film Grain APP",
}
