// The APP's preview math: a mirror of the Python render path. No DOM, no ComfyUI and no side effects at
// import: the backend also loads this file on its own, and Node runs it in the tests.
// Images are {data, width, height} with 8-bit RGBA bytes, the layout of ImageData.
//
// Guard: this mirrors utils.py, color_fx_torch.py and the sharpness functions of Orion4D_FXMax.py.
// Change both together: tests/js/preview_parity.test.mjs holds the 15 deterministic types to a maximum
// of 2/255 and a mean of 0.25/255 against the Python output. Values stay floats in [0, 1] until the one
// rounding at the end; rounding between steps breaks that bound. Film Grain has its own noise and stays
// an approximation.
import { clamp, filmPreviewNoise, normalizeSettings } from "./fxmax_ui_core.js";

const EPS = 1e-6;
// The settings measured in pixels of the render; a preview of another size scales them.
const PIXEL_SETTINGS = [
  "texture_radius", "clarity_radius", "sharpen_radius", "smart_radius", "highpass_radius", "mask_blur", "blur",
  "grain_size", "chromatic_aberration",
];
const LUT_SIZE = 65536;

const pixels = (data, width, height) => ({ data, width, height });
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const toByte = (v) => Math.floor(clamp01(v) * 255 + 0.5);

// ------------------------------------------------------------------------------------- planes
// A frame is three planes [r, g, b], each a Float32Array of width * height values.

function toPlanes(image) {
  const n = image.width * image.height;
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) planes[c][i] = image.data[i * 4 + c] / 255;
  }
  return planes;
}

function toImage(planes, width, height, alphaSource) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = toByte(planes[c][i]);
    out[i * 4 + 3] = alphaSource[i * 4 + 3];
  }
  return pixels(out, width, height);
}

function mapPlane(a, fn) {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = fn(a[i], i);
  return out;
}

// fn(r, g, b, i, set) over every pixel; `set` writes that pixel of the result.
function mapPixels([r, g, b], fn) {
  const R = new Float32Array(r.length), G = new Float32Array(r.length), B = new Float32Array(r.length);
  let i = 0;
  const set = (x, y, z) => { R[i] = x; G[i] = y; B[i] = z; };
  for (; i < r.length; i++) fn(r[i], g[i], b[i], i, set);
  return [R, G, B];
}

const clampPlanes = (planes) => planes.map((p) => mapPlane(p, clamp01));

// ------------------------------------------------------------------------- filters (utils.py)

// utils.reflect_pad: the mirror repeats with period 2n - 2, for any pad size.
export function reflectIndex(i, n) {
  if (n === 1) return 0;
  const period = 2 * n - 2;
  const at = ((i % period) + period) % period;
  return at >= n ? period - at : at;
}

const edgeIndex = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);

// The centre and one side of a normalized Gaussian cut at `truncate` sigma.
function gaussianHalf(sigma, truncate) {
  const radius = Math.floor(truncate * sigma + 0.5);
  const half = new Float64Array(radius + 1);
  let sum = 0;
  for (let d = 0; d <= radius; d++) {
    half[d] = Math.exp(-(d * d) / (2 * sigma * sigma));
    sum += d ? 2 * half[d] : half[d];
  }
  return half.map((v) => v / sum);
}

// A symmetric separable filter; `half[d]` weighs the two pixels d steps away.
function filterPlane(src, w, h, half, index) {
  const radius = half.length - 1;
  const columns = new Float32Array(src.length);
  const row = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const at = y * w;
    for (let x = 0; x < w; x++) row[x] = half[0] * src[at + x];
    for (let d = 1; d <= radius; d++) {
      const above = index(y - d, h) * w, below = index(y + d, h) * w, weight = half[d];
      for (let x = 0; x < w; x++) row[x] += weight * (src[above + x] + src[below + x]);
    }
    columns.set(row, at);
  }
  const out = new Float32Array(src.length);
  const line = new Float64Array(w + 2 * radius);
  for (let y = 0; y < h; y++) {
    const at = y * w;
    for (let x = -radius; x < w + radius; x++) line[x + radius] = columns[at + index(x, w)];
    for (let x = 0; x < w; x++) {
      const middle = x + radius;
      let sum = half[0] * line[middle];
      for (let d = 1; d <= radius; d++) sum += half[d] * (line[middle - d] + line[middle + d]);
      out[at + x] = sum;
    }
  }
  return out;
}

// utils.gaussian_blur with get_sigma_from_radius: reflect padding, cut at 3 sigma.
export function gaussianBlur(src, w, h, radius) {
  if (radius <= 0) return src;
  return filterPlane(src, w, h, gaussianHalf(Math.max(0.15, radius * 0.5 + 0.25), 3), reflectIndex);
}

// utils.box_mean (`size` odd), as running sums: the cost does not grow with the size.
export function boxMean(src, w, h, size) {
  const half = (size - 1) / 2;
  const columns = new Float64Array(src.length);
  const sum = new Float64Array(w);
  for (let d = -half; d <= half; d++) {
    const at = reflectIndex(d, h) * w;
    for (let x = 0; x < w; x++) sum[x] += src[at + x];
  }
  for (let y = 0; y < h; y++) {
    columns.set(sum, y * w);
    const add = reflectIndex(y + half + 1, h) * w, drop = reflectIndex(y - half, h) * w;
    for (let x = 0; x < w; x++) sum[x] += src[add + x] - src[drop + x];
  }
  const out = new Float32Array(src.length);
  const line = new Float64Array(w + 2 * half + 1);
  for (let y = 0; y < h; y++) {
    const at = y * w;
    for (let x = -half; x <= w + half; x++) line[x + half] = columns[at + reflectIndex(x, w)];
    let total = 0;
    for (let d = 0; d < size; d++) total += line[d];
    for (let x = 0; x < w; x++) {
      out[at + x] = total / (size * size);
      total += line[x + size] - line[x];
    }
  }
  return out;
}

const lumaPlane = ([r, g, b]) => mapPlane(r, (v, i) => 0.2126 * v + 0.7152 * g[i] + 0.0722 * b[i]);

// _apply_luma_detail and utils.luma_to_rgb: the luma moves, the chroma follows by one factor.
function lumaDetail(rgb, luma, detail, amount) {
  const scale = mapPlane(luma, (l, i) => (clamp01(l + amount * detail[i]) + EPS) / (l + EPS));
  return rgb.map((p) => mapPlane(p, (v, i) => clamp01(v * scale[i])));
}

// ---------------------------------------------------------------- sharpness (Orion4D_FXMax.py)

// _texture
function texture(rgb, w, h, radius, strength, lumaOnly) {
  if (Math.abs(strength) < 1e-6) return rgb;
  if (lumaOnly) {
    const luma = lumaPlane(rgb);
    // The blur is linear: the luma of the blurred image is the blurred luma.
    const low = gaussianBlur(luma, w, h, radius);
    return lumaDetail(rgb, luma, mapPlane(luma, (l, i) => l - low[i]), strength);
  }
  return rgb.map((p) => {
    const low = gaussianBlur(p, w, h, radius);
    return mapPlane(p, (v, i) => clamp01(v + strength * (v - low[i])));
  });
}

// utils.midtone_mask
function midtoneMask(luma, softness) {
  const s = Math.max(1e-6, Math.min(0.5, softness));
  return mapPlane(luma, (l) => {
    if (l > 0.5 + s || l < 0.5 - s) return 0;
    return (clamp(Math.cos(((l - 0.5) * Math.PI) / (2 * s)), -1, 1) + 1) / 2;
  });
}

// _clarity
function clarity(rgb, w, h, radius, strength, softness, lumaOnly) {
  if (Math.abs(strength) < 1e-6) return rgb;
  const luma = lumaPlane(rgb);
  const mask = midtoneMask(luma, softness);
  if (lumaOnly) {
    const low = gaussianBlur(luma, w, h, radius);
    return lumaDetail(rgb, luma, mapPlane(luma, (l, i) => (l - low[i]) * mask[i]), strength);
  }
  return rgb.map((p) => {
    const low = gaussianBlur(p, w, h, radius);
    return mapPlane(p, (v, i) => clamp01(v + strength * ((v - low[i]) * mask[i])));
  });
}

// _unsharp
function unsharp(rgb, w, h, radius, amount, threshold, lumaOnly) {
  if (amount <= 0) return rgb;
  const gate = (d) => (threshold > 0 && !(Math.abs(d) > threshold) ? 0 : d);
  if (lumaOnly) {
    const luma = lumaPlane(rgb);
    const low = gaussianBlur(luma, w, h, radius);
    return lumaDetail(rgb, luma, mapPlane(luma, (l, i) => gate(l - low[i])), amount);
  }
  return rgb.map((p) => {
    const low = gaussianBlur(p, w, h, radius);
    return mapPlane(p, (v, i) => clamp01(v + amount * gate(v - low[i])));
  });
}

// utils.guided_smooth on a luma plane. Python rounds halves to even and then forces an odd size, which
// ends at the same size as rounding halves up.
function guidedSmooth(luma, w, h, radius, eps) {
  let size = Math.max(1, Math.floor(radius + 0.5));
  if (size % 2 === 0) size += 1;
  const mean = boxMean(luma, w, h, size);
  const square = boxMean(mapPlane(luma, (l) => l * l), w, h, size);
  const a = mapPlane(mean, (m, i) => {
    const variance = square[i] - m * m;
    return variance / (variance + eps);
  });
  const meanA = boxMean(a, w, h, size);
  const meanB = boxMean(mapPlane(mean, (m, i) => (1 - a[i]) * m), w, h, size);
  return mapPlane(luma, (l, i) => meanA[i] * l + meanB[i]);
}

// _smart
function smartSharpen(rgb, w, h, s) {
  if (s.smart_amount <= 0) return rgb;
  const luma = lumaPlane(rgb);
  const smooth = guidedSmooth(luma, w, h, Math.max(1, s.smart_radius * 2), 1e-3);
  const power = Math.max(0.01, 1 - s.reduce_noise);
  const detail = mapPlane(luma, (l, i) => {
    let d = l - smooth[i];
    if (s.reduce_noise > 0) d *= Math.pow(Math.abs(d) / (Math.abs(d) + 0.03), power);
    return d * (1 - s.fade_shadows * clamp01(1 - l)) * (1 - s.fade_highlights * clamp01(l));
  });
  return lumaDetail(rgb, luma, detail, s.smart_amount);
}

// _high_pass, with utils.blend_overlay, blend_soft_light and apply_opacity
function highPass(rgb, w, h, s, lumaOnly) {
  const amount = s.highpass_amount, opacity = s.highpass_opacity, radius = s.highpass_radius;
  if (amount <= 0 || opacity <= 0) return rgb;
  const layerOf = (value, low) => mapPlane(value, (v, i) => clamp01(0.5 + amount * (v - low[i])));
  let shared = null;
  if (lumaOnly) {
    const luma = lumaPlane(rgb);
    shared = layerOf(luma, gaussianBlur(luma, w, h, radius));
  }
  const blend = s.highpass_blend === "Overlay"
    ? (base, top) => (base <= 0.5 ? 2 * base * top : 1 - 2 * (1 - base) * (1 - top))
    : (base, top) => (1 - 2 * top) * base * base + 2 * top * base;
  return rgb.map((p) => {
    const layer = shared ?? layerOf(p, gaussianBlur(p, w, h, radius));
    return mapPlane(p, (v, i) => clamp01(v * (1 - opacity) + clamp01(blend(v, layer[i])) * opacity));
  });
}

// apply_settings_for_type
function sharpness(rgb, w, h, s, nodeType) {
  const lumaOnly = s.mode_color === "Luma";
  if (nodeType === "texture") return texture(rgb, w, h, s.texture_radius, s.texture_strength, lumaOnly);
  if (nodeType === "clarity") {
    return clarity(rgb, w, h, s.clarity_radius, s.clarity_strength, s.midtone_softness, lumaOnly);
  }
  if (nodeType === "smart_sharpen") return smartSharpen(rgb, w, h, s);
  if (nodeType === "unsharp_mask") {
    return unsharp(rgb, w, h, s.sharpen_radius, s.sharpen_amount, s.threshold, lumaOnly);
  }
  if (nodeType === "high_pass") return highPass(rgb, w, h, s, lumaOnly);

  const pipeline = s.pipeline;
  let effect = rgb;
  if (["Balanced", "Texture + Clarity", "Maximum Stack"].includes(pipeline)) {
    effect = texture(effect, w, h, s.texture_radius, s.texture_strength, lumaOnly);
    effect = clarity(effect, w, h, s.clarity_radius, s.clarity_strength, s.midtone_softness, lumaOnly);
  }
  if (["Balanced", "USM Only", "Maximum Stack"].includes(pipeline)) {
    effect = unsharp(effect, w, h, s.sharpen_radius, s.sharpen_amount, s.threshold, lumaOnly);
  }
  if (["Balanced", "Smart Only", "Maximum Stack"].includes(pipeline)) effect = smartSharpen(effect, w, h, s);
  if (["HighPass Only", "Maximum Stack"].includes(pipeline) || (pipeline === "Balanced" && s.highpass_amount > 0)) {
    effect = highPass(effect, w, h, s, lumaOnly);
  }
  return effect;
}

// ---------------------------------------------------------------- color (color_fx_torch.py)

const luma601 = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const luma709 = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// _keep_luma: the factor that gives (r, g, b) the luma of the original pixel.
function lumaRatio(luma, original, r, g, b, floor) {
  const now = luma(r, g, b);
  return now > floor ? original / now : 1;
}

// _channel_mixer
function channelMixer(rgb, s) {
  const red = s.red_source / 100, green = s.green_source / 100, blue = s.blue_source / 100;
  const output = ["Red", "Green", "Blue"].indexOf(s.output_channel);
  return mapPixels(rgb, (r, g, b, i, set) => {
    const mixed = clamp01(r * red + g * green + b * blue + s.constant / 100);
    let x = r, y = g, z = b;
    if (s.monochrome) x = y = z = mixed;
    else if (output === 1) y = mixed;
    else if (output === 2) z = mixed;
    else x = mixed;
    const keep = s.preserve_luminosity && !s.monochrome ? lumaRatio(luma601, luma601(r, g, b), x, y, z, 1e-3) : 1;
    set(x * keep, y * keep, z * keep);
  });
}

// _frame_mean of the 601 luma
function meanLuma([r, g, b]) {
  let sum = 0;
  for (let i = 0; i < r.length; i++) sum += Math.fround(luma601(r[i], g[i], b[i]));
  return Math.fround(sum / r.length);
}

// _css_filters
function cssFilters(rgb, w, h, s) {
  let out = clampPlanes(rgb);
  if (s.blur > 0 && Math.floor(4 * s.blur + 0.5) >= 1) {
    const half = gaussianHalf(s.blur, 4);
    // _gauss_blur replicates the edges; the Gaussian of utils reflects them.
    out = out.map((p) => filterPlane(p, w, h, half, edgeIndex));
  }
  const each = (fn) => { out = out.map((p) => mapPlane(p, fn)); };
  const perPixel = (fn) => { out = mapPixels(out, fn); };
  if (Math.abs(s.brightness - 100) > 0.01) each((v) => clamp01(v * (s.brightness / 100)));
  if (Math.abs(s.contrast - 100) > 0.01) {
    const mean = meanLuma(out);
    each((v) => clamp01(mean + (v - mean) * (s.contrast / 100)));
  }
  if (Math.abs(s.saturate - 100) > 0.01) {
    const amount = s.saturate / 100;
    perPixel((r, g, b, i, set) => {
      const gray = luma601(r, g, b);
      set(clamp01(gray + (r - gray) * amount), clamp01(gray + (g - gray) * amount), clamp01(gray + (b - gray) * amount));
    });
  }
  if (s.grayscale > 0) {
    const a = s.grayscale / 100;
    perPixel((r, g, b, i, set) => {
      const gray = luma601(r, g, b) * a;
      set(r * (1 - a) + gray, g * (1 - a) + gray, b * (1 - a) + gray);
    });
  }
  if (s.sepia > 0) {
    const a = s.sepia / 100;
    perPixel((r, g, b, i, set) => {
      set(
        r * (1 - a) + clamp01(r * 0.393 + g * 0.769 + b * 0.189) * a,
        g * (1 - a) + clamp01(r * 0.349 + g * 0.686 + b * 0.168) * a,
        b * (1 - a) + clamp01(r * 0.272 + g * 0.534 + b * 0.131) * a,
      );
    });
  }
  if (Math.abs(s.hue_rotate) > 0.01) {
    const cos = Math.cos((s.hue_rotate * Math.PI) / 180), sin = Math.sin((s.hue_rotate * Math.PI) / 180);
    const rows = [
      [0.213 + 0.787 * cos - 0.213 * sin, 0.715 - 0.715 * cos - 0.715 * sin, 0.072 - 0.072 * cos + 0.928 * sin],
      [0.213 - 0.213 * cos + 0.143 * sin, 0.715 + 0.285 * cos + 0.140 * sin, 0.072 - 0.072 * cos - 0.283 * sin],
      [0.213 - 0.213 * cos - 0.787 * sin, 0.715 - 0.715 * cos + 0.715 * sin, 0.072 + 0.928 * cos + 0.072 * sin],
    ];
    const row = ([x, y, z], r, g, b) => clamp01(r * x + g * y + b * z);
    perPixel((r, g, b, i, set) => set(row(rows[0], r, g, b), row(rows[1], r, g, b), row(rows[2], r, g, b)));
  }
  if (s.invert > 0) {
    const a = s.invert / 100;
    each((v) => v * (1 - a) + (1 - v) * a);
  }
  return out;
}

// _rgb_to_hsv: hue in degrees, saturation, value.
function rgbToHsv(r, g, b) {
  const high = Math.max(r, g, b);
  const delta = high - Math.min(r, g, b);
  const saturation = high > 1e-8 ? delta / Math.max(high, 1e-8) : 0;
  let hue = 0;
  if (delta > 1e-8) {
    const rc = (high - r) / delta, gc = (high - g) / delta, bc = (high - b) / delta;
    hue = r === high ? bc - gc : g === high ? 2 + rc - bc : 4 + gc - rc;
  }
  const turn = hue / 6;
  return [(turn - Math.floor(turn)) * 360, saturation, high];
}

// _hsv_to_rgb
function hsvToRgb(hue, saturation, value) {
  const sector = hue / 60;
  const whole = Math.floor(sector);
  const f = sector - whole;
  const p = value * (1 - saturation);
  const q = value * (1 - saturation * f);
  const t = value * (1 - saturation * (1 - f));
  switch (((whole % 6) + 6) % 6) {
    case 0: return [value, t, p];
    case 1: return [q, value, p];
    case 2: return [p, value, t];
    case 3: return [p, q, value];
    case 4: return [t, p, value];
    default: return [value, p, q];
  }
}

const wrap360 = (v) => ((v % 360) + 360) % 360;

// _hue_distance
function hueDistance(hue, center) {
  const distance = Math.abs(hue - center) % 360;
  return Math.min(distance, 360 - distance);
}

const HUE_FAMILIES = { Reds: 0, Yellows: 60, Greens: 120, Cyans: 180, Blues: 240, Magentas: 300 };
const HUE_FAMILY_SIGMA = 30;

// _hsl
function hsl(rgb, s) {
  if (s.colorize) {
    const hue = wrap360(s.colorize_hue), saturation = s.colorize_saturation / 100, light = s.lightness / 100;
    const lift = (v) => clamp01(light > 0 ? v + (1 - v) * light : light < 0 ? v + v * light : v);
    return mapPixels(rgb, (r, g, b, i, set) => {
      const [x, y, z] = hsvToRgb(hue, saturation, luma601(r, g, b));
      set(lift(x), lift(y), lift(z));
    });
  }
  const center = HUE_FAMILIES[s.target];
  const saturationFactor = s.saturation / 100, lightnessFactor = s.lightness / 100;
  return mapPixels(rgb, (r, g, b, i, set) => {
    const [h, sat, value] = rgbToHsv(r, g, b);
    let mask = 1;
    if (center !== undefined) {
      const distance = hueDistance(h, center);
      mask = Math.exp(-(distance * distance) / (2 * HUE_FAMILY_SIGMA ** 2)) * sat;
    }
    let [x, y, z] = hsvToRgb(wrap360(h + s.hue * mask), sat, value);
    if (Math.abs(saturationFactor) > 1e-6) {
      // One formula serves both signs of the render's two branches.
      const gray = luma601(x, y, z), amount = mask * saturationFactor;
      x = clamp01(x + (x - gray) * amount);
      y = clamp01(y + (y - gray) * amount);
      z = clamp01(z + (z - gray) * amount);
    }
    if (Math.abs(lightnessFactor) > 1e-6) {
      const amount = mask * lightnessFactor;
      const lift = (v) => clamp01(lightnessFactor > 0 ? v + (1 - v) * amount : v + v * amount);
      x = lift(x);
      y = lift(y);
      z = lift(z);
    }
    set(x, y, z);
  });
}

// _color_balance
function colorBalance(rgb, s) {
  const cr = s.cyan_red / 100, mg = s.magenta_green / 100, yb = s.yellow_blue / 100;
  return mapPixels(rgb, (r, g, b, i, set) => {
    const luma = luma601(r, g, b);
    let mask;
    if (s.adjust_type === "shadows") mask = clamp01(1 - luma / 0.33);
    else if (s.adjust_type === "highlights") mask = clamp01((luma - 0.67) / 0.33);
    else mask = clamp01(1 - Math.abs(luma - 0.5) / 0.17);
    const x = r + cr * mask - mg * 0.5 * mask - yb * 0.5 * mask;
    const y = g - cr * 0.5 * mask + mg * mask - yb * 0.5 * mask;
    const z = b - cr * 0.5 * mask - mg * 0.5 * mask + yb * mask;
    const keep = s.preserve_luminosity ? lumaRatio(luma601, luma, x, y, z, 1e-3) : 1;
    set(x * keep, y * keep, z * keep);
  });
}

// _color_hex and _hex_to_rgb: anything but #RRGGBB is the default color.
function tintOf(value) {
  let hex = String(value || "#EC8A3C").trim().toUpperCase();
  if (!hex.startsWith("#")) hex = `#${hex}`;
  if (!/^#[0-9A-F]{6}$/.test(hex)) hex = "#EC8A3C";
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
}

// _photo_filter
function photoFilter(rgb, s) {
  const d = s.density / 100;
  const [tr, tg, tb] = tintOf(s.color_hex);
  return mapPixels(rgb, (r, g, b, i, set) => {
    const x = r * (1 - d) + r * (tr * 2) * d;
    const y = g * (1 - d) + g * (tg * 2) * d;
    const z = b * (1 - d) + b * (tb * 2) * d;
    const keep = s.preserve_luminosity ? lumaRatio(luma601, luma601(r, g, b), x, y, z, 1e-3) : 1;
    set(x * keep, y * keep, z * keep);
  });
}

// _vibrance
function vibrance(rgb, s) {
  const saturation = (s.saturation / 100) * s.strength, amount = (s.vibrance / 100) * s.strength;
  return mapPixels(rgb, (r, g, b, i, set) => {
    const [hue, sat] = rgbToHsv(r, g, b);
    const factor = Math.max(-1, saturation + amount * (1 - sat));
    const gray = luma601(r, g, b);
    let x = r + (r - gray) * factor, y = g + (g - gray) * factor, z = b + (b - gray) * factor;
    if (s.protect_skin_tones) {
      const distance = hueDistance(hue, 0);
      const keep = 0.5 * (distance <= 30 ? 1 - distance / 30 : 0);
      x = r * keep + x * (1 - keep);
      y = g * keep + y * (1 - keep);
      z = b * keep + z * (1 - keep);
    }
    set(x, y, z);
  });
}

// _curves_json: the points the render reads. Not normalizeCurvePoints, which adds end points for the
// editor and so changes the tangents of a Smooth curve.
export function renderCurves(value) {
  const line = [[0, 0], [1, 1]];
  let data = value;
  if (!data || typeof data !== "object") {
    try { data = JSON.parse(String(value ?? "")); } catch (_) { data = null; }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
  const number = (v) => (v === null || v === "" ? NaN : Number(v));
  return Object.fromEntries(["rgb", "r", "g", "b"].map((key) => {
    const points = [];
    for (const p of Array.isArray(data[key]) ? data[key] : []) {
      const [x, y] = Array.isArray(p) ? [number(p[0]), number(p[1])]
        : p && typeof p === "object" ? [number(p.x ?? 0), number(p.y ?? 0)] : [NaN, NaN];
      if (Number.isFinite(x) && Number.isFinite(y)) points.push([clamp01(x), clamp01(y)]);
    }
    return [key, points.length < 2 ? line : points.sort((a, b) => a[0] - b[0])];
  }));
}

// _catmull_rom_table
function catmullRomTable(pts) {
  const table = new Float32Array(LUT_SIZE);
  let segment = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = i / (LUT_SIZE - 1);
    if (x <= pts[0][0]) table[i] = pts[0][1];
    else if (x > pts[pts.length - 1][0]) table[i] = pts[pts.length - 1][1];
    else {
      // The first segment that holds x, as the render fills each step once.
      while (x > pts[segment + 1][0]) segment++;
      const p0 = pts[Math.max(0, segment - 1)], p1 = pts[segment], p2 = pts[segment + 1];
      const p3 = pts[Math.min(pts.length - 1, segment + 2)];
      const span = p2[0] - p1[0];
      const t = span ? (x - p1[0]) / span : 0;
      table[i] = 0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t
        + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t ** 2
        + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t ** 3);
    }
  }
  return table;
}

// _apply_curve: the function of one curve.
export function curveFunction(pts, smooth) {
  if (pts.length === 2) {
    const [[x0, y0], [x1, y1]] = pts;
    if (x0 === 0 && y0 === 0 && x1 === 1 && y1 === 1) return (v) => v;
    const span = x1 - x0 || 1;
    return (v) => clamp01(v < x0 ? y0 : v > x1 ? y1 : y0 + ((v - x0) / span) * (y1 - y0));
  }
  if (!smooth) {
    const nodes = [];
    // Of points at the same x the later one wins.
    for (const [x, y] of pts) {
      if (nodes.length && Math.abs(x - nodes[nodes.length - 1][0]) < 1e-6) nodes[nodes.length - 1] = [x, y];
      else nodes.push([x, y]);
    }
    if (nodes.length === 1) return () => nodes[0][1];
    return (v) => {
      const at = clamp(v, nodes[0][0], nodes[nodes.length - 1][0]);
      let i = 0;
      while (i < nodes.length - 2 && at >= nodes[i + 1][0]) i++;
      const [x0, y0] = nodes[i], [x1, y1] = nodes[i + 1];
      return clamp01(y0 + (at - x0) * ((y1 - y0) / (x1 - x0)));
    };
  }
  const table = catmullRomTable(pts);
  return (v) => {
    const position = Math.fround(v * (LUT_SIZE - 1));
    const i = Math.min(Math.max(Math.trunc(position), 0), LUT_SIZE - 2);
    return clamp01(table[i] + (position - i) * (table[i + 1] - table[i]));
  };
}

// _curves: each channel's own curve, then the RGB curve.
function curves(rgb, s, stored) {
  const points = renderCurves(stored);
  const smooth = s.curve_mode === "Smooth";
  const all = curveFunction(points.rgb, smooth);
  return ["r", "g", "b"].map((key, channel) => {
    const own = curveFunction(points[key], smooth);
    return mapPlane(rgb[channel], (v) => all(own(v)));
  });
}

// _matrix_3x3
function matrix(rgb, s) {
  return mapPixels(rgb, (r, g, b, i, set) => {
    let x = r * s.m00 + g * s.m01 + b * s.m02 + s.offset_r;
    let y = r * s.m10 + g * s.m11 + b * s.m12 + s.offset_g;
    let z = r * s.m20 + g * s.m21 + b * s.m22 + s.offset_b;
    if (s.preserve_luminosity) {
      const keep = lumaRatio(luma709, luma709(r, g, b), x, y, z, 1e-6);
      x *= keep;
      y *= keep;
      z *= keep;
    }
    x = r + (x - r) * s.strength;
    y = g + (y - g) * s.strength;
    z = b + (z - b) * s.strength;
    if (s.clamp_output) set(clamp01(x), clamp01(y), clamp01(z));
    else set(x, y, z);
  });
}

// _tone_map
function toneMap(mode, rolloff) {
  if (mode === "ACES Approx") return (x) => (x * (2.51 * x + 0.03)) / Math.max(x * (2.43 * x + 0.59) + 0.14, 1e-6);
  if (mode === "Reinhard") return (x) => x / Math.max(x + Math.max(0.001, 1 + rolloff), 1e-6);
  if (mode === "Cineon-ish") {
    const k = 4 + rolloff * 4;
    return (x) => Math.log1p(x * k) / Math.log1p(k);
  }
  if (mode === "Filmic Strong") {
    const shoulder = Math.max(0.001, 0.85 + rolloff * 1.35);
    return (x) => Math.pow(Math.max(0, 1 - Math.exp(-x / shoulder)), 0.92);
  }
  const shoulder = Math.max(0.001, 1 + rolloff * 1.75);
  return (x) => 1 - Math.exp(-x / shoulder);
}

// _dctl_tone_mapper
function toneMapper(rgb, s) {
  const gain = 2 ** s.exposure, pivot = Math.max(0.001, s.pivot);
  const curve = toneMap(s.mode, s.highlight_rolloff);
  const map = (value) => {
    let v = Math.max(0, value) * gain;
    if (Math.abs(s.contrast - 1) > 1e-6) v = pivot * Math.pow(Math.max(0, v / pivot), s.contrast);
    if (Math.abs(s.shadow_lift) > 1e-6) {
      const shadows = clamp01(1 - v);
      v = Math.max(0, v + shadows * shadows * s.shadow_lift * 0.25);
    }
    v = curve(v);
    return s.black_floor > 0 ? v * (1 - s.black_floor) + s.black_floor : v;
  };
  return mapPixels(rgb, (r, g, b, i, set) => {
    let x = map(r), y = map(g), z = map(b);
    if (Math.abs(s.saturation - 1) > 1e-6) {
      const gray = luma709(x, y, z);
      let sx = gray + (x - gray) * s.saturation, sy = gray + (y - gray) * s.saturation,
        sz = gray + (z - gray) * s.saturation;
      if (s.preserve_luminosity) {
        const keep = lumaRatio(luma709, gray, sx, sy, sz, 1e-6);
        sx *= keep;
        sy *= keep;
        sz *= keep;
      }
      x = sx;
      y = sy;
      z = sz;
    }
    x = r + (x - r) * s.strength;
    y = g + (y - g) * s.strength;
    z = b + (z - b) * s.strength;
    if (s.clamp_output) set(clamp01(x), clamp01(y), clamp01(z));
    else set(x, y, z);
  });
}

// TORCH_REGISTRY, without Film Grain
const COLOR_FX = {
  color_fx_channel_mixer: (rgb, w, h, s) => channelMixer(rgb, s),
  color_fx_color_balance: (rgb, w, h, s) => colorBalance(rgb, s),
  color_fx_css_filters: (rgb, w, h, s) => cssFilters(rgb, w, h, s),
  color_fx_curves: (rgb, w, h, s, settings) => curves(rgb, s, settings.all_curves_json),
  color_fx_dctl_tone_mapper: (rgb, w, h, s) => toneMapper(rgb, s),
  color_fx_hsl: (rgb, w, h, s) => hsl(rgb, s),
  color_fx_matrix_3x3: (rgb, w, h, s) => matrix(rgb, s),
  color_fx_photo_filter: (rgb, w, h, s) => photoFilter(rgb, s),
  color_fx_vibrance: (rgb, w, h, s) => vibrance(rgb, s),
};

// ---------------------------------------------------------------------- mask (utils.py)

// ensure_mask_b1hw, then invert and mask_blur, then apply_mask_to_effect.
function blendMask(base, effect, mask, w, h, s) {
  let m = mapPlane(mask, (v) => (s.invert_mask === "Yes" ? 1 - clamp01(v) : clamp01(v)));
  if (s.mask_blur > 0) m = mapPlane(gaussianBlur(m, w, h, s.mask_blur), clamp01);
  const strength = clamp01(s.mask_opacity);
  m = mapPlane(m, (v) => clamp01(v * strength));
  return effect.map((p, c) => mapPlane(p, (v, i) => clamp01(base[c][i] * (1 - m[i]) + v * m[i])));
}

// ------------------------------------------------------------- Film Grain (approximate)

function boxBlurRGB(src, w, h, radius) {
  const r = Math.max(0, Math.round(radius));
  const out = new Float32Array(src.length);
  if (r <= 0) {
    out.set(src);
    return out;
  }
  const tmp = new Float32Array(src.length);
  const div = r * 2 + 1;

  for (let y = 0; y < h; y++) {
    let sr = 0, sg = 0, sb = 0;
    for (let x = -r; x <= r; x++) {
      const cx = clamp(x, 0, w - 1);
      const p = (y * w + cx) * 3;
      sr += src[p]; sg += src[p + 1]; sb += src[p + 2];
    }
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      tmp[p] = sr / div; tmp[p + 1] = sg / div; tmp[p + 2] = sb / div;
      const x1 = clamp(x - r, 0, w - 1);
      const x2 = clamp(x + r + 1, 0, w - 1);
      const p1 = (y * w + x1) * 3;
      const p2 = (y * w + x2) * 3;
      sr += src[p2] - src[p1];
      sg += src[p2 + 1] - src[p1 + 1];
      sb += src[p2 + 2] - src[p1 + 2];
    }
  }

  for (let x = 0; x < w; x++) {
    let sr = 0, sg = 0, sb = 0;
    for (let y = -r; y <= r; y++) {
      const cy = clamp(y, 0, h - 1);
      const p = (cy * w + x) * 3;
      sr += tmp[p]; sg += tmp[p + 1]; sb += tmp[p + 2];
    }
    for (let y = 0; y < h; y++) {
      const p = (y * w + x) * 3;
      out[p] = sr / div; out[p + 1] = sg / div; out[p + 2] = sb / div;
      const y1 = clamp(y - r, 0, h - 1);
      const y2 = clamp(y + r + 1, 0, h - 1);
      const p1 = (y1 * w + x) * 3;
      const p2 = (y2 * w + x) * 3;
      sr += tmp[p2] - tmp[p1];
      sg += tmp[p2 + 1] - tmp[p1 + 1];
      sb += tmp[p2 + 2] - tmp[p1 + 2];
    }
  }
  return out;
}

function applyPreviewHalation(imageData, strength) {
  if (strength <= 0) return imageData;
  const w = imageData.width, h = imageData.height;
  const src = imageData.data;
  const glow = new Float32Array(w * h * 3);
  for (let i = 0, q = 0, p = 0; i < w * h; i++, q += 3, p += 4) {
    const l = (0.2126 * src[p] + 0.7152 * src[p + 1] + 0.0722 * src[p + 2]) / 255;
    const m = clamp((l - 0.72) * 4, 0, 1);
    glow[q] = src[p] * m;
    glow[q + 1] = 0;
    glow[q + 2] = 0;
  }
  const blurred = boxBlurRGB(glow, w, h, Math.max(1, Math.round(strength * Math.max(w, h) / 80)));
  const out = pixels(new Uint8ClampedArray(src), w, h);
  const d = out.data;
  for (let i = 0, q = 0, p = 0; i < w * h; i++, q += 3, p += 4) {
    d[p] = toByte((d[p] + blurred[q] * strength) / 255);
    d[p + 1] = toByte((d[p + 1] + blurred[q] * strength * 0.08) / 255);
  }
  return out;
}

function applyPreviewVignette(imageData, strength) {
  if (strength <= 0) return imageData;
  const out = pixels(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
  const d = out.data;
  const w = out.width, h = out.height;
  for (let y = 0; y < h; y++) {
    const yn = h <= 1 ? 0 : (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x++) {
      const xn = w <= 1 ? 0 : (x / (w - 1)) * 2 - 1;
      const m = 1 - strength * clamp(Math.sqrt(xn * xn + yn * yn), 0, 1);
      const p = (y * w + x) * 4;
      d[p] = toByte((d[p] * m) / 255);
      d[p + 1] = toByte((d[p + 1] * m) / 255);
      d[p + 2] = toByte((d[p + 2] * m) / 255);
    }
  }
  return out;
}

function applyPreviewChromaticAberration(imageData, strength) {
  if (strength <= 0) return imageData;
  const w = imageData.width, h = imageData.height;
  const src = imageData.data;
  const out = pixels(new Uint8ClampedArray(src), w, h);
  const d = out.data;
  const shift = Math.max(1, Math.round(strength * 2.5));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const ry = clamp(y - shift, 0, h - 1);
      const rx = clamp(x + Math.floor(shift / 2), 0, w - 1);
      const by = clamp(y + shift, 0, h - 1);
      const bx = clamp(x - Math.floor(shift / 2), 0, w - 1);
      d[p] = src[(ry * w + rx) * 4];
      d[p + 2] = src[(by * w + bx) * 4 + 2];
    }
  }
  return out;
}

function bilinearSampleImageData(src, w, h, x, y, c) {
  x = clamp(x, 0, w - 1);
  y = clamp(y, 0, h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = clamp(x0 + 1, 0, w - 1), y1 = clamp(y0 + 1, 0, h - 1);
  const wx = x - x0, wy = y - y0;
  const p00 = (y0 * w + x0) * 4 + c;
  const p10 = (y0 * w + x1) * 4 + c;
  const p01 = (y1 * w + x0) * 4 + c;
  const p11 = (y1 * w + x1) * 4 + c;
  return src[p00] * (1 - wx) * (1 - wy) + src[p10] * wx * (1 - wy) + src[p01] * (1 - wx) * wy + src[p11] * wx * wy;
}

function applyPreviewLensDistortion(imageData, strength) {
  if (Math.abs(strength) <= 1e-8) return imageData;
  const w = imageData.width, h = imageData.height;
  const src = imageData.data;
  const out = pixels(new Uint8ClampedArray(src), w, h);
  const d = out.data;
  const k = -strength;
  for (let y = 0; y < h; y++) {
    const yn = h <= 1 ? 0 : (y / (h - 1)) * 2 - 1;
    for (let x = 0; x < w; x++) {
      const xn = w <= 1 ? 0 : (x / (w - 1)) * 2 - 1;
      const r2 = xn * xn + yn * yn;
      const factor = 1 + k * r2;
      const sx = (xn * factor + 1) * 0.5 * (w - 1);
      const sy = (yn * factor + 1) * 0.5 * (h - 1);
      const p = (y * w + x) * 4;
      d[p] = toByte(bilinearSampleImageData(src, w, h, sx, sy, 0) / 255);
      d[p + 1] = toByte(bilinearSampleImageData(src, w, h, sx, sy, 1) / 255);
      d[p + 2] = toByte(bilinearSampleImageData(src, w, h, sx, sy, 2) / 255);
    }
  }
  return out;
}

// `s` is normalized and scaled already: normalizing again would clamp the scaled values.
function filmGrain(image, s) {
  let out = pixels(new Uint8ClampedArray(image.data), image.width, image.height);
  const d = out.data;
  const cell = Math.max(1, Math.round(s.grain_size));
  const seed = Math.round(s.grain_seed || 0);
  const amount = s.grain_amount * 46;
  const saturationMix = s.grain_monochrome ? 0 : s.saturation_mix;

  for (let y = 0; y < out.height; y++) {
    const gy = Math.floor(y / cell);
    for (let x = 0; x < out.width; x++) {
      const gx = Math.floor(x / cell);
      const i = (y * out.width + x) * 4;
      const r0 = d[i], g0 = d[i + 1], b0 = d[i + 2];
      const l = (0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0) / 255;
      let response = (1 + s.grain_shadow_boost * (1 - l)) * (1 - s.grain_highlight_protect * l);
      response *= (1 + s.adaptive_grain * Math.pow(1 - l, 2) * 2.5);
      response = clamp(response, 0.05, 4);

      const nL = filmPreviewNoise(gx, gy, 0, seed, s.grain_type, l);
      const nr = nL * (1 - saturationMix) + filmPreviewNoise(gx, gy, 1, seed, s.grain_type, l) * saturationMix;
      const ng = nL * (1 - saturationMix) + filmPreviewNoise(gx, gy, 2, seed, s.grain_type, l) * saturationMix;
      const nb = nL * (1 - saturationMix) + filmPreviewNoise(gx, gy, 3, seed, s.grain_type, l) * saturationMix;
      d[i] = toByte((r0 + nr * amount * response) / 255);
      d[i + 1] = toByte((g0 + ng * amount * response) / 255);
      d[i + 2] = toByte((b0 + nb * amount * response) / 255);
    }
  }

  out = applyPreviewHalation(out, s.halation_strength);
  out = applyPreviewLensDistortion(out, s.lens_distortion);
  out = applyPreviewVignette(out, s.vignette_strength);
  return applyPreviewChromaticAberration(out, s.chromatic_aberration);
}

// -------------------------------------------------------------------------------------- entry

/**
 * The preview of one frame. `mask` holds the MASK input as the node receives it (before invert and
 * blur), one value per pixel, or null. `scale` is preview pixels per render pixel.
 */
export function applyPreviewEffect(image, mask, settings, nodeType = "sharpnessmax", { scale = 1 } = {}) {
  const s = normalizeSettings(settings, nodeType);
  // After normalizing: the minimum of a range must not clamp a scaled value.
  for (const key of PIXEL_SETTINGS) if (key in s) s[key] *= scale;
  const { width, height } = image;
  const base = toPlanes(image);
  let effect;
  if (nodeType === "color_fx_film_grain") effect = toPlanes(filmGrain(image, s));
  else if (COLOR_FX[nodeType]) effect = clampPlanes(COLOR_FX[nodeType](base, width, height, s, settings || {}));
  else effect = clampPlanes(sharpness(base, width, height, s, nodeType));
  if (mask) effect = blendMask(base, effect, mask, width, height, s);
  return toImage(effect, width, height, image.data);
}

/** An image and its mask at half size, each pixel the mean of the block it covers. */
export function halvePreview(image, mask) {
  const { data, width, height } = image;
  const w = Math.max(1, Math.round(width / 2)), h = Math.max(1, Math.round(height / 2));
  const out = new Uint8ClampedArray(w * h * 4);
  const small = mask ? new Float32Array(w * h) : null;
  for (let y = 0; y < h; y++) {
    const top = Math.floor((y * height) / h), bottom = Math.floor(((y + 1) * height) / h);
    for (let x = 0; x < w; x++) {
      const left = Math.floor((x * width) / w), right = Math.floor(((x + 1) * width) / w);
      const sum = [0, 0, 0, 0, 0];
      for (let sy = top; sy < bottom; sy++) {
        for (let sx = left; sx < right; sx++) {
          const at = sy * width + sx;
          for (let c = 0; c < 4; c++) sum[c] += data[at * 4 + c];
          if (mask) sum[4] += mask[at];
        }
      }
      const count = (bottom - top) * (right - left);
      const at = y * w + x;
      for (let c = 0; c < 4; c++) out[at * 4 + c] = Math.round(sum[c] / count);
      if (mask) small[at] = sum[4] / count;
    }
  }
  return { image: pixels(out, w, h), mask: small };
}
