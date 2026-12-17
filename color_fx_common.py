# --- START OF FILE color_fx_common.py ---
#
# The NumPy side of Film Grain: the seeded noise of its `Legacy` mode, and the Gaussian that softens it.
# The effect itself, and every other Color FX, is in color_fx_torch.py.

import numpy as np

# The Film Grain `grain_type` choices; the APP's list is GRAIN_TYPES in web/filmhouse_ui_core.js.
GRAIN_TYPES = ("gaussian", "poisson", "perlin", "uniform", "laplacian")


# ---------------------------------------------------------------------------
# Gaussian blur of float32 maps
# ---------------------------------------------------------------------------
def _fft_size(n: int) -> int:
    """The next length whose only prime factors are 2, 3 and 5."""
    while True:
        rest = n
        for factor in (2, 3, 5):
            while rest % factor == 0:
                rest //= factor
        if rest == 1:
            return n
        n += 1


# Up to this radius the blur is summed directly: the default grain softness is a 3-tap kernel, for which
# the FFT takes several times as long. Beyond it the FFT's time hardly grows with the radius.
DIRECT_BLUR_RADIUS = 4


def _blur_direct(img: np.ndarray, kernel: np.ndarray) -> np.ndarray:
    radius = len(kernel) // 2
    out = img
    for axis in (0, 1):
        length = out.shape[axis]
        pad = [(radius, radius) if a == axis else (0, 0) for a in range(out.ndim)]
        padded = np.pad(out, pad, mode="edge")
        before = (slice(None),) * axis
        total = padded[before + (slice(0, length),)] * kernel[0]
        for offset in range(1, len(kernel)):
            total += padded[before + (slice(offset, offset + length),)] * kernel[offset]
        out = total
    return out


def _blur_fft(img: np.ndarray, kernel: np.ndarray) -> np.ndarray:
    radius = len(kernel) // 2
    # Channel planes first, so that the transformed axis is contiguous in memory.
    planes = img[np.newaxis] if img.ndim == 2 else np.moveaxis(img, -1, 0)
    for _ in range(2):  # blur the last axis, then swap the two image axes
        planes = np.ascontiguousarray(planes)
        length = planes.shape[-1]
        size = _fft_size(length + 2 * radius)
        spectrum = np.fft.rfft(np.pad(planes, ((0, 0), (0, 0), (radius, radius)), mode="edge"), size)
        spectrum *= np.fft.rfft(kernel, size)
        planes = np.fft.irfft(spectrum, size)[..., 2 * radius : 2 * radius + length].swapaxes(1, 2)
    return planes[0] if img.ndim == 2 else np.moveaxis(planes, 0, -1)


def _gauss_blur_f32(img: np.ndarray, sigma: float) -> np.ndarray:
    """A Gaussian of standard deviation `sigma` over the first two axes, cut at 4 sigma, edges replicated."""
    out = img.astype(np.float32)
    radius = int(4.0 * sigma + 0.5)
    if radius < 1:
        return out
    x = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (x / sigma) ** 2)
    kernel = (kernel / kernel.sum()).astype(np.float32)
    return (_blur_direct if radius <= DIRECT_BLUR_RADIUS else _blur_fft)(out, kernel)


# ---------------------------------------------------------------------------
# Film Grain noise
# ---------------------------------------------------------------------------
def _normalize_noise(noise: np.ndarray) -> np.ndarray:
    """Recentre et normalise une carte de bruit pour une intensité stable."""
    n = noise.astype(np.float32)
    n = n - float(n.mean())
    std = float(n.std())
    if std < 1e-6:
        return np.zeros_like(n, dtype=np.float32)
    return (n / std).astype(np.float32)


def _resize_map(map_array: np.ndarray, width: int, height: int, mode: str = "bilinear") -> np.ndarray:
    """Redimensionne une carte float32 mono vers la taille image en conservant [-/+]."""
    from PIL import Image

    src = map_array.astype(np.float32)
    mn = float(src.min())
    mx = float(src.max())
    if mx - mn < 1e-8:
        return np.zeros((height, width), dtype=np.float32)

    resampling_obj = getattr(Image, "Resampling", Image)
    resampling = getattr(resampling_obj, "NEAREST" if mode == "nearest" else "BILINEAR")
    # Mode F keeps the map in float32; an 8-bit image here quantized the grain.
    pil = Image.fromarray(src).resize((width, height), resampling)
    return np.array(pil, dtype=np.float32)


def _resize_rgb_map(map_array: np.ndarray, width: int, height: int, mode: str = "bilinear") -> np.ndarray:
    """Redimensionne une carte HxWxC float32 canal par canal."""
    if map_array.ndim == 2:
        return _resize_map(map_array, width, height, mode)
    channels = [_resize_map(map_array[..., c], width, height, mode) for c in range(map_array.shape[-1])]
    return np.stack(channels, axis=-1).astype(np.float32)


def _soften_noise(noise: np.ndarray, radius: float) -> np.ndarray:
    """Floute légèrement le bruit pour simuler une granulation moins numérique."""
    if radius <= 0.0:
        return noise.astype(np.float32)

    n = noise.astype(np.float32)
    if n.ndim == 2:
        n = n[..., np.newaxis]

    out = _gauss_blur_f32(n, float(radius))
    out[..., (n.max(axis=(0, 1)) - n.min(axis=(0, 1))) < 1e-8] = 0.0
    if noise.ndim == 2:
        out = out[..., 0]
    return _normalize_noise(out)


def _box_downsample_rgb(img: np.ndarray, width: int, height: int) -> np.ndarray:
    """Downsample RGB via PIL pour générer un grain poisson à une échelle donnée."""
    from PIL import Image

    resampling = getattr(getattr(Image, "Resampling", Image), "BILINEAR")
    planes = [Image.fromarray(img[:, :, c].astype(np.float32)).resize((width, height), resampling) for c in range(3)]
    return np.stack([np.array(plane, dtype=np.float32) for plane in planes], axis=-1)


# Grain types that draw one independent value per cell. _normalize_noise gives every one zero mean and
# unit deviation, so `grain_amount` means the same for all and only the shape of the noise differs.
_IID_SAMPLERS = {
    "gaussian": lambda rng, shape: rng.normal(0.0, 1.0, shape),
    "uniform": lambda rng, shape: rng.uniform(-1.0, 1.0, shape),
    "laplacian": lambda rng, shape: rng.laplace(0.0, 1.0, shape),
}


def _generate_iid_grain(height: int, width: int, channels: int, size: float, rng, sampler) -> np.ndarray:
    low_h = max(1, int(round(height / max(1.0, size))))
    low_w = max(1, int(round(width / max(1.0, size))))
    noise = sampler(rng, (low_h, low_w, channels)).astype(np.float32)
    # The grid decides the resize, not only `size`: a size just above 1 already draws a smaller grid,
    # which did not fit the image. Keep the size test too: above it a grid of the image's own size is
    # still resized, which zeroes a channel of one value (a 1x1 image).
    if size > 1.05 or (low_h, low_w) != (height, width):
        noise = _resize_rgb_map(noise, width, height, mode="nearest")
    return _normalize_noise(noise)


def _generate_poisson_grain(img: np.ndarray, size: float, rng) -> np.ndarray:
    height, width = img.shape[:2]
    if size <= 1.05:
        target = img[:, :, :3].astype(np.float32)
        low_h, low_w = height, width
    else:
        low_h = max(1, int(round(height / max(1.0, size))))
        low_w = max(1, int(round(width / max(1.0, size))))
        target = _box_downsample_rgb(img, low_w, low_h)

    scaled = np.clip(np.round(target * 255.0), 0, 255).astype(np.float32)
    poisson = rng.poisson(scaled).astype(np.float32)
    noise = (poisson - scaled) / 255.0 * 16.0
    if low_h != height or low_w != width:
        noise = _resize_rgb_map(noise, width, height, mode="nearest")
    return _normalize_noise(noise)


def _generate_perlin_like_grain(height: int, width: int, size: float, rng) -> np.ndarray:
    """Bruit fractal doux, proche du comportement Perlin sans dépendance externe."""
    total = np.zeros((height, width), dtype=np.float32)
    amplitude = 1.0
    max_amplitude = 0.0

    # Plus grain_size est élevé, plus la structure est large/coarse.
    base_h = max(2, int(round(height / max(8.0, size * 12.0))))
    base_w = max(2, int(round(width / max(8.0, size * 12.0))))

    for octave in range(4):
        oh = max(2, int(base_h * (2 ** octave)))
        ow = max(2, int(base_w * (2 ** octave)))
        coarse = rng.random((oh, ow)).astype(np.float32)
        up = _resize_map(coarse, width, height, mode="bilinear")
        total += up * amplitude
        max_amplitude += amplitude
        amplitude *= 0.5

    if max_amplitude > 0:
        total /= max_amplitude
    return _normalize_noise(total * 2.0 - 1.0)


def grain_noise_map(frame: np.ndarray, grain_type: str, size: float, softness: float, seed: int,
                    frame_index: int) -> np.ndarray:
    """The `Legacy` noise of one frame, HxWx3 float32 of zero mean and unit deviation.

    `frame` is the HxWx3 image; only poisson reads its values, the other types only its size.
    `frame_index` is the frame's place in the whole batch, or 0 for every frame when `Static`.
    """
    # Frame 0 must stay on default_rng(seed): single images and first frames reproduce saved
    # workflows. A later frame's stream must depend on its index, or video grain freezes; seed + index
    # would repeat another seed's grain, SeedSequence does not.
    if frame_index == 0:
        rng = np.random.default_rng(seed)
    else:
        rng = np.random.default_rng(np.random.SeedSequence([seed, frame_index]))
    height, width = frame.shape[:2]

    if grain_type in _IID_SAMPLERS:
        grain = _generate_iid_grain(height, width, 3, size, rng, _IID_SAMPLERS[grain_type])
    elif grain_type == "poisson":
        grain = _generate_poisson_grain(frame, size, rng)
    else:
        perlin = _generate_perlin_like_grain(height, width, size, rng)
        grain = np.repeat(perlin[..., np.newaxis], 3, axis=-1)

    if softness > 0.0:
        grain = _soften_noise(grain, softness)
    return grain


# --- END OF FILE color_fx_common.py ---
