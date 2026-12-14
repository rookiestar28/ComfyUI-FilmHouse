"""The one definition of every setting of every node type: the render path and the APP both read it.

Guard: keys and their order, defaults, fallbacks, ranges and choices are saved data. A stored workflow is
normalized through them, so a changed value can change what it renders, and a changed key set changes its
fingerprint. tests/schema_snapshot.json and the digests in tests/test_settings_schema.py make any change
visible. The browser converts values as this module does (web/fxmax_ui_core.js); change both together.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from dataclasses import asdict, dataclass, replace
from typing import Any

from .color_fx_common import GRAIN_TYPES


@dataclass(frozen=True)
class Alias:
    """An older key, read only when the field's own key is absent."""

    key: str
    equals: str
    then: str
    otherwise: str


@dataclass(frozen=True)
class Field:
    key: str
    # float, int, bool, choice, color_hex or curves_json. An int is edited as a whole number in the APP;
    # its value stays a float here and the render truncates it.
    kind: str
    default: Any
    min: float | None = None
    max: float | None = None
    step: float | None = None
    choices: tuple[str, ...] = ()
    option_labels: tuple[str, ...] = ()
    label: str = ""  # the control's visible text; a field no APP shows has none
    name: str = ""  # its full name, where the section title shortens the label
    pixel: bool = False  # measured in pixels: a render of a resized frame multiplies it by its scale
    fallback: Any = None  # what an unreadable value becomes, where that is not the default
    copy_of: str = ""  # an output that repeats another field; its own stored value is not read
    alias: Alias | None = None


def _number(key, default, low, high, step, label="", name="", *, pixel=False, kind="float"):
    return Field(key, kind, default, low, high, step, label=label, name=name, pixel=pixel)


def _switch(key, default, label="", name=""):
    return Field(key, "bool", default, label=label, name=name)


def _choice_field(key, default, choices, label, name="", *, option_labels=(), alias=None):
    return Field(
        key, "choice", default, choices=tuple(choices), option_labels=option_labels, label=label, name=name, alias=alias
    )


def _variant(fields: tuple[Field, ...], **defaults) -> tuple[Field, ...]:
    """The shared fields with a node type's own defaults; an unreadable value still takes the shared one."""
    return tuple(replace(f, default=defaults[f.key], fallback=f.default) if f.key in defaults else f for f in fields)


PIPELINES = ("Balanced", "USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack")
MODE_COLORS = ("Luma", "RGB")
HIGH_PASS_BLEND = ("Overlay", "SoftLight")
YES_NO = ("No", "Yes")
CURVES_DEFAULT_JSON = json.dumps({key: [[0.0, 0.0], [1.0, 1.0]] for key in ("rgb", "r", "g", "b")})

MASK_FIELDS = (
    _number("mask_blur", 0.0, 0.0, 100.0, 0.1, "Blur", "Mask blur", pixel=True),
    _number("mask_opacity", 1.0, 0.0, 1.0, 0.01, "Opacity", "Mask opacity"),
    _choice_field("invert_mask", "No", YES_NO, "Mask", option_labels=("Normal", "Inverted")),
)

# The six sharpness types share one key set; each APP shows the sections of its own effect.
SHARPNESS_FIELDS = (
    _choice_field("pipeline", "Balanced", PIPELINES, "Pipeline"),
    _choice_field(
        "mode_color",
        "Luma",
        MODE_COLORS,
        "Color mode",
        option_labels=("Luma / luminance", "RGB / color"),
        alias=Alias("luma_only", "Yes", "Luma", "RGB"),
    ),
    _number("texture_strength", 0.20, -1.0, 1.0, 0.01, "Strength", "Texture"),
    _number("texture_radius", 1.2, 0.3, 10.0, 0.1, "Radius", "Texture radius", pixel=True),
    _number("clarity_strength", 0.18, -1.0, 1.0, 0.01, "Strength", "Clarity"),
    _number("clarity_radius", 22.0, 1.0, 200.0, 1, "Radius", "Clarity radius", pixel=True),
    _number("midtone_softness", 0.35, 0.05, 0.5, 0.01, "Midtone softness"),
    _number("sharpen_amount", 0.75, 0.0, 5.0, 0.05, "Amount", "Sharpen"),
    _number("sharpen_radius", 1.4, 0.0, 50.0, 0.1, "Radius", "Sharpen radius", pixel=True),
    _number("threshold", 0.005, 0.0, 0.2, 0.005, "Threshold"),
    _number("smart_amount", 0.65, 0.0, 5.0, 0.05, "Amount", "Smart amount"),
    _number("smart_radius", 1.8, 0.0, 50.0, 0.1, "Radius", "Smart radius", pixel=True),
    _number("reduce_noise", 0.15, 0.0, 1.0, 0.01, "Reduce noise"),
    _number("fade_shadows", 0.15, 0.0, 1.0, 0.01, "Fade shadows"),
    _number("fade_highlights", 0.15, 0.0, 1.0, 0.01, "Fade highlights"),
    _number("highpass_amount", 0.20, 0.0, 3.0, 0.05, "Amount", "High pass"),
    _number("highpass_radius", 2.4, 0.0, 100.0, 0.1, "Radius", "High pass radius", pixel=True),
    _choice_field("highpass_blend", "SoftLight", HIGH_PASS_BLEND, "Blend", "High pass blend"),
    _number("highpass_opacity", 0.45, 0.0, 1.0, 0.01, "Opacity", "High pass opacity"),
    *MASK_FIELDS,
)

_STRENGTH = _number("strength", 1.0, 0.0, 2.0, 0.01, "Strength")


def _color(*fields: Field) -> tuple[Field, ...]:
    return (*fields, *MASK_FIELDS)


FIELDS: dict[str, tuple[Field, ...]] = {
    "sharpnessmax": SHARPNESS_FIELDS,
    "clarity": _variant(
        SHARPNESS_FIELDS, mode_color="Luma", clarity_strength=0.35, clarity_radius=24.0, midtone_softness=0.35
    ),
    "texture": _variant(SHARPNESS_FIELDS, mode_color="Luma", texture_strength=0.40, texture_radius=2.0),
    "smart_sharpen": _variant(
        SHARPNESS_FIELDS,
        smart_amount=1.20,
        smart_radius=1.8,
        reduce_noise=0.15,
        fade_shadows=0.20,
        fade_highlights=0.20,
    ),
    "unsharp_mask": _variant(
        SHARPNESS_FIELDS, mode_color="Luma", sharpen_amount=1.00, sharpen_radius=2.0, threshold=0.0
    ),
    "high_pass": _variant(
        SHARPNESS_FIELDS,
        mode_color="Luma",
        highpass_amount=1.00,
        highpass_radius=3.0,
        highpass_blend="Overlay",
        highpass_opacity=1.00,
    ),
    "color_fx_channel_mixer": _color(
        _choice_field("output_channel", "Red", ("Red", "Green", "Blue"), "Output channel"),
        _number("red_source", 100.0, -200.0, 200.0, 1, "Red source"),
        _number("green_source", 0.0, -200.0, 200.0, 1, "Green source"),
        _number("blue_source", 0.0, -200.0, 200.0, 1, "Blue source"),
        _number("constant", 0.0, -200.0, 200.0, 1, "Constant"),
        _switch("monochrome", False, "Monochrome"),
        _switch("preserve_luminosity", False, "Preserve luminosity"),
    ),
    "color_fx_color_balance": _color(
        _choice_field("adjust_type", "midtones", ("shadows", "midtones", "highlights"), "Tone range"),
        _number("cyan_red", 0.0, -100.0, 100.0, 1, "Cyan / Red"),
        _number("magenta_green", 0.0, -100.0, 100.0, 1, "Magenta / Green"),
        _number("yellow_blue", 0.0, -100.0, 100.0, 1, "Yellow / Blue"),
        _switch("preserve_luminosity", True, "Preserve luminosity"),
    ),
    "color_fx_css_filters": _color(
        _number("blur", 0.0, 0.0, 20.0, 0.1, "Blur", pixel=True),
        _number("brightness", 100.0, 0.0, 300.0, 1, "Brightness"),
        _number("contrast", 100.0, 0.0, 300.0, 1, "Contrast"),
        _number("saturate", 100.0, 0.0, 300.0, 1, "Saturate"),
        _number("grayscale", 0.0, 0.0, 100.0, 1, "Grayscale"),
        _number("sepia", 0.0, 0.0, 100.0, 1, "Sepia"),
        _number("hue_rotate", 0.0, -180.0, 180.0, 1, "Hue rotate"),
        _number("invert", 0.0, 0.0, 100.0, 1, "Invert"),
    ),
    "color_fx_dctl_tone_mapper": _color(
        _choice_field(
            "mode", "Filmic Soft", ("Filmic Soft", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish"), "Mode"
        ),
        _number("exposure", 0.0, -5.0, 5.0, 0.01, "Exposure"),
        _number("contrast", 1.0, 0.0, 3.0, 0.01, "Contrast"),
        _number("pivot", 0.18, 0.01, 1.0, 0.001, "Pivot"),
        _number("highlight_rolloff", 0.65, 0.0, 2.0, 0.01, "Highlight rolloff"),
        _number("shadow_lift", 0.0, -1.0, 1.0, 0.01, "Shadow lift"),
        _number("black_floor", 0.0, 0.0, 0.25, 0.001, "Black floor"),
        _number("saturation", 1.0, 0.0, 3.0, 0.01, "Saturation"),
        _switch("preserve_luminosity", False),
        _STRENGTH,
        _switch("clamp_output", True),
    ),
    "color_fx_hsl": _color(
        _choice_field(
            "target", "Master", ("Master", "Reds", "Yellows", "Greens", "Cyans", "Blues", "Magentas"), "Target"
        ),
        _number("hue", 0.0, -180.0, 180.0, 1, "Hue"),
        _number("saturation", 0.0, -100.0, 100.0, 1, "Saturation"),
        _number("lightness", 0.0, -100.0, 100.0, 1, "Lightness"),
        _switch("colorize", False, "Colorize"),
        _number("colorize_hue", 0.0, 0.0, 360.0, 1, "Hue", "Colorize hue"),
        _number("colorize_saturation", 25.0, 0.0, 100.0, 1, "Saturation", "Colorize saturation"),
    ),
    "color_fx_matrix_3x3": _color(
        *(
            _number(f"m{row}{column}", 1.0 if row == column else 0.0, -3.0, 3.0, 0.001, f"m{row}{column}")
            for row in range(3)
            for column in range(3)
        ),
        _number("offset_r", 0.0, -1.0, 1.0, 0.001, "Offset R"),
        _number("offset_g", 0.0, -1.0, 1.0, 0.001, "Offset G"),
        _number("offset_b", 0.0, -1.0, 1.0, 0.001, "Offset B"),
        _STRENGTH,
        _switch("preserve_luminosity", False),
        _switch("clamp_output", True),
    ),
    "color_fx_photo_filter": _color(
        Field("color_hex", "color_hex", "#EC8A3C", label="Filter color"),
        _number("density", 25.0, 0.0, 100.0, 1, "Density"),
        _switch("preserve_luminosity", True, "Preserve luminosity"),
    ),
    "color_fx_vibrance": _color(
        _number("vibrance", 0.0, -100.0, 100.0, 1, "Vibrance"),
        _number("saturation", 0.0, -100.0, 100.0, 1, "Saturation"),
        _switch("protect_skin_tones", True, "Protect skin tones"),
        _STRENGTH,
    ),
    "color_fx_curves": _color(
        Field("all_curves_json", "curves_json", CURVES_DEFAULT_JSON, label="Curve editor"),
        _choice_field("curve_mode", "Smooth", ("Linear", "Smooth"), "Curve mode"),
    ),
    "color_fx_film_grain": _color(
        _choice_field("grain_type", "poisson", GRAIN_TYPES, "Grain type"),
        _choice_field("grain_motion", "Per frame", ("Per frame", "Static"), "Motion"),
        _choice_field("grain_noise", "Legacy", ("Legacy", "Fast"), "Noise"),
        _number("grain_amount", 0.18, 0.0, 1.0, 0.01, "Amount", "Grain amount"),
        _number("grain_size", 1.5, 0.5, 16.0, 0.1, "Size", "Grain size", pixel=True),
        _number("grain_softness", 0.20, 0.0, 3.0, 0.05, "Softness", "Grain softness", pixel=True),
        _switch("grain_monochrome", False, "Monochrome", "Monochrome grain"),
        Field("grain_chroma", "float", 0.22, 0.0, 1.0, copy_of="saturation_mix"),
        _number("saturation_mix", 0.22, 0.0, 1.0, 0.01, "Saturation mix"),
        _number("adaptive_grain", 0.30, 0.0, 2.0, 0.01, "Adaptive grain"),
        _number("grain_shadow_boost", 0.65, 0.0, 2.0, 0.01, "Shadow boost"),
        _number("grain_highlight_protect", 0.45, 0.0, 1.0, 0.01, "Highlight protect"),
        _number("halation_strength", 0.0, 0.0, 1.0, 0.01, "Halation"),
        _number("vignette_strength", 0.0, 0.0, 1.0, 0.01, "Vignette"),
        _number("chromatic_aberration", 0.0, 0.0, 5.0, 0.1, "Chromatic aberration", pixel=True),
        _number("lens_distortion", 0.0, -0.5, 0.5, 0.01, "Lens distortion"),
        _number("grain_seed", 0.0, 0.0, 999999.0, 1, "Seed", kind="int"),
    ),
}

PIXEL_SETTINGS = frozenset(f.key for fields in FIELDS.values() for f in fields if f.pixel)

# ------------------------------------------------------------------------------------- APP layout

_MASK = ("mask", "Mask", ("invert_mask", "mask_blur", "mask_opacity"))
_GENERAL = ("general", "General", ("mode_color",))
_TEXTURE = ("texture", "Texture", ("texture_strength", "texture_radius"))
_CLARITY = ("clarity", "Clarity", ("clarity_strength", "clarity_radius", "midtone_softness"))
_UNSHARP = ("unsharp", "Unsharp mask", ("sharpen_amount", "sharpen_radius", "threshold"))
_SMART = (
    "smart",
    "Smart sharpen",
    ("smart_amount", "smart_radius", "reduce_noise", "fade_shadows", "fade_highlights"),
)
_HIGH_PASS = ("highpass", "High pass", ("highpass_amount", "highpass_radius", "highpass_blend", "highpass_opacity"))


def _layout(title, category, *sections, icon="star"):
    """The APP sidebar of one node type, in the order it is shown; only the mask section starts closed."""
    return {
        "title": title,
        "category": category,
        "icon": icon,
        "sections": [
            {"id": ident, "title": heading, "open": ident != "mask", "keys": list(keys)}
            for ident, heading, keys in (*sections, _MASK)
        ],
    }


def _color_layout(title, category, *sections):
    return _layout(title, f"Color · {category}", *sections, icon="film")


LAYOUTS: dict[str, dict] = {
    "sharpnessmax": _layout(
        "Sharpness",
        "Detail · Texture, Clarity, Unsharp mask",
        ("general", "General", ("pipeline", "mode_color")),
        _TEXTURE,
        _CLARITY,
        _UNSHARP,
        _SMART,
        _HIGH_PASS,
    ),
    "clarity": _layout("Clarity", "Detail · Local contrast", _GENERAL, _CLARITY),
    "texture": _layout("Texture", "Detail · Fine detail", _GENERAL, _TEXTURE),
    "smart_sharpen": _layout("Smart Sharpen", "Detail · Edge-aware sharpening", _SMART),
    "unsharp_mask": _layout("Unsharp Mask", "Detail · Sharpening", _GENERAL, _UNSHARP),
    "high_pass": _layout("High Pass", "Detail · High pass sharpening", _GENERAL, _HIGH_PASS),
    "color_fx_channel_mixer": _color_layout(
        "Channel Mixer",
        "Channel mixing",
        (
            "channel_mixer",
            "Channel mixer",
            (
                "output_channel",
                "red_source",
                "green_source",
                "blue_source",
                "constant",
                "monochrome",
                "preserve_luminosity",
            ),
        ),
    ),
    "color_fx_color_balance": _color_layout(
        "Color Balance",
        "Tone ranges",
        (
            "color_balance",
            "Color balance",
            ("adjust_type", "cyan_red", "magenta_green", "yellow_blue", "preserve_luminosity"),
        ),
    ),
    "color_fx_css_filters": _color_layout(
        "CSS Filters",
        "Filter effects",
        (
            "css_filters",
            "CSS filters",
            ("blur", "brightness", "contrast", "saturate", "grayscale", "sepia", "hue_rotate", "invert"),
        ),
    ),
    "color_fx_dctl_tone_mapper": _color_layout(
        "DCTL Tone Mapper",
        "Tone mapping",
        (
            "tone",
            "Tone",
            ("mode", "exposure", "contrast", "pivot", "highlight_rolloff", "shadow_lift", "black_floor"),
        ),
        ("color", "Color", ("saturation", "strength")),
    ),
    "color_fx_hsl": _color_layout(
        "HSL",
        "Hue, saturation, lightness",
        ("adjust", "Adjust", ("target", "hue", "saturation", "lightness")),
        ("colorize", "Colorize", ("colorize", "colorize_hue", "colorize_saturation")),
    ),
    "color_fx_matrix_3x3": _color_layout(
        "Matrix 3x3",
        "Matrix transform",
        ("matrix", "Matrix", ("m00", "m01", "m02", "m10", "m11", "m12", "m20", "m21", "m22")),
        ("offset", "Offset and strength", ("offset_r", "offset_g", "offset_b", "strength")),
    ),
    "color_fx_photo_filter": _color_layout(
        "Photo Filter", "Tint", ("photo_filter", "Photo filter", ("color_hex", "density", "preserve_luminosity"))
    ),
    "color_fx_vibrance": _color_layout(
        "Vibrance",
        "Saturation",
        ("vibrance", "Vibrance", ("vibrance", "saturation", "protect_skin_tones", "strength")),
    ),
    "color_fx_curves": _color_layout("Curves", "Tone curves", ("curves", "Curves", ("curve_mode", "all_curves_json"))),
    "color_fx_film_grain": _color_layout(
        "Film Grain",
        "Film emulation",
        (
            "grain",
            "Grain",
            (
                "grain_type",
                "grain_motion",
                "grain_noise",
                "grain_amount",
                "grain_size",
                "grain_softness",
                "grain_monochrome",
                "saturation_mix",
            ),
        ),
        ("tone_response", "Tone response", ("adaptive_grain", "grain_shadow_boost", "grain_highlight_protect")),
        ("optics", "Optics", ("halation_strength", "vignette_strength", "chromatic_aberration", "lens_distortion")),
        ("seed", "Seed", ("grain_seed",)),
    ),
}

NODE_TITLES = {node_type: layout["title"] for node_type, layout in LAYOUTS.items()}

# ------------------------------------------------------------------------------------- conversion


def _to_float(value: Any, fallback: float, low: float, high: float) -> float:
    try:
        value = float(value)
    except Exception:  # noqa: BLE001 - whatever cannot be read takes the fallback
        value = float(fallback)
    return max(low, min(high, value))


def _to_bool(value: Any, fallback: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value) if value is not None else bool(fallback)


def _to_choice(value: Any, allowed: tuple[str, ...], fallback: str) -> str:
    value = str(value or fallback)
    return value if value in allowed else fallback


def _to_color_hex(value: Any, fallback: str) -> str:
    value = str(value or fallback).strip().upper()
    if not value.startswith("#"):
        value = "#" + value
    return value if re.match(r"^#[0-9A-F]{6}$", value) else fallback


def _to_curves_json(value: Any) -> str:
    """Curves as stored text: four channels of points in [0, 1], sorted by x; a broken channel is a line."""
    default = {key: [[0.0, 0.0], [1.0, 1.0]] for key in ("rgb", "r", "g", "b")}
    if isinstance(value, dict):
        data = value
    else:
        try:
            data = json.loads(str(value or ""))
        except Exception:  # noqa: BLE001 - unreadable curves are the default ones
            data = default
    if not isinstance(data, dict):
        data = default

    def points(key):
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
                except Exception:  # noqa: BLE001, S110 - a point that cannot be read is left out
                    pass
        if len(out) < 2:
            out = default[key]
        out.sort(key=lambda q: q[0])
        return out

    return json.dumps({key: points(key) for key in default}, separators=(",", ":"))


def _convert(field: Field, value: Any, fallback: Any) -> Any:
    if field.kind == "choice":
        return _to_choice(value, field.choices, fallback)
    if field.kind == "bool":
        return _to_bool(value, fallback)
    if field.kind == "color_hex":
        return _to_color_hex(value, fallback)
    if field.kind == "curves_json":
        return _to_curves_json(value)
    return _to_float(value, fallback, field.min, field.max)


def normalize(raw: Mapping[str, Any] | None, node_type: str) -> dict[str, Any]:
    """Every key of the node type and no other, in field order. `node_type` must be one of FIELDS."""
    raw = {**(raw or {})}
    out: dict[str, Any] = {}
    for field in FIELDS[node_type]:
        alias = field.alias
        if field.key in raw:
            value = raw[field.key]
        elif alias is not None and alias.key in raw:
            value = alias.then if raw[alias.key] == alias.equals else alias.otherwise
        else:
            value = field.default
        out[field.key] = _convert(field, value, field.default if field.fallback is None else field.fallback)
    for field in FIELDS[node_type]:
        if field.copy_of:
            out[field.key] = out[field.copy_of]
    return out


# ------------------------------------------------------------------------------------- the APP's copy


def _wire(field: Field) -> dict[str, Any]:
    """A field as the schema route sends it: unset attributes left out."""
    return {
        key: value
        for key, value in asdict(field).items()
        if value is not None and value != "" and value != () and not (key == "pixel" and not value)
    }


def payload() -> dict[str, Any]:
    """What GET /orion4d_fxmax/schema returns; `hash` names this exact content."""
    types = {
        node_type: {**layout, "fields": [_wire(f) for f in FIELDS[node_type]]} for node_type, layout in LAYOUTS.items()
    }
    body = {"version": 1, "types": types}
    text = json.dumps(body, sort_keys=True, separators=(",", ":"))
    return {**body, "hash": hashlib.sha256(text.encode()).hexdigest()}
