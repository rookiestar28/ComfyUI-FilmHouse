"""Test-only float64 reference of CSS Filters and Curves.

With `legacy=True` it adds the 8-bit steps of the render path before it moved to float32: the input floored to uint8,
Pillow's own blur, its truncating blends, and an 8-bit curve table. That reproducing the old goldens,
and the plain form matching the new output, shows the change is precision only.
"""

from __future__ import annotations

import json

import numpy as np
from PIL import Image, ImageFilter

LINEAR = [[0.0, 0.0], [1.0, 1.0]]


def gaussian(img: np.ndarray, sigma: float) -> np.ndarray:
    """Direct separable convolution over the first two axes, cut at 4 sigma, edges replicated."""
    radius = int(4.0 * sigma + 0.5)
    if radius < 1:
        return img
    x = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (x / sigma) ** 2)
    kernel /= kernel.sum()
    out = img.astype(np.float64)
    for axis in (0, 1):
        length = out.shape[axis]
        pad = [(radius, radius) if a == axis else (0, 0) for a in range(out.ndim)]
        padded = np.moveaxis(np.pad(out, pad, mode="edge"), axis, 0)
        summed = sum(weight * padded[i : i + length] for i, weight in enumerate(kernel))
        out = np.moveaxis(summed, 0, axis)
    return out


def luma(img: np.ndarray) -> np.ndarray:
    return 0.299 * img[..., 0] + 0.587 * img[..., 1] + 0.114 * img[..., 2]


def to_levels(img: np.ndarray) -> np.ndarray:
    """The former `(img * 255.0).clip(0, 255).astype(np.uint8)`."""
    return np.floor(np.clip(img.astype(np.float32) * np.float32(255.0), 0, 255)).astype(np.float64)


def _pillow_luma(levels: np.ndarray) -> np.ndarray:
    r, g, b = (levels[..., c].astype(np.int64) for c in range(3))
    return ((r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16).astype(np.float64)


def _pillow_blend(degenerate, levels: np.ndarray, factor: float) -> np.ndarray:
    degenerate = np.asarray(degenerate, dtype=np.float32)
    blended = degenerate + np.float32(factor) * (levels.astype(np.float32) - degenerate)
    return np.floor(np.clip(blended, 0, 255)).astype(np.float64)


def css_filters(img: np.ndarray, s: dict, legacy: bool = False) -> np.ndarray:
    """`img` is HxWx3 in [0, 1]; `s` holds the normalized settings."""
    if legacy:
        levels = to_levels(img)
        if s["blur"] > 0:
            # Pillow's iterated box blur is not a Gaussian near the borders, so it is used as it was.
            blurred = Image.fromarray(levels.astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=s["blur"]))
            levels = np.asarray(blurred, dtype=np.float64)
        if abs(s["brightness"] - 100) > 0.01:
            levels = _pillow_blend(0.0, levels, s["brightness"] / 100)
        if abs(s["contrast"] - 100) > 0.01:
            levels = _pillow_blend(int(_pillow_luma(levels).mean() + 0.5), levels, s["contrast"] / 100)
        if abs(s["saturate"] - 100) > 0.01:
            levels = _pillow_blend(_pillow_luma(levels)[..., None], levels, s["saturate"] / 100)
        out = levels / 255.0
    else:
        out = img.astype(np.float64)
        if s["blur"] > 0:
            out = gaussian(out, s["blur"])
        if abs(s["brightness"] - 100) > 0.01:
            out = np.clip(out * s["brightness"] / 100, 0, 1)
        if abs(s["contrast"] - 100) > 0.01:
            mean = luma(out).mean()
            out = np.clip(mean + (out - mean) * s["contrast"] / 100, 0, 1)
        if abs(s["saturate"] - 100) > 0.01:
            gray = luma(out)[..., None]
            out = np.clip(gray + (out - gray) * s["saturate"] / 100, 0, 1)

    if s["grayscale"] > 0:
        a = s["grayscale"] / 100
        out = out * (1 - a) + luma(out)[..., None] * a
    if s["sepia"] > 0:
        a = s["sepia"] / 100
        matrix = np.array([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]])
        out = out * (1 - a) + np.clip(out @ matrix.T, 0, 1) * a
    if abs(s["hue_rotate"]) > 0.01:
        cos, sin = np.cos(np.radians(s["hue_rotate"])), np.sin(np.radians(s["hue_rotate"]))
        matrix = (
            np.array([[0.213, 0.715, 0.072]] * 3)
            + cos * np.array([[0.787, -0.715, -0.072], [-0.213, 0.285, -0.072], [-0.213, -0.715, 0.928]])
            + sin * np.array([[-0.213, -0.715, 0.928], [0.143, 0.140, -0.283], [-0.787, 0.715, 0.072]])
        )
        out = np.clip(out @ matrix.T, 0, 1)
    if s["invert"] > 0:
        a = s["invert"] / 100
        out = out * (1 - a) + (1 - out) * a
    return np.clip(out, 0, 1)


def curve(values: np.ndarray, points: list, smooth: bool) -> np.ndarray:
    """One curve, evaluated at each value without a table and before clipping."""
    pts = sorted(([float(x), float(y)] for x, y in points), key=lambda p: p[0])
    x = np.asarray(values, dtype=np.float64)
    if len(pts) == 2:
        (x0, y0), (x1, y1) = pts
        return np.where(x < x0, y0, np.where(x > x1, y1, y0 + (x - x0) / ((x1 - x0) or 1.0) * (y1 - y0)))
    xs, ys = np.array([p[0] for p in pts]), np.array([p[1] for p in pts])
    if not smooth:
        return np.interp(x, xs, ys)
    j = np.clip(np.searchsorted(xs, x, side="left") - 1, 0, len(pts) - 2)
    p0, p1, p2, p3 = (ys[np.clip(j + k, 0, len(pts) - 1)] for k in (-1, 0, 1, 2))
    t = (x - xs[j]) / (xs[j + 1] - xs[j])
    spline = 0.5 * (
        2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t**2 + (3 * p1 - p0 - 3 * p2 + p3) * t**3
    )
    return np.where(x < xs[0], ys[0], np.where(x > xs[-1], ys[-1], spline))


def curves(img: np.ndarray, s: dict, legacy: bool = False) -> np.ndarray:
    points = json.loads(s["all_curves_json"])
    smooth = s["curve_mode"] == "Smooth"

    def apply(values: np.ndarray, key: str) -> np.ndarray:
        if legacy:
            table = np.floor(np.clip(curve(np.arange(256) / 255.0, points[key], smooth) * 255, 0, 255))
            return table[values]
        if points[key] == LINEAR:
            return values
        return np.clip(curve(values, points[key], smooth), 0, 1)

    out = to_levels(img).astype(np.int64) if legacy else img.astype(np.float64).copy()
    for channel, key in enumerate("rgb"):
        out[..., channel] = apply(out[..., channel], key)
    out = apply(out, "rgb")
    return out / 255.0 if legacy else out


REFERENCES = {"color_fx_css_filters": css_filters, "color_fx_curves": curves}
