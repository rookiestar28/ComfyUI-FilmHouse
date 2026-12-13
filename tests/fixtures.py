"""Deterministic procedural fixtures. No binary image is stored in the repository.

Images are float32 `[B,H,W,C]` in `[0, 1]`; masks are `[1,H,W]`. Every fixture except `grad_float`
holds exact `k/255` values, so it survives an 8-bit PNG round trip in a real ComfyUI host.
Exact `k/255` inputs cannot show a floor-truncation error, which is why `grad_float` exists.
"""

from __future__ import annotations

from functools import cache

import numpy as np
import torch

BASE_SIZE = (64, 96)
# Only the range-maximum radius cases use this size. The render path reflect-pads by up to 301 px
# (Clarity radius 200), and the padding must stay below each image side.
LARGE_SIZE = (312, 320)


def _quantize(array: np.ndarray) -> np.ndarray:
    return np.round(np.clip(array, 0.0, 1.0) * 255.0).astype(np.float32) / 255.0


def _basic_rgb() -> np.ndarray:
    height, width = BASE_SIZE
    ramp = np.linspace(0.02, 0.98, width, dtype=np.float32)[None, :].repeat(height, axis=0)
    sweep = np.linspace(0.0, 2.0 * np.pi, height, dtype=np.float32)[:, None]
    tint = np.stack([np.cos(sweep), np.cos(sweep - 2.0 * np.pi / 3), np.cos(sweep + 2.0 * np.pi / 3)], axis=-1).repeat(
        width, axis=1
    )
    image = ramp[..., None] + 0.18 * tint

    patches = ((1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 1, 1), (0, 0, 1), (1, 0, 1))
    for index, color in enumerate(patches):
        image[8:20, 6 + index * 14 : 6 + index * 14 + 12] = color
    image[26:40, 8:28] = (0.80, 0.56, 0.44)  # skin tone, hue near 20 degrees
    image[44:60, 56:72] = 0.0  # hard black/white edge
    image[44:60, 72:88] = 1.0

    noise = np.random.default_rng(1234).integers(-2, 3, size=image.shape).astype(np.float32) / 255.0
    return image + noise


def _large_rgb() -> np.ndarray:
    height, width = LARGE_SIZE
    yy, xx = np.meshgrid(
        np.linspace(0.0, 1.0, height, dtype=np.float32),
        np.linspace(0.0, 1.0, width, dtype=np.float32),
        indexing="ij",
    )
    image = np.stack([xx, yy, 0.5 * (xx + yy)], axis=-1)
    image[40:140, 50:170] = (0.9, 0.2, 0.1)
    image[180:280, 180:290] = (0.08, 0.1, 0.12)
    image[150:165, :] = 1.0
    return image


def _radial_mask(size: tuple[int, int]) -> np.ndarray:
    height, width = size
    yy, xx = np.meshgrid(
        np.linspace(-1.0, 1.0, height, dtype=np.float32),
        np.linspace(-1.0, 1.0, width, dtype=np.float32),
        indexing="ij",
    )
    return 1.0 - np.clip(np.sqrt(xx * xx + yy * yy), 0.0, 1.0)


def _grad_float() -> np.ndarray:
    height, width = BASE_SIZE
    across = (np.arange(width, dtype=np.float32) + 0.3) / (width + 1)
    down = (np.arange(height, dtype=np.float32) + 0.7) / (height + 1)
    red = across[None, :].repeat(height, axis=0)
    green = red[:, ::-1]
    blue = down[:, None].repeat(width, axis=1)
    return np.stack([red, green, blue], axis=-1).astype(np.float32)


def _build(name: str) -> np.ndarray:
    if name == "rgb_basic":
        return _quantize(_basic_rgb())[None]
    if name == "rgb_dark":
        return _quantize(_basic_rgb() * 0.35)[None]
    if name == "rgb_bright":
        return _quantize(0.65 + _basic_rgb() * 0.35)[None]
    if name == "rgb_large":
        return _quantize(_large_rgb())[None]
    if name == "batch2":
        frame = _quantize(_basic_rgb())
        return np.stack([frame, np.roll(frame, 3, axis=1)])
    if name == "batch2_same":
        frame = _quantize(_basic_rgb())
        return np.stack([frame, frame])
    if name == "rgba":
        frame = _quantize(_basic_rgb())
        alpha = _quantize(_radial_mask(BASE_SIZE))[..., None]
        return np.concatenate([frame, alpha], axis=-1)[None]
    if name == "gray1":
        return _quantize(_basic_rgb().mean(axis=-1, keepdims=True))[None]
    if name == "grad_float":
        return _grad_float()[None]
    if name == "mask_soft":
        return _quantize(_radial_mask(BASE_SIZE))[None]
    if name == "mask_hard":
        mask = np.zeros(BASE_SIZE, dtype=np.float32)
        mask[:, BASE_SIZE[1] // 2 :] = 1.0
        return mask[None]
    if name == "mask_large":
        return _quantize(_radial_mask(LARGE_SIZE))[None]
    raise KeyError(name)


@cache
def _cached(name: str) -> np.ndarray:
    array = np.ascontiguousarray(_build(name), dtype=np.float32)
    array.setflags(write=False)
    return array


def array(name: str) -> np.ndarray:
    return _cached(name).copy()


def tensor(name: str) -> torch.Tensor:
    return torch.from_numpy(array(name))
