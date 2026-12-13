"""Color FX in PyTorch, on whatever device the batch is on.

Each effect in TORCH_REGISTRY is `fn(batch, params) -> Tensor`, where `batch` is float32 [B,H,W,3] in
[0, 1], every frame is processed at once, and the caller clips the result to [0, 1]. `params` are the
normalized settings of the node type.

Colour weighting is written as explicit per-channel sums, never matmul or einsum: ComfyUI may enable
TF32, which moves a CUDA matrix product by about 1e-3.
"""

from __future__ import annotations

import json
import math

import numpy as np
import torch

from .utils import _filter_axis, edge_pad

TORCH_REGISTRY: dict = {}


def register_torch_fx(type_name: str):
    def decorator(fn):
        TORCH_REGISTRY[type_name] = fn
        return fn

    return decorator


def _weighted(r, g, b, weights):
    return r * weights[0] + g * weights[1] + b * weights[2]


def _luma601(x):
    return _weighted(x[..., 0], x[..., 1], x[..., 2], (0.299, 0.587, 0.114))


def _luma709(x):
    return _weighted(x[..., 0], x[..., 1], x[..., 2], (0.2126, 0.7152, 0.0722))


def _matrix(x, rows):
    """`rows` applied to the RGB of `x`: output channel i is the sum of rows[i][j] * channel j."""
    r, g, b = x.unbind(-1)
    return torch.stack([_weighted(r, g, b, row) for row in rows], dim=-1)


def _keep_luma(original, result, luma, floor):
    """`result` scaled back to the luma of `original`; pixels of luma up to `floor` are left alone."""
    new = luma(result)
    ratio = torch.where(new > floor, luma(original) / new.clamp_min(floor), 1.0)
    return result * ratio.unsqueeze(-1)


def _gauss_blur(x, sigma):
    """The Gaussian of the CSS blur and halation: cut at 4 sigma, edges replicated, over H and W."""
    radius = int(4.0 * sigma + 0.5)
    if radius < 1:
        return x
    offsets = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (offsets / sigma) ** 2)
    # Built on the CPU, so that every device uses the same weights.
    weights = (kernel / kernel.sum()).astype(np.float32).tolist()
    return _filter_axis(_filter_axis(x, weights, 1, edge_pad), weights, 2, edge_pad)


def _frame_mean(plane):
    """The mean of each frame of a [B,H,W] plane, summed in float64."""
    # MPS and DirectML have no float64, and a float32 mean depends on how the device sums it.
    source = plane if plane.device.type in ("cpu", "cuda") else plane.cpu()
    return source.to(torch.float64).mean(dim=(1, 2)).to(torch.float32).to(plane.device)


# ------------------------------------------------------------------------------------------ effects


@register_torch_fx("channel_mixer")
def _channel_mixer(batch, p):
    factors = [float(p[f"{name}_source"]) / 100.0 for name in ("red", "green", "blue")]
    r, g, b = batch.unbind(-1)
    mixed = (_weighted(r, g, b, factors) + float(p["constant"]) / 100.0).clamp(0.0, 1.0)
    monochrome = bool(p["monochrome"])
    if monochrome:
        planes = [mixed, mixed, mixed]
    else:
        planes = [r, g, b]
        planes[("Red", "Green", "Blue").index(p["output_channel"])] = mixed
    result = torch.stack(planes, dim=-1)
    if bool(p["preserve_luminosity"]) and not monochrome:
        result = _keep_luma(batch, result, _luma601, 1e-3)
    return result.clamp(0.0, 1.0)


@register_torch_fx("css_filters")
def _css_filters(batch, p):
    blur, brightness, contrast, saturate, grayscale, sepia, hue_rotate, invert = (
        float(p[key])
        for key in ("blur", "brightness", "contrast", "saturate", "grayscale", "sepia", "hue_rotate", "invert")
    )
    result = torch.nan_to_num(batch, nan=0.0).clamp(0.0, 1.0)

    if blur > 0.0:
        result = _gauss_blur(result, blur)
    if abs(brightness - 100.0) > 0.01:
        result = (result * (brightness / 100.0)).clamp(0.0, 1.0)
    if abs(contrast - 100.0) > 0.01:
        # The pivot is each frame's mean luma, as in Pillow, not the CSS 0.5 (decision OD-2).
        mean = _frame_mean(_luma601(result)).view(-1, 1, 1, 1)
        result = (mean + (result - mean) * (contrast / 100.0)).clamp(0.0, 1.0)
    if abs(saturate - 100.0) > 0.01:
        gray = _luma601(result).unsqueeze(-1)
        result = (gray + (result - gray) * (saturate / 100.0)).clamp(0.0, 1.0)
    if grayscale > 0.0:
        alpha = grayscale / 100.0
        result = result * (1.0 - alpha) + _luma601(result).unsqueeze(-1) * alpha
    if sepia > 0.0:
        toned = _matrix(result, ((0.393, 0.769, 0.189), (0.349, 0.686, 0.168), (0.272, 0.534, 0.131)))
        alpha = sepia / 100.0
        result = result * (1.0 - alpha) + toned.clamp(0.0, 1.0) * alpha
    if abs(hue_rotate) > 0.01:
        # The W3C hueRotate matrix.
        cos, sin = math.cos(math.radians(hue_rotate)), math.sin(math.radians(hue_rotate))
        rows = (
            (0.213 + 0.787 * cos - 0.213 * sin, 0.715 - 0.715 * cos - 0.715 * sin, 0.072 - 0.072 * cos + 0.928 * sin),
            (0.213 - 0.213 * cos + 0.143 * sin, 0.715 + 0.285 * cos + 0.140 * sin, 0.072 - 0.072 * cos - 0.283 * sin),
            (0.213 - 0.213 * cos - 0.787 * sin, 0.715 - 0.715 * cos + 0.715 * sin, 0.072 + 0.928 * cos + 0.072 * sin),
        )
        result = _matrix(result, rows).clamp(0.0, 1.0)
    if invert > 0.0:
        alpha = invert / 100.0
        result = result * (1.0 - alpha) + (1.0 - result) * alpha
    return result.clamp(0.0, 1.0)


def _rgb_to_hsv(x):
    """RGB in [0, 1] to hue in degrees, saturation and value, each [B,H,W]."""
    r, g, b = x.unbind(-1)
    high = torch.maximum(torch.maximum(r, g), b)
    delta = high - torch.minimum(torch.minimum(r, g), b)
    saturation = torch.where(high > 1e-8, delta / high.clamp_min(1e-8), 0.0)
    safe = delta.clamp_min(1e-8)
    rc, gc, bc = (torch.where(delta > 1e-8, (high - c) / safe, 0.0) for c in (r, g, b))
    hue = torch.where(r == high, bc - gc, torch.where(g == high, 2.0 + rc - bc, 4.0 + gc - rc))
    return torch.remainder(hue / 6.0, 1.0) * 360.0, saturation, high


def _hsv_to_rgb(hue, saturation, value):
    sector = hue / 60.0
    whole = torch.floor(sector)
    index = torch.remainder(whole.to(torch.int8), 6)
    f = sector - whole
    p = value * (1.0 - saturation)
    q = value * (1.0 - saturation * f)
    t = value * (1.0 - saturation * (1.0 - f))
    planes = []
    # Sectors 0 to 5: (v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q).
    for channel in ((value, q, p, p, t, value), (t, value, value, q, p, p), (p, p, t, value, value, q)):
        plane = channel[0]
        for k in range(1, 6):
            plane = torch.where(index == k, channel[k], plane)
        planes.append(plane)
    return torch.stack(planes, dim=-1)


def _hue_distance(hue, center):
    distance = torch.remainder((hue - center).abs(), 360.0)
    return torch.minimum(distance, 360.0 - distance)


_HUE_FAMILIES = {"Reds": 0.0, "Yellows": 60.0, "Greens": 120.0, "Cyans": 180.0, "Blues": 240.0, "Magentas": 300.0}
_HUE_FAMILY_SIGMA = 30.0


@register_torch_fx("hsl")
def _hsl(batch, p):
    hue, saturation, lightness = (float(p[key]) for key in ("hue", "saturation", "lightness"))
    if bool(p["colorize"]):
        lum = _luma601(batch)
        result = _hsv_to_rgb(
            torch.full_like(lum, float(p["colorize_hue"]) % 360.0),
            torch.full_like(lum, float(p["colorize_saturation"]) / 100.0),
            lum,
        )
        light = lightness / 100.0
        if light > 0:
            result = result + (1.0 - result) * light
        elif light < 0:
            result = result + result * light
        return result.clamp(0.0, 1.0)

    h, s, v = _rgb_to_hsv(batch)
    if p["target"] in _HUE_FAMILIES:
        distance = _hue_distance(h, _HUE_FAMILIES[p["target"]])
        # Weighted by saturation: a near-grey pixel has no hue family.
        mask = torch.exp(-(distance * distance) / (2.0 * _HUE_FAMILY_SIGMA**2)) * s
    else:
        mask = torch.ones_like(h)
    result = _hsv_to_rgb(torch.remainder(h + hue * mask, 360.0), s, v)

    factor = saturation / 100.0
    if abs(factor) > 1e-6:
        gray = _luma601(result).unsqueeze(-1)
        amount = (mask * factor).unsqueeze(-1)
        if factor < 0:
            result = (result * (1.0 + amount) - gray * amount).clamp(0.0, 1.0)
        else:
            result = (result + (result - gray) * amount).clamp(0.0, 1.0)

    factor = lightness / 100.0
    if abs(factor) > 1e-6:
        amount = (mask * factor).unsqueeze(-1)
        if factor > 0:
            result = (result + (1.0 - result) * amount).clamp(0.0, 1.0)
        else:
            result = (result + result * amount).clamp(0.0, 1.0)
    return result.clamp(0.0, 1.0)


@register_torch_fx("color_balance")
def _color_balance(batch, p):
    cr, mg, yb = (float(p[key]) / 100.0 for key in ("cyan_red", "magenta_green", "yellow_blue"))
    lum = _luma601(batch)
    if p["adjust_type"] == "shadows":
        mask = (1.0 - lum / 0.33).clamp(0.0, 1.0)
    elif p["adjust_type"] == "highlights":
        mask = ((lum - 0.67) / 0.33).clamp(0.0, 1.0)
    else:
        mask = (1.0 - (lum - 0.5).abs() / 0.17).clamp(0.0, 1.0)

    r, g, b = batch.unbind(-1)
    r = r + cr * mask
    g = g - cr * 0.5 * mask
    b = b - cr * 0.5 * mask
    r = r - mg * 0.5 * mask
    g = g + mg * mask
    b = b - mg * 0.5 * mask
    r = r - yb * 0.5 * mask
    g = g - yb * 0.5 * mask
    b = b + yb * mask
    result = torch.stack((r, g, b), dim=-1)

    if bool(p["preserve_luminosity"]):
        result = _keep_luma(batch, result, _luma601, 1e-3)
    return result.clamp(0.0, 1.0)


def _hex_to_rgb(color_hex):
    """#RRGGBB or #RGB as three values in [0, 1]; white for anything else."""
    s = (color_hex or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return (1.0, 1.0, 1.0)
    try:
        return tuple(int(s[i : i + 2], 16) / 255.0 for i in (0, 2, 4))
    except ValueError:
        return (1.0, 1.0, 1.0)


@register_torch_fx("photo_filter")
def _photo_filter(batch, p):
    density = float(p["density"]) / 100.0
    tint = batch.new_tensor(_hex_to_rgb(p["color_hex"]))
    result = batch * (1.0 - density) + batch * (tint * 2.0) * density
    if bool(p["preserve_luminosity"]):
        result = _keep_luma(batch, result, _luma601, 1e-3)
    return result.clamp(0.0, 1.0)


@register_torch_fx("vibrance")
def _vibrance(batch, p):
    strength = float(p["strength"])
    hue, s, _ = _rgb_to_hsv(batch)
    factor = (float(p["saturation"]) / 100.0) * strength + (float(p["vibrance"]) / 100.0) * strength * (1.0 - s)
    gray = _luma601(batch).unsqueeze(-1)
    # Below -1 the colour would invert.
    result = batch + (batch - gray) * factor.clamp_min(-1.0).unsqueeze(-1)
    if bool(p["protect_skin_tones"]):
        distance = _hue_distance(hue, 0.0)
        protection = (0.5 * torch.where(distance <= 30.0, 1.0 - distance / 30.0, 0.0)).unsqueeze(-1)
        result = batch * protection + result * (1.0 - protection)
    return result.clamp(0.0, 1.0)


# ------------------------------------------------------------------------------------------- curves

LINEAR = [[0.0, 0.0], [1.0, 1.0]]
DEFAULT_CURVES = {"rgb": LINEAR, "r": LINEAR, "g": LINEAR, "b": LINEAR}
CURVE_LUT_SIZE = 65536


def _catmull_rom_table(pts: list) -> np.ndarray:
    """The Smooth curve through `pts`, sorted by x, at CURVE_LUT_SIZE even steps.

    Not clipped: the caller clips after interpolation, so the corners that clipping makes stay exact.
    """
    grid = np.linspace(0.0, 1.0, CURVE_LUT_SIZE)
    out = np.where(grid <= pts[0][0], pts[0][1], pts[-1][1])
    todo = np.ones(grid.shape, dtype=bool)
    for j in range(len(pts) - 1):
        p1, p2 = pts[j], pts[j + 1]
        p0 = pts[max(0, j - 1)]
        p3 = pts[min(len(pts) - 1, j + 2)]
        inside = todo & (grid >= p1[0]) & (grid <= p2[0])
        span = p2[0] - p1[0]
        t = (grid[inside] - p1[0]) / span if span else np.zeros(int(inside.sum()))
        out[inside] = 0.5 * (
            (2 * p1[1])
            + (-p0[1] + p2[1]) * t
            + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t**2
            + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t**3
        )
        todo &= ~inside
    return out.astype(np.float32)


def _apply_curve(values, pts: list, smooth: bool = True):
    """`values` in [0, 1] through one curve: constant before its first point and after its last.

    Points are [x, y] or {"x": .., "y": ..}; fewer than two do nothing.
    """
    if not pts or len(pts) < 2:
        return values
    if isinstance(pts[0], dict):
        pts = [[p["x"], p["y"]] for p in pts]
    pts = sorted(([float(x), float(y)] for x, y in pts), key=lambda p: p[0])
    if pts == LINEAR:
        return values

    if len(pts) == 2:
        (x0, y0), (x1, y1) = pts
        span = (x1 - x0) or 1.0
        out = y0 + (values - x0) / span * (y1 - y0)
        out = torch.where(values < x0, y0, torch.where(values > x1, y1, out))
    elif not smooth:
        # Linear must use every point: it was once special-cased to the first two, which silently
        # dropped the rest. Of points at the same x the later one wins, as in the APP preview.
        xs, ys = [], []
        for x, y in pts:
            if xs and abs(x - xs[-1]) < 1e-6:
                xs[-1], ys[-1] = x, y
            else:
                xs.append(x)
                ys.append(y)
        if len(xs) == 1:
            return torch.full_like(values, ys[0])
        x_nodes, y_nodes = values.new_tensor(xs), values.new_tensor(ys)
        slopes = values.new_tensor([(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(len(xs) - 1)])
        inside = values.clamp(xs[0], xs[-1]).contiguous()
        index = (torch.searchsorted(x_nodes, inside, right=True) - 1).clamp(0, len(xs) - 2)
        out = y_nodes[index] + (inside - x_nodes[index]) * slopes[index]
    else:
        # An even table, read by position: no search.
        table = torch.from_numpy(_catmull_rom_table(pts)).to(values.device)
        position = values * (CURVE_LUT_SIZE - 1)
        index = position.long().clamp(0, CURVE_LUT_SIZE - 2)
        fraction = position - index
        low = table[index]
        out = low + fraction * (table[index + 1] - low)
    return out.clamp(0.0, 1.0)


@register_torch_fx("curves")
def _curves(batch, p):
    try:
        curves = json.loads(p["all_curves_json"])
    except (KeyError, TypeError, ValueError):
        curves = DEFAULT_CURVES
    smooth = str(p.get("curve_mode", "Smooth")).lower() == "smooth"
    result = torch.nan_to_num(batch, nan=0.0).clamp(0.0, 1.0)
    planes = result.unbind(-1)
    result = torch.stack(
        [_apply_curve(plane, curves.get(key, LINEAR), smooth) for plane, key in zip(planes, "rgb", strict=True)], dim=-1
    )
    return _apply_curve(result, curves.get("rgb", LINEAR), smooth)


# ------------------------------------------------------------------------------ matrix, tone mapper


@register_torch_fx("matrix_3x3")
def _matrix_3x3(batch, p):
    rows = [[float(p[f"m{i}{j}"]) for j in range(3)] for i in range(3)]
    offset = batch.new_tensor([float(p[f"offset_{c}"]) for c in "rgb"])
    result = _matrix(batch, rows) + offset
    if bool(p["preserve_luminosity"]):
        result = _keep_luma(batch, result, _luma709, 1e-6)
    result = batch + (result - batch) * float(p["strength"])
    if bool(p["clamp_output"]):
        result = result.clamp(0.0, 1.0)
    return result


def _tone_map(x, mode, rolloff):
    if mode == "ACES Approx":
        return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14).clamp_min(1e-6)
    if mode == "Reinhard":
        return x / (x + max(0.001, 1.0 + rolloff)).clamp_min(1e-6)
    if mode == "Cineon-ish":
        k = 4.0 + rolloff * 4.0
        return torch.log1p(x * k) / math.log1p(k)
    if mode == "Filmic Strong":
        y = 1.0 - torch.exp(-x / max(0.001, 0.85 + rolloff * 1.35))
        return torch.pow(y.clamp_min(0.0), 0.92)
    return 1.0 - torch.exp(-x / max(0.001, 1.0 + rolloff * 1.75))


@register_torch_fx("dctl_tone_mapper")
def _dctl_tone_mapper(batch, p):
    contrast = float(p["contrast"])
    pivot = max(0.001, float(p["pivot"]))
    shadow_lift = float(p["shadow_lift"])
    black_floor = float(p["black_floor"])
    saturation = float(p["saturation"])

    result = batch.clamp_min(0.0) * (2.0 ** float(p["exposure"]))
    if abs(contrast - 1.0) > 1e-6:
        result = pivot * torch.pow((result / pivot).clamp_min(0.0), contrast)
    if abs(shadow_lift) > 1e-6:
        shadows = (1.0 - result).clamp(0.0, 1.0)
        result = (result + shadows * shadows * shadow_lift * 0.25).clamp_min(0.0)

    mapped = _tone_map(result, p["mode"], float(p["highlight_rolloff"]))
    if black_floor > 0.0:
        mapped = mapped * (1.0 - black_floor) + black_floor
    if abs(saturation - 1.0) > 1e-6:
        gray = _luma709(mapped).unsqueeze(-1)
        saturated = gray + (mapped - gray) * saturation
        if bool(p["preserve_luminosity"]):
            saturated = _keep_luma(mapped, saturated, _luma709, 1e-6)
        mapped = saturated

    result = batch + (mapped - batch) * float(p["strength"])
    if bool(p["clamp_output"]):
        result = result.clamp(0.0, 1.0)
    return result
