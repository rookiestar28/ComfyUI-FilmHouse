# --- START OF FILE color_fx_common.py ---
#
# Film Grain, the one Color FX still in NumPy, and the registry of NumPy effects. The other nine are
# in color_fx_torch.py.
#
# Each effect in FX_REGISTRY is `fn(img: np.ndarray, params: dict) -> np.ndarray`: `img` is float32
# HxWx3 in [0, 1], the result has the same shape, and the caller clips it to [0, 1]. The node layer
# (Orion4D_FXMax.py) calls it once per batch item. An effect named in FRAME_AWARE_FX also takes
# `frame_index`, the item's index in the whole batch.

import numpy as np

# ---------------------------------------------------------------------------
# Effect registry
# ---------------------------------------------------------------------------
# The effect contract is described at the top of this file.
FX_REGISTRY: dict = {}
FRAME_AWARE_FX = frozenset({"film_grain"})
# The Film Grain `grain_type` choices; the APP's list is GRAIN_TYPES in web/fxmax_ui_core.js.
GRAIN_TYPES = ("gaussian", "poisson", "perlin", "uniform", "laplacian")


def register_fx(type_name: str):
    """Décorateur pour enregistrer une fonction d'effet."""
    def decorator(fn):
        FX_REGISTRY[type_name] = fn
        return fn
    return decorator


# ---------------------------------------------------------------------------
# Float helpers (CSS Filters, Curves, Film Grain noise maps and halation)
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
# FX 10 : Film Grain / Photo Film Simulation
# ---------------------------------------------------------------------------
def _clamp_float(value, fallback: float, min_value: float, max_value: float) -> float:
    try:
        value = float(value)
    except Exception:
        value = float(fallback)
    return max(min_value, min(max_value, value))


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
    if size > 1.05:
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


def _apply_halation_np(img: np.ndarray, strength: float) -> np.ndarray:
    if strength <= 0.0 or img.shape[-1] < 3:
        return img

    height, width = img.shape[:2]
    luma = (0.2126 * img[:, :, 0] + 0.7152 * img[:, :, 1] + 0.0722 * img[:, :, 2]).astype(np.float32)
    highlights = np.clip((luma - 0.72) * 4.0, 0.0, 1.0)
    red_glow = (img[:, :, 0] * highlights).astype(np.float32)

    radius = max(1.0, float(strength) * max(width, height) / 45.0)
    glow = _gauss_blur_f32(np.clip(red_glow, 0.0, 1.0), radius)

    out = img.copy()
    out[:, :, 0] = out[:, :, 0] + glow * strength
    out[:, :, 1] = out[:, :, 1] + glow * strength * 0.08
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def _apply_vignette_np(img: np.ndarray, strength: float) -> np.ndarray:
    if strength <= 0.0:
        return img
    height, width = img.shape[:2]
    y = np.linspace(-1.0, 1.0, height, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, width, dtype=np.float32)[None, :]
    dist = np.sqrt(x * x + y * y)
    mask = 1.0 - strength * np.clip(dist, 0.0, 1.0)
    return np.clip(img * mask[..., np.newaxis], 0.0, 1.0).astype(np.float32)


def _shift_channel_edge(channel: np.ndarray, shift_y: int, shift_x: int = 0) -> np.ndarray:
    """Décale un canal sans wrap-around, avec remplissage par bord."""
    h, w = channel.shape
    padded = np.pad(channel, ((abs(shift_y), abs(shift_y)), (abs(shift_x), abs(shift_x))), mode="edge")
    y0 = abs(shift_y) - shift_y
    x0 = abs(shift_x) - shift_x
    return padded[y0:y0 + h, x0:x0 + w]


def _apply_chromatic_aberration_np(img: np.ndarray, strength: float) -> np.ndarray:
    if strength <= 0.0 or img.shape[-1] < 3:
        return img
    shift = max(1, int(round(strength * 2.5)))
    out = img.copy()
    out[:, :, 0] = _shift_channel_edge(img[:, :, 0], -shift, shift // 2)
    out[:, :, 2] = _shift_channel_edge(img[:, :, 2], shift, -(shift // 2))
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def _bilinear_sample(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x = np.clip(x, 0.0, w - 1.0)
    y = np.clip(y, 0.0, h - 1.0)

    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.clip(x0 + 1, 0, w - 1)
    y1 = np.clip(y0 + 1, 0, h - 1)

    wx = (x - x0).astype(np.float32)
    wy = (y - y0).astype(np.float32)

    ia = img[y0, x0]
    ib = img[y0, x1]
    ic = img[y1, x0]
    id_ = img[y1, x1]

    wa = ((1.0 - wx) * (1.0 - wy))[..., np.newaxis]
    wb = (wx * (1.0 - wy))[..., np.newaxis]
    wc = ((1.0 - wx) * wy)[..., np.newaxis]
    wd = (wx * wy)[..., np.newaxis]
    return (ia * wa + ib * wb + ic * wc + id_ * wd).astype(np.float32)


def _apply_lens_distortion_np(img: np.ndarray, strength: float) -> np.ndarray:
    if abs(strength) <= 1e-8:
        return img

    height, width = img.shape[:2]
    yy, xx = np.meshgrid(
        np.linspace(-1.0, 1.0, height, dtype=np.float32),
        np.linspace(-1.0, 1.0, width, dtype=np.float32),
        indexing="ij",
    )
    radius2 = xx * xx + yy * yy

    # Même orientation que le node de référence : négatif = barillet, positif = coussinet.
    k = -float(strength)
    factor = 1.0 + k * radius2
    src_xn = xx * factor
    src_yn = yy * factor

    src_x = (src_xn + 1.0) * 0.5 * (width - 1)
    src_y = (src_yn + 1.0) * 0.5 * (height - 1)
    return np.clip(_bilinear_sample(img, src_x, src_y), 0.0, 1.0).astype(np.float32)


@register_fx("film_grain")
def _apply_film_grain(img: np.ndarray, params: dict, frame_index: int = 0) -> np.ndarray:
    """Simulation de pellicule photo : grain, halation, vignette, aberration RGB et distorsion.

    Paramètres hérités/conservés :
      grain_amount, grain_size, grain_softness, grain_monochrome, grain_chroma,
      grain_shadow_boost, grain_highlight_protect, grain_seed.

    Paramètres ajoutés depuis le node AdvancedPhotoGrain :
      grain_type: one of GRAIN_TYPES
      saturation_mix: 0 = grain N&B, 1 = grain couleur
      adaptive_grain, halation_strength, vignette_strength,
      chromatic_aberration, lens_distortion.
    """
    original = img[:, :, :3].astype(np.float32)
    result = original.copy()

    amount = _clamp_float(params.get("grain_amount", 0.18), 0.18, 0.0, 1.0)
    grain_type = str(params.get("grain_type", "poisson") or "poisson").lower()
    # An unknown type renders as poisson without a warning. An older install therefore renders a
    # workflow that names a newer type as poisson.
    if grain_type not in GRAIN_TYPES:
        grain_type = "poisson"

    size = _clamp_float(params.get("grain_size", 1.5), 1.5, 0.5, 16.0)
    softness = _clamp_float(params.get("grain_softness", 0.20), 0.20, 0.0, 3.0)
    seed = int(float(params.get("grain_seed", 0.0))) % 1000000

    # Compatibilité avec la première version du node : grain_monochrome + grain_chroma.
    monochrome = bool(params.get("grain_monochrome", False))
    saturation_mix = _clamp_float(params.get("saturation_mix", params.get("grain_chroma", 0.22)), 0.22, 0.0, 1.0)
    if monochrome:
        saturation_mix = 0.0

    shadow_boost = _clamp_float(params.get("grain_shadow_boost", 0.65), 0.65, 0.0, 2.0)
    highlight_protect = _clamp_float(params.get("grain_highlight_protect", 0.45), 0.45, 0.0, 1.0)
    adaptive_grain = _clamp_float(params.get("adaptive_grain", 0.30), 0.30, 0.0, 2.0)

    # Frame 0, and every frame when Static, must stay on default_rng(seed): single images and first
    # frames reproduce saved workflows. A later frame's stream must depend on its index, or video
    # grain freezes; seed + index would repeat another seed's grain, SeedSequence does not.
    if frame_index == 0 or params.get("grain_motion") == "Static":
        rng = np.random.default_rng(seed)
    else:
        rng = np.random.default_rng(np.random.SeedSequence([seed, frame_index]))
    height, width = original.shape[:2]

    if amount > 1e-8:
        if grain_type in _IID_SAMPLERS:
            grain = _generate_iid_grain(height, width, 3, size, rng, _IID_SAMPLERS[grain_type])
        elif grain_type == "poisson":
            grain = _generate_poisson_grain(result, size, rng)
        else:
            perlin = _generate_perlin_like_grain(height, width, size, rng)
            grain = np.repeat(perlin[..., np.newaxis], 3, axis=-1)

        if softness > 0.0:
            grain = _soften_noise(grain, softness)

        gray = grain[:, :, 1:2]
        grain = saturation_mix * grain + (1.0 - saturation_mix) * gray

        luma = (0.2126 * result[:, :, 0] + 0.7152 * result[:, :, 1] + 0.0722 * result[:, :, 2]).astype(np.float32)
        response = (1.0 + shadow_boost * (1.0 - luma)) * (1.0 - highlight_protect * luma)
        if adaptive_grain > 0.0:
            response *= (1.0 + adaptive_grain * ((1.0 - luma) ** 2.0) * 2.5)
        response = np.clip(response, 0.05, 4.0).astype(np.float32)

        # Échelle volontairement proche du node de référence tout en restant douce pour une APP FX.
        result = np.clip(result + grain * (amount * 0.18) * response[..., np.newaxis], 0.0, 1.0)

    halation_strength = _clamp_float(params.get("halation_strength", 0.0), 0.0, 0.0, 1.0)
    lens_distortion = _clamp_float(params.get("lens_distortion", 0.0), 0.0, -0.5, 0.5)
    vignette_strength = _clamp_float(params.get("vignette_strength", 0.0), 0.0, 0.0, 1.0)
    chromatic_aberration = _clamp_float(params.get("chromatic_aberration", 0.0), 0.0, 0.0, 5.0)

    if halation_strength > 0.0:
        result = _apply_halation_np(result, halation_strength)
    if abs(lens_distortion) > 1e-8:
        result = _apply_lens_distortion_np(result, lens_distortion)
    if vignette_strength > 0.0:
        result = _apply_vignette_np(result, vignette_strength)
    if chromatic_aberration > 0.0:
        result = _apply_chromatic_aberration_np(result, chromatic_aberration)

    return np.clip(result, 0.0, 1.0).astype(np.float32)


# --- END OF FILE color_fx_common.py ---
