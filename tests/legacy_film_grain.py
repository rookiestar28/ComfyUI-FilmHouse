"""Test-only copies of the four Film Grain helpers as they were before the noise maps moved to float32, when they worked on 8-bit images."""

from __future__ import annotations

import numpy as np
import torch
from PIL import Image, ImageFilter


def install(fx, fx_torch, monkeypatch) -> None:
    """Make `fx` (color_fx_common) and `fx_torch` (color_fx_torch) render as they did before that change."""

    def resize_map(map_array, width, height, mode="bilinear"):
        src = map_array.astype(np.float32)
        mn, mx = float(src.min()), float(src.max())
        if mx - mn < 1e-8:
            return np.zeros((height, width), dtype=np.float32)
        levels = ((src - mn) / (mx - mn) * 255.0).clip(0, 255).astype(np.uint8)
        resampling = Image.Resampling.NEAREST if mode == "nearest" else Image.Resampling.BILINEAR
        resized = Image.fromarray(levels, mode="L").resize((width, height), resampling)
        return (np.asarray(resized).astype(np.float32) / 255.0 * (mx - mn) + mn).astype(np.float32)

    def soften_noise(noise, radius):
        if radius <= 0.0:
            return noise.astype(np.float32)
        n = noise.astype(np.float32)
        if n.ndim == 2:
            n = n[..., np.newaxis]
        softened = []
        for c in range(n.shape[-1]):
            channel = n[..., c]
            mn, mx = float(channel.min()), float(channel.max())
            if mx - mn < 1e-8:
                softened.append(np.zeros_like(channel))
                continue
            levels = ((channel - mn) / (mx - mn) * 255.0).clip(0, 255).astype(np.uint8)
            blurred = Image.fromarray(levels, mode="L").filter(ImageFilter.GaussianBlur(radius=float(radius)))
            softened.append((np.asarray(blurred).astype(np.float32) / 255.0 * (mx - mn) + mn).astype(np.float32))
        out = np.stack(softened, axis=-1)
        return fx._normalize_noise(out[..., 0] if noise.ndim == 2 else out)

    def box_downsample_rgb(img, width, height):
        levels = (img[:, :, :3] * 255.0).clip(0, 255).astype(np.uint8)
        resized = Image.fromarray(levels, mode="RGB").resize((width, height), Image.Resampling.BILINEAR)
        return np.asarray(resized).astype(np.float32) / 255.0

    def apply_halation(img, strength):
        if strength <= 0.0 or img.shape[-1] < 3:
            return img
        height, width = img.shape[:2]
        luma = (0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]).astype(np.float32)
        red_glow = (img[:, :, 0] * np.clip((luma - 0.72) * 4.0, 0.0, 1.0)).astype(np.float32)
        radius = max(1.0, float(strength) * max(width, height) / 45.0)
        levels = (np.clip(red_glow, 0.0, 1.0) * 255.0).astype(np.uint8)
        blurred = Image.fromarray(levels, mode="L").filter(ImageFilter.GaussianBlur(radius=radius))
        glow = np.asarray(blurred).astype(np.float32) / 255.0
        out = img.copy()
        out[:, :, 0] = out[:, :, 0] + glow * strength
        out[:, :, 1] = out[:, :, 1] + glow * strength * 0.08
        return np.clip(out, 0.0, 1.0).astype(np.float32)

    monkeypatch.setattr(fx, "_resize_map", resize_map)
    monkeypatch.setattr(fx, "_soften_noise", soften_noise)
    monkeypatch.setattr(fx, "_box_downsample_rgb", box_downsample_rgb)

    def halation(batch, strength):
        return torch.from_numpy(np.stack([apply_halation(frame, strength) for frame in batch.cpu().numpy()]))

    monkeypatch.setattr(fx_torch, "_halation", halation)
