// The APP's preview math: the browser's approximation of the Python render. No DOM, no ComfyUI and no
// side effects at import: the backend also loads this file on its own, and Node runs it in the tests.
// Images are {data, width, height} with 8-bit RGBA bytes, the layout of ImageData.
import { clamp, parseCurvesPayload, curveLut, filmPreviewNoise, normalizeSettings } from "./fxmax_ui_core.js";

const pixels = (data, width, height) => ({ data, width, height });

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function rgbToHsv255(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const s = max === 0 ? 0 : d / max;
  const v = max;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s, v];
}

function hsvToRgb255(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = v - c;
  let r1 = 0, g1 = 0, b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [clampByte((r1 + m) * 255), clampByte((g1 + m) * 255), clampByte((b1 + m) * 255)];
}

function hueDistanceDeg(a, b) {
  let d = Math.abs(((a - b + 540) % 360) - 180);
  return d;
}

function hslTargetMask(h, s, target) {
  if (!target || target === "Master") return 1;
  const centers = { Reds: 0, Yellows: 60, Greens: 120, Cyans: 180, Blues: 240, Magentas: 300 };
  const center = centers[target];
  if (center === undefined) return 1;
  const sigma = 28;
  const d = hueDistanceDeg(h, center);
  const gauss = Math.exp(-(d * d) / (2 * sigma * sigma));
  return gauss * s;
}


export function buildCurvesApplier(curves, mode = "Smooth") {
  // Build LUTs once per preview render.
  // v10 accidentally rebuilt the four LUTs for every pixel, which could freeze
  // the browser on 1400px+ images. This keeps the curve preview O(pixels).
  const c = parseCurvesPayload(curves);
  const lutRGB = curveLut(c.rgb, mode);
  const lutR = curveLut(c.r, mode);
  const lutG = curveLut(c.g, mode);
  const lutB = curveLut(c.b, mode);
  return (r, g, b) => {
    let rr = lutRGB[clampByte(r)] * 255;
    let gg = lutRGB[clampByte(g)] * 255;
    let bb = lutRGB[clampByte(b)] * 255;
    rr = lutR[clampByte(rr)] * 255;
    gg = lutG[clampByte(gg)] * 255;
    bb = lutB[clampByte(bb)] * 255;
    return [rr, gg, bb];
  };
}

function applyCurvesPixel(r, g, b, curves, mode = "Smooth") {
  return buildCurvesApplier(curves, mode)(r, g, b);
}

function imageToFloatRGB(imageData) {
  const src = imageData.data;
  const out = new Float32Array(imageData.width * imageData.height * 3);
  for (let p = 0, q = 0; q < out.length; p += 4, q += 3) {
    out[q] = src[p];
    out[q + 1] = src[p + 1];
    out[q + 2] = src[p + 2];
  }
  return out;
}

function floatRGBToImageData(rgb, w, h, alphaSource) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let px = 0, q = 0, p = 0; px < w * h; px++, q += 3, p += 4) {
    out[p] = clampByte(rgb[q]);
    out[p + 1] = clampByte(rgb[q + 1]);
    out[p + 2] = clampByte(rgb[q + 2]);
    out[p + 3] = alphaSource ? alphaSource[p + 3] : 255;
  }
  return pixels(out, w, h);
}

export function boxBlurRGB(src, w, h, radius) {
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

function lumaAt(rgb, q) {
  return (0.2126 * rgb[q] + 0.7152 * rgb[q + 1] + 0.0722 * rgb[q + 2]) / 255;
}

function applyDetail(rgb, blur, w, h, amount, lumaOnly, threshold = 0, midtone = false, softness = 0.35) {
  const out = new Float32Array(rgb.length);
  out.set(rgb);
  if (Math.abs(amount) < 1e-8) return out;

  for (let px = 0, q = 0; px < w * h; px++, q += 3) {
    const l = lumaAt(rgb, q);
    let mid = 1;
    if (midtone) {
      const s = Math.max(0.05, Math.min(0.5, softness));
      const d = Math.abs(l - 0.5);
      mid = d > s ? 0 : (Math.cos((l - 0.5) * Math.PI / (2 * s)) + 1) / 2;
    }

    if (lumaOnly) {
      const bl = lumaAt(blur, q);
      let d = l - bl;
      if (Math.abs(d) < threshold) d = 0;
      const newL = clamp(l + amount * d * mid, 0, 1);
      const scale = (newL + 1e-6) / (l + 1e-6);
      out[q] = clamp(rgb[q] * scale, 0, 255);
      out[q + 1] = clamp(rgb[q + 1] * scale, 0, 255);
      out[q + 2] = clamp(rgb[q + 2] * scale, 0, 255);
    } else {
      let dr = rgb[q] - blur[q];
      let dg = rgb[q + 1] - blur[q + 1];
      let db = rgb[q + 2] - blur[q + 2];
      if (Math.abs(dr) / 255 < threshold) dr = 0;
      if (Math.abs(dg) / 255 < threshold) dg = 0;
      if (Math.abs(db) / 255 < threshold) db = 0;
      out[q] = clamp(rgb[q] + amount * dr * mid, 0, 255);
      out[q + 1] = clamp(rgb[q + 1] + amount * dg * mid, 0, 255);
      out[q + 2] = clamp(rgb[q + 2] + amount * db * mid, 0, 255);
    }
  }
  return out;
}

function applySmart(rgb, blur, w, h, settings) {
  const out = new Float32Array(rgb.length);
  out.set(rgb);
  const amount = settings.smart_amount;
  if (amount <= 0) return out;

  for (let px = 0, q = 0; px < w * h; px++, q += 3) {
    const l = lumaAt(rgb, q);
    const bl = lumaAt(blur, q);
    let d = l - bl;
    if (settings.reduce_noise > 0) {
      const shrink = Math.pow(Math.abs(d) / (Math.abs(d) + 0.03), Math.max(0.01, 1 - settings.reduce_noise));
      d *= shrink;
    }
    const shadows = 1 - l;
    const highlights = l;
    d *= (1 - settings.fade_shadows * shadows) * (1 - settings.fade_highlights * highlights);
    const newL = clamp(l + amount * d, 0, 1);
    const scale = (newL + 1e-6) / (l + 1e-6);
    out[q] = clamp(rgb[q] * scale, 0, 255);
    out[q + 1] = clamp(rgb[q + 1] * scale, 0, 255);
    out[q + 2] = clamp(rgb[q + 2] * scale, 0, 255);
  }
  return out;
}

function overlay(base, blend) {
  const b = base / 255;
  const s = blend / 255;
  const r = b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
  return clamp(r * 255, 0, 255);
}

function softLight(base, blend) {
  const b = base / 255;
  const s = blend / 255;
  const r = (1 - 2 * s) * b * b + 2 * s * b;
  return clamp(r * 255, 0, 255);
}

function applyHighPass(rgb, blur, w, h, settings) {
  const amount = settings.highpass_amount;
  const opacity = settings.highpass_opacity;
  if (amount <= 0 || opacity <= 0) {
    const unchanged = new Float32Array(rgb.length);
    unchanged.set(rgb);
    return unchanged;
  }
  const out = new Float32Array(rgb.length);
  const lumaOnly = settings.mode_color === "Luma";

  for (let px = 0, q = 0; px < w * h; px++, q += 3) {
    let br, bg, bb;
    if (lumaOnly) {
      const d = (lumaAt(rgb, q) - lumaAt(blur, q)) * 255;
      br = bg = bb = clamp(128 + amount * d, 0, 255);
    } else {
      br = clamp(128 + amount * (rgb[q] - blur[q]), 0, 255);
      bg = clamp(128 + amount * (rgb[q + 1] - blur[q + 1]), 0, 255);
      bb = clamp(128 + amount * (rgb[q + 2] - blur[q + 2]), 0, 255);
    }
    const blendFn = settings.highpass_blend === "Overlay" ? overlay : softLight;
    const er = blendFn(rgb[q], br);
    const eg = blendFn(rgb[q + 1], bg);
    const eb = blendFn(rgb[q + 2], bb);
    out[q] = clamp(rgb[q] * (1 - opacity) + er * opacity, 0, 255);
    out[q + 1] = clamp(rgb[q + 1] * (1 - opacity) + eg * opacity, 0, 255);
    out[q + 2] = clamp(rgb[q + 2] * (1 - opacity) + eb * opacity, 0, 255);
  }
  return out;
}

export function applyMask(base, effect, maskFloat, settings, w, h) {
  if (!maskFloat) return effect;
  const out = new Float32Array(effect.length);
  for (let px = 0, q = 0; px < w * h; px++, q += 3) {
    let m = maskFloat[px];
    if (settings.invert_mask === "Yes") m = 1 - m;
    m = clamp(m * settings.mask_opacity, 0, 1);
    out[q] = base[q] * (1 - m) + effect[q] * m;
    out[q + 1] = base[q + 1] * (1 - m) + effect[q + 1] * m;
    out[q + 2] = base[q + 2] * (1 - m) + effect[q + 2] * m;
  }
  return out;
}

function cssHueRotatePixel(r, g, b, degrees) {
  if (Math.abs(degrees) <= 0.001) return [r, g, b];
  const angle = degrees * Math.PI / 180;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const nr = r * (0.213 + 0.787 * cosA - 0.213 * sinA) + g * (0.715 - 0.715 * cosA - 0.715 * sinA) + b * (0.072 - 0.072 * cosA + 0.928 * sinA);
  const ng = r * (0.213 - 0.213 * cosA + 0.143 * sinA) + g * (0.715 + 0.285 * cosA + 0.140 * sinA) + b * (0.072 - 0.072 * cosA - 0.283 * sinA);
  const nb = r * (0.213 - 0.213 * cosA - 0.787 * sinA) + g * (0.715 - 0.715 * cosA + 0.715 * sinA) + b * (0.072 + 0.928 * cosA + 0.072 * sinA);
  return [clamp(nr, 0, 255), clamp(ng, 0, 255), clamp(nb, 0, 255)];
}

function toneMapDctlChannel(x, s) {
  let v = Math.max(0, x);
  v *= Math.pow(2, s.exposure);
  const pivot = Math.max(0.001, s.pivot || 0.18);
  if (Math.abs(s.contrast - 1) > 1e-6) v = pivot * Math.pow(Math.max(0, v / pivot), s.contrast);
  if (Math.abs(s.shadow_lift) > 1e-6) {
    const shadowMask = Math.pow(clamp(1 - v, 0, 1), 2);
    v = Math.max(0, v + shadowMask * s.shadow_lift * 0.25);
  }
  const rolloff = s.highlight_rolloff;
  if (s.mode === "ACES Approx") {
    const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    v = (v * (a * v + b)) / Math.max(v * (c * v + d) + e, 1e-6);
  } else if (s.mode === "Reinhard") {
    const k = Math.max(0.001, 1 + rolloff);
    v = v / Math.max(v + k, 1e-6);
  } else if (s.mode === "Cineon-ish") {
    const k = 4 + rolloff * 4;
    v = Math.log1p(v * k) / Math.log1p(k);
  } else if (s.mode === "Filmic Strong") {
    const shoulder = 0.85 + rolloff * 1.35;
    v = Math.pow(Math.max(0, 1 - Math.exp(-v / Math.max(0.001, shoulder))), 0.92);
  } else {
    const shoulder = 1 + rolloff * 1.75;
    v = 1 - Math.exp(-v / Math.max(0.001, shoulder));
  }
  if (s.black_floor > 0) v = v * (1 - s.black_floor) + s.black_floor;
  return v;
}

function applyDctlPreviewPixel(r, g, b, s) {
  const or = r / 255, og = g / 255, ob = b / 255;
  let mr = toneMapDctlChannel(or, s);
  let mg = toneMapDctlChannel(og, s);
  let mb = toneMapDctlChannel(ob, s);

  if (Math.abs(s.saturation - 1) > 1e-6) {
    const l = 0.2126 * mr + 0.7152 * mg + 0.0722 * mb;
    let sr = l + (mr - l) * s.saturation;
    let sg = l + (mg - l) * s.saturation;
    let sb = l + (mb - l) * s.saturation;
    if (s.preserve_luminosity) {
      const nl = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
      const ratio = nl > 1e-6 ? l / nl : 1;
      sr *= ratio; sg *= ratio; sb *= ratio;
    }
    mr = sr; mg = sg; mb = sb;
  }

  const strength = clamp(s.strength, 0, 2);
  let rr = or + (mr - or) * strength;
  let gg = og + (mg - og) * strength;
  let bb = ob + (mb - ob) * strength;
  if (s.clamp_output) {
    rr = clamp(rr, 0, 1); gg = clamp(gg, 0, 1); bb = clamp(bb, 0, 1);
  }
  return [rr * 255, gg * 255, bb * 255];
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
    d[p] = clampByte(d[p] + blurred[q] * strength);
    d[p + 1] = clampByte(d[p + 1] + blurred[q] * strength * 0.08);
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
      d[p] = clampByte(d[p] * m);
      d[p + 1] = clampByte(d[p + 1] * m);
      d[p + 2] = clampByte(d[p + 2] * m);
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
      d[p] = clampByte(bilinearSampleImageData(src, w, h, sx, sy, 0));
      d[p + 1] = clampByte(bilinearSampleImageData(src, w, h, sx, sy, 1));
      d[p + 2] = clampByte(bilinearSampleImageData(src, w, h, sx, sy, 2));
    }
  }
  return out;
}

function applyFilmGrainPreview(baseImageData, settings) {
  const s = normalizeSettings(settings, "color_fx_film_grain");
  let out = pixels(new Uint8ClampedArray(baseImageData.data), baseImageData.width, baseImageData.height);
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
      d[i] = clampByte(r0 + nr * amount * response);
      d[i + 1] = clampByte(g0 + ng * amount * response);
      d[i + 2] = clampByte(b0 + nb * amount * response);
    }
  }

  out = applyPreviewHalation(out, s.halation_strength);
  out = applyPreviewLensDistortion(out, s.lens_distortion);
  out = applyPreviewVignette(out, s.vignette_strength);
  out = applyPreviewChromaticAberration(out, s.chromatic_aberration);
  return out;
}

function applySimpleColorPreview(imageData, settings, nodeType) {
  const s = normalizeSettings(settings, nodeType);
  if (nodeType === "color_fx_film_grain") return applyFilmGrainPreview(imageData, s);
  let workingData = imageData;

  if (nodeType === "color_fx_css_filters" && s.blur > 0) {
    const blurred = boxBlurRGB(imageToFloatRGB(imageData), imageData.width, imageData.height, Math.max(1, Math.round(s.blur)));
    workingData = floatRGBToImageData(blurred, imageData.width, imageData.height, imageData.data);
  }

  const out = pixels(new Uint8ClampedArray(workingData.data), workingData.width, workingData.height);
  const d = out.data;
  const satAdjust = (r,g,b,amt) => { const l = 0.299*r + 0.587*g + 0.114*b; return [clampByte(l+(r-l)*amt), clampByte(l+(g-l)*amt), clampByte(l+(b-l)*amt)]; };
  const curvesApply = nodeType === "color_fx_curves" ? buildCurvesApplier(s.all_curves_json, s.curve_mode) : null;

  for (let i=0;i<d.length;i+=4) {
    let r=d[i], g=d[i+1], b=d[i+2];
    if (nodeType === "color_fx_channel_mixer") {
      let mixed = clampByte(r*s.red_source/100 + g*s.green_source/100 + b*s.blue_source/100 + s.constant*2.55);
      if (s.monochrome) r=g=b=mixed; else if (s.output_channel === "Red") r=mixed; else if (s.output_channel === "Green") g=mixed; else b=mixed;
    } else if (nodeType === "color_fx_color_balance") {
      r += s.cyan_red*1.2 - s.magenta_green*0.6 - s.yellow_blue*0.6; g += s.magenta_green*1.2 - s.cyan_red*0.6 - s.yellow_blue*0.6; b += s.yellow_blue*1.2 - s.cyan_red*0.6 - s.magenta_green*0.6;
    } else if (nodeType === "color_fx_css_filters") {
      r *= s.brightness/100; g *= s.brightness/100; b *= s.brightness/100;
      r = (r-128)*s.contrast/100+128; g=(g-128)*s.contrast/100+128; b=(b-128)*s.contrast/100+128;
      [r,g,b] = satAdjust(r,g,b,s.saturate/100);
      if (s.grayscale>0) { const l=0.299*r+0.587*g+0.114*b, a=s.grayscale/100; r=r*(1-a)+l*a; g=g*(1-a)+l*a; b=b*(1-a)+l*a; }
      if (s.sepia>0) { const a=s.sepia/100, sr=r*.393+g*.769+b*.189, sg=r*.349+g*.686+b*.168, sb=r*.272+g*.534+b*.131; r=r*(1-a)+sr*a; g=g*(1-a)+sg*a; b=b*(1-a)+sb*a; }
      [r, g, b] = cssHueRotatePixel(r, g, b, s.hue_rotate);
      if (s.invert>0) { const a=s.invert/100; r=r*(1-a)+(255-r)*a; g=g*(1-a)+(255-g)*a; b=b*(1-a)+(255-b)*a; }
    } else if (nodeType === "color_fx_hsl") {
      if (s.colorize === true) {
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        [r, g, b] = hsvToRgb255(s.colorize_hue || 0, clamp(s.colorize_saturation / 100, 0, 1), lum);
      } else {
        let [hh, ss, vv] = rgbToHsv255(r, g, b);
        const mask = hslTargetMask(hh, ss, s.target);
        hh = (hh + s.hue * mask + 360) % 360;
        [r, g, b] = hsvToRgb255(hh, ss, vv);
        [r, g, b] = satAdjust(r, g, b, Math.max(0, 1 + (s.saturation / 100) * mask));
        if (s.lightness > 0) {
          const a = (s.lightness / 100) * mask;
          r = r + (255 - r) * a; g = g + (255 - g) * a; b = b + (255 - b) * a;
        } else if (s.lightness < 0) {
          const a = 1 + (s.lightness / 100) * mask;
          r *= a; g *= a; b *= a;
        }
      }
    } else if (nodeType === "color_fx_matrix_3x3") {
      const nr=r*s.m00+g*s.m01+b*s.m02+s.offset_r*255, ng=r*s.m10+g*s.m11+b*s.m12+s.offset_g*255, nb=r*s.m20+g*s.m21+b*s.m22+s.offset_b*255;
      r = r*(1-s.strength)+nr*s.strength; g = g*(1-s.strength)+ng*s.strength; b = b*(1-s.strength)+nb*s.strength;
    } else if (nodeType === "color_fx_photo_filter") {
      const hex=(s.color_hex||"#FFFFFF").replace("#",""); const tr=parseInt(hex.slice(0,2),16)||255, tg=parseInt(hex.slice(2,4),16)||255, tb=parseInt(hex.slice(4,6),16)||255, a=s.density/100;
      r=r*(1-a)+(r*tr/128)*a; g=g*(1-a)+(g*tg/128)*a; b=b*(1-a)+(b*tb/128)*a;
    } else if (nodeType === "color_fx_vibrance") {
      const max=Math.max(r,g,b), min=Math.min(r,g,b), sat=(max-min)/255; const vib=1+(s.vibrance/100)*(1-sat)*s.strength; const glob=1+s.saturation/100; [r,g,b]=satAdjust(r,g,b,vib*glob);
    } else if (nodeType === "color_fx_curves") {
      [r, g, b] = curvesApply(r, g, b);
    } else if (nodeType === "color_fx_dctl_tone_mapper") {
      [r, g, b] = applyDctlPreviewPixel(r, g, b, s);
    }
    d[i]=clampByte(r); d[i+1]=clampByte(g); d[i+2]=clampByte(b);
  }
  return out;
}

export function applyPreviewEffect(originalImageData, maskFloat, settings, nodeType = "sharpnessmax") {
  const s = normalizeSettings(settings, nodeType);
  const w = originalImageData.width;
  const h = originalImageData.height;
  const base = imageToFloatRGB(originalImageData);
  let cur = new Float32Array(base);

  // Color nodes must use the Color FX preview engine. In v1 they fell through
  // to the generic SharpnessMax branch, so Compare always showed a sharpness
  // filter instead of the selected color effect.
  if (String(nodeType || "").startsWith("color_fx_")) {
    const colorPreview = applySimpleColorPreview(originalImageData, s, nodeType);
    cur = imageToFloatRGB(colorPreview);
    cur = applyMask(base, cur, maskFloat, s, w, h);
    return floatRGBToImageData(cur, w, h, originalImageData.data);
  }

  const lumaOnly = s.mode_color === "Luma";

  if (nodeType === "texture") {
    cur = applyDetail(cur, boxBlurRGB(cur, w, h, Math.max(1, s.texture_radius)), w, h, s.texture_strength, lumaOnly);
  } else if (nodeType === "clarity") {
    cur = applyDetail(cur, boxBlurRGB(cur, w, h, Math.max(1, s.clarity_radius / 6)), w, h, s.clarity_strength, lumaOnly, 0, true, s.midtone_softness);
  } else if (nodeType === "smart_sharpen") {
    cur = applySmart(cur, boxBlurRGB(cur, w, h, Math.max(1, s.smart_radius * 2)), w, h, s);
  } else if (nodeType === "unsharp_mask") {
    cur = applyDetail(cur, boxBlurRGB(cur, w, h, Math.max(1, s.sharpen_radius)), w, h, s.sharpen_amount, lumaOnly, s.threshold);
  } else if (nodeType === "high_pass") {
    cur = applyHighPass(cur, boxBlurRGB(cur, w, h, Math.max(1, s.highpass_radius)), w, h, s);
  } else {
    if (["Balanced", "Texture + Clarity", "Maximum Stack"].includes(s.pipeline)) {
      cur = applyDetail(cur, boxBlurRGB(cur, w, h, Math.max(1, s.texture_radius)), w, h, s.texture_strength, lumaOnly);
      cur = applyDetail(cur, boxBlurRGB(cur, w, h, Math.max(1, s.clarity_radius / 6)), w, h, s.clarity_strength, lumaOnly, 0, true, s.midtone_softness);
    }
    if (["Balanced", "USM Only", "Maximum Stack"].includes(s.pipeline)) {
      cur = applyDetail(cur, boxBlurRGB(cur, w, h, Math.max(1, s.sharpen_radius)), w, h, s.sharpen_amount, lumaOnly, s.threshold);
    }
    if (["Balanced", "Smart Only", "Maximum Stack"].includes(s.pipeline)) {
      cur = applySmart(cur, boxBlurRGB(cur, w, h, Math.max(1, s.smart_radius * 2)), w, h, s);
    }
    if (["HighPass Only", "Maximum Stack"].includes(s.pipeline) || (s.pipeline === "Balanced" && s.highpass_amount > 0)) {
      cur = applyHighPass(cur, boxBlurRGB(cur, w, h, Math.max(1, s.highpass_radius)), w, h, s);
    }
  }

  cur = applyMask(base, cur, maskFloat, s, w, h);
  return floatRGBToImageData(cur, w, h, originalImageData.data);
}
