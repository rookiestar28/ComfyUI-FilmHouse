// Settings normalization and numeric-field helpers for the APP.
//
// ComfyUI imports every web/**/*.js file as an extension, and the node:test suite loads this file
// from a data: URL, so it must keep having no imports and no side effects at load.

export const PIPELINES = ["Balanced", "USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack"];
export const MODE_COLORS = ["Luma", "RGB"];
export const BLEND_MODES = ["Overlay", "SoftLight"];
export const DEFAULT_CURVES = { rgb: [[0,0],[1,1]], r: [[0,0],[1,1]], g: [[0,0],[1,1]], b: [[0,0],[1,1]] };
export const DEFAULT_CURVES_JSON = JSON.stringify(DEFAULT_CURVES);
export const GRAIN_TYPES = ["gaussian", "poisson", "perlin"];

export const DEFAULT_SETTINGS = {
  pipeline: "Balanced",
  mode_color: "Luma",
  texture_strength: 0.20,
  texture_radius: 1.2,
  clarity_strength: 0.18,
  clarity_radius: 22.0,
  midtone_softness: 0.35,
  sharpen_amount: 0.75,
  sharpen_radius: 1.4,
  threshold: 0.005,
  smart_amount: 0.65,
  smart_radius: 1.8,
  reduce_noise: 0.15,
  fade_shadows: 0.15,
  fade_highlights: 0.15,
  highpass_amount: 0.20,
  highpass_radius: 2.4,
  highpass_blend: "SoftLight",
  highpass_opacity: 0.45,
  mask_blur: 0.0,
  mask_opacity: 1.0,
  invert_mask: "No",
  output_channel: "Red", red_source: 100, green_source: 0, blue_source: 0, constant: 0, monochrome: false, preserve_luminosity: false,
  adjust_type: "midtones", cyan_red: 0, magenta_green: 0, yellow_blue: 0,
  blur: 0, brightness: 100, contrast: 100, saturate: 100, grayscale: 0, sepia: 0, hue_rotate: 0, invert: 0,
  mode: "Filmic Soft", exposure: 0, pivot: 0.18, highlight_rolloff: 0.65, shadow_lift: 0, black_floor: 0, saturation: 0, strength: 1, clamp_output: true,
  target: "Master", hue: 0, lightness: 0, colorize: false, colorize_hue: 0, colorize_saturation: 25,
  m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0, m20: 0, m21: 0, m22: 1, offset_r: 0, offset_g: 0, offset_b: 0,
  color_hex: "#EC8A3C", density: 25,
  vibrance: 0, protect_skin_tones: true,
  all_curves_json: DEFAULT_CURVES_JSON,
  grain_type: "poisson", grain_amount: 0.18, grain_size: 1.5, grain_softness: 0.20, grain_monochrome: false, grain_chroma: 0.22, saturation_mix: 0.22, adaptive_grain: 0.30, grain_shadow_boost: 0.65, grain_highlight_protect: 0.45, halation_strength: 0, vignette_strength: 0, chromatic_aberration: 0, lens_distortion: 0, grain_seed: 0,
};

export const DEFAULT_SETTINGS_BY_TYPE = {
  sharpnessmax: {},
  clarity: { mode_color: "Luma", clarity_strength: 0.35, clarity_radius: 24.0, midtone_softness: 0.35 },
  texture: { mode_color: "Luma", texture_strength: 0.40, texture_radius: 2.0 },
  smart_sharpen: { smart_amount: 1.20, smart_radius: 1.8, reduce_noise: 0.15, fade_shadows: 0.20, fade_highlights: 0.20 },
  unsharp_mask: { mode_color: "Luma", sharpen_amount: 1.00, sharpen_radius: 2.0, threshold: 0.0 },
  high_pass: { mode_color: "Luma", highpass_amount: 1.00, highpass_radius: 3.0, highpass_blend: "Overlay", highpass_opacity: 1.00 },
  color_fx_channel_mixer: { output_channel: "Red", red_source: 100, green_source: 0, blue_source: 0, constant: 0, monochrome: false, preserve_luminosity: false },
  color_fx_color_balance: { adjust_type: "midtones", cyan_red: 0, magenta_green: 0, yellow_blue: 0, preserve_luminosity: true },
  color_fx_css_filters: { blur: 0, brightness: 100, contrast: 100, saturate: 100, grayscale: 0, sepia: 0, hue_rotate: 0, invert: 0 },
  color_fx_dctl_tone_mapper: { mode: "Filmic Soft", exposure: 0, contrast: 1, pivot: 0.18, highlight_rolloff: 0.65, shadow_lift: 0, black_floor: 0, saturation: 1, preserve_luminosity: false, strength: 1, clamp_output: true },
  color_fx_hsl: { target: "Master", hue: 0, saturation: 0, lightness: 0, colorize: false, colorize_hue: 0, colorize_saturation: 25 },
  color_fx_matrix_3x3: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0, m20: 0, m21: 0, m22: 1, offset_r: 0, offset_g: 0, offset_b: 0, strength: 1, preserve_luminosity: false, clamp_output: true },
  color_fx_photo_filter: { color_hex: "#EC8A3C", density: 25, preserve_luminosity: true },
  color_fx_vibrance: { vibrance: 0, saturation: 0, protect_skin_tones: true, strength: 1 },
  color_fx_curves: { all_curves_json: DEFAULT_CURVES_JSON, curve_mode: "Smooth" },
  color_fx_film_grain: { grain_type: "poisson", grain_amount: 0.18, grain_size: 1.5, grain_softness: 0.20, grain_monochrome: false, grain_chroma: 0.22, saturation_mix: 0.22, adaptive_grain: 0.30, grain_shadow_boost: 0.65, grain_highlight_protect: 0.45, halation_strength: 0, vignette_strength: 0, chromatic_aberration: 0, lens_distortion: 0, grain_seed: 0 },
};

// ---------------------------------------------------------------- numeric specs

function range(min, max, step, integer = false) {
  return Object.freeze({ min, max, step, integer });
}

const MASK_SPECS = {
  mask_blur: range(0, 100, 0.1),
  mask_opacity: range(0, 1, 0.01),
};

const SHARPNESS_SPECS = {
  texture_strength: range(-1, 1, 0.01),
  texture_radius: range(0.3, 10, 0.1),
  clarity_strength: range(-1, 1, 0.01),
  clarity_radius: range(1, 200, 1),
  midtone_softness: range(0.05, 0.5, 0.01),
  sharpen_amount: range(0, 5, 0.05),
  sharpen_radius: range(0, 50, 0.1),
  threshold: range(0, 0.2, 0.005),
  smart_amount: range(0, 5, 0.05),
  smart_radius: range(0, 50, 0.1),
  reduce_noise: range(0, 1, 0.01),
  fade_shadows: range(0, 1, 0.01),
  fade_highlights: range(0, 1, 0.01),
  highpass_amount: range(0, 3, 0.05),
  highpass_radius: range(0, 100, 0.1),
  highpass_opacity: range(0, 1, 0.01),
};

const FILM_GRAIN_SPECS = {
  grain_amount: range(0, 1, 0.01),
  grain_size: range(0.5, 16, 0.1),
  grain_softness: range(0, 3, 0.05),
  saturation_mix: range(0, 1, 0.01),
  adaptive_grain: range(0, 2, 0.01),
  grain_shadow_boost: range(0, 2, 0.01),
  grain_highlight_protect: range(0, 1, 0.01),
  halation_strength: range(0, 1, 0.01),
  vignette_strength: range(0, 1, 0.01),
  chromatic_aberration: range(0, 5, 0.1),
  lens_distortion: range(-0.5, 0.5, 0.01),
  grain_seed: range(0, 999999, 1, true),
};

const MATRIX_CELL = range(-3, 3, 0.001);
const MATRIX_OFFSET = range(-1, 1, 0.001);
const PERCENT = range(0, 100, 1);
const SIGNED_PERCENT = range(-100, 100, 1);
const SOURCE = range(-200, 200, 1);
const CSS_AMOUNT = range(0, 300, 1);
const STRENGTH = range(0, 2, 0.01);

// The same key has different ranges in different node types (contrast, saturation), so every
// lookup is by node type and key.
const COLOR_SPECS = {
  color_fx_channel_mixer: { red_source: SOURCE, green_source: SOURCE, blue_source: SOURCE, constant: SOURCE },
  color_fx_color_balance: { cyan_red: SIGNED_PERCENT, magenta_green: SIGNED_PERCENT, yellow_blue: SIGNED_PERCENT },
  color_fx_css_filters: {
    blur: range(0, 20, 0.1), brightness: CSS_AMOUNT, contrast: CSS_AMOUNT, saturate: CSS_AMOUNT,
    grayscale: PERCENT, sepia: PERCENT, hue_rotate: range(-180, 180, 1), invert: PERCENT,
  },
  color_fx_dctl_tone_mapper: {
    exposure: range(-5, 5, 0.01), contrast: range(0, 3, 0.01), pivot: range(0.01, 1, 0.001),
    highlight_rolloff: range(0, 2, 0.01), shadow_lift: range(-1, 1, 0.01), black_floor: range(0, 0.25, 0.001),
    saturation: range(0, 3, 0.01), strength: STRENGTH,
  },
  color_fx_hsl: {
    hue: range(-180, 180, 1), saturation: SIGNED_PERCENT, lightness: SIGNED_PERCENT,
    colorize_hue: range(0, 360, 1), colorize_saturation: PERCENT,
  },
  color_fx_matrix_3x3: {
    m00: MATRIX_CELL, m01: MATRIX_CELL, m02: MATRIX_CELL,
    m10: MATRIX_CELL, m11: MATRIX_CELL, m12: MATRIX_CELL,
    m20: MATRIX_CELL, m21: MATRIX_CELL, m22: MATRIX_CELL,
    offset_r: MATRIX_OFFSET, offset_g: MATRIX_OFFSET, offset_b: MATRIX_OFFSET, strength: STRENGTH,
  },
  color_fx_photo_filter: { density: PERCENT },
  color_fx_vibrance: { vibrance: SIGNED_PERCENT, saturation: SIGNED_PERCENT, strength: STRENGTH },
  color_fx_curves: {},
  color_fx_film_grain: FILM_GRAIN_SPECS,
};

const SHARPNESS_TYPES = ["sharpnessmax", "clarity", "texture", "smart_sharpen", "unsharp_mask", "high_pass"];

export const NUMERIC_SPECS = Object.freeze(Object.fromEntries([
  ...SHARPNESS_TYPES.map((nodeType) => [nodeType, Object.freeze({ ...SHARPNESS_SPECS, ...MASK_SPECS })]),
  ...Object.entries(COLOR_SPECS).map(([nodeType, specs]) => [nodeType, Object.freeze({ ...specs, ...MASK_SPECS })]),
]));

export function numericSpec(nodeType, key) {
  const spec = (NUMERIC_SPECS[nodeType] || NUMERIC_SPECS.sharpnessmax)[key];
  if (!spec) throw new Error(`No numeric spec for ${nodeType}.${key}`);
  return spec;
}

// ---------------------------------------------------------------- settings normalization

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function cloneDefaultCurves() {
  return JSON.parse(JSON.stringify(DEFAULT_CURVES));
}

export function normalizeCurvePoints(points) {
  let out = [];
  if (Array.isArray(points)) {
    for (const p of points) {
      let x, y;
      if (Array.isArray(p)) { x = Number(p[0]); y = Number(p[1]); }
      else if (p && typeof p === "object") { x = Number(p.x); y = Number(p.y); }
      if (Number.isFinite(x) && Number.isFinite(y)) out.push([clamp(x, 0, 1), clamp(y, 0, 1)]);
    }
  }
  if (out.length < 2) out = [[0,0],[1,1]];
  out.sort((a, b) => a[0] - b[0]);
  const dedup = [];
  for (const p of out) {
    if (dedup.length && Math.abs(dedup[dedup.length - 1][0] - p[0]) < 1e-6) dedup[dedup.length - 1] = p;
    else dedup.push(p);
  }
  if (dedup[0][0] > 0) dedup.unshift([0, dedup[0][1]]);
  if (dedup[dedup.length - 1][0] < 1) dedup.push([1, dedup[dedup.length - 1][1]]);
  return dedup;
}

export function parseCurvesPayload(value) {
  let data = null;
  if (typeof value === "string") {
    try { data = JSON.parse(value); } catch (_) { data = null; }
  } else if (value && typeof value === "object") {
    data = value;
  }
  if (!data || typeof data !== "object") data = cloneDefaultCurves();
  return {
    rgb: normalizeCurvePoints(data.rgb || data.RGB || DEFAULT_CURVES.rgb),
    r: normalizeCurvePoints(data.r || data.red || DEFAULT_CURVES.r),
    g: normalizeCurvePoints(data.g || data.green || DEFAULT_CURVES.g),
    b: normalizeCurvePoints(data.b || data.blue || DEFAULT_CURVES.b),
  };
}

export function curvesToJson(curves) {
  const c = parseCurvesPayload(curves);
  return JSON.stringify(c);
}

const STORED_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

// What Python's float() accepts from a settings payload, without "NaN" and "Infinity". Number()
// alone turns null and "" into 0, where the render path uses the default.
function storedNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return Number(value);
  if (typeof value === "string" && STORED_NUMBER.test(value.trim())) return Number(value.trim());
  return NaN;
}

export function normalizeSettings(raw = {}, nodeType = "sharpnessmax") {
  const typeDefaults = DEFAULT_SETTINGS_BY_TYPE[nodeType] || {};
  const s = { ...DEFAULT_SETTINGS, ...typeDefaults, ...raw };
  const boolKeys = ["monochrome", "preserve_luminosity", "colorize", "protect_skin_tones", "clamp_output", "grain_monochrome"];
  for (const key of boolKeys) {
    if (key in s) {
      if (typeof s[key] === "string") s[key] = ["true", "1", "yes", "on"].includes(s[key].trim().toLowerCase());
      else s[key] = Boolean(s[key]);
    }
  }
  if (!raw.mode_color && raw.luma_only) s.mode_color = raw.luma_only === "Yes" ? "Luma" : "RGB";
  if (!PIPELINES.includes(s.pipeline)) s.pipeline = DEFAULT_SETTINGS.pipeline;
  if (!MODE_COLORS.includes(s.mode_color)) s.mode_color = DEFAULT_SETTINGS.mode_color;
  if (!BLEND_MODES.includes(s.highpass_blend)) s.highpass_blend = DEFAULT_SETTINGS.highpass_blend;
  s.invert_mask = s.invert_mask === "Yes" ? "Yes" : "No";
  // Python falls back to the type default for Color FX types and to the global default otherwise.
  const fallback = nodeType.startsWith("color_fx_") ? { ...DEFAULT_SETTINGS, ...typeDefaults } : DEFAULT_SETTINGS;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (typeof DEFAULT_SETTINGS[key] !== "number") continue;
    const value = storedNumber(s[key]);
    s[key] = Number.isFinite(value) ? value : fallback[key];
  }
  // Sharpness, mask and grain ranges apply to every type; Color FX ranges only to their own type.
  const specs = { ...SHARPNESS_SPECS, ...MASK_SPECS, ...FILM_GRAIN_SPECS, ...(NUMERIC_SPECS[nodeType] || {}) };
  for (const [key, spec] of Object.entries(specs)) s[key] = clamp(s[key], spec.min, spec.max);
  s.all_curves_json = curvesToJson(s.all_curves_json || DEFAULT_CURVES_JSON);
  s.curve_mode = (s.curve_mode === "Linear" ? "Linear" : "Smooth");
  if (!GRAIN_TYPES.includes(s.grain_type)) s.grain_type = "poisson";
  s.grain_chroma = clamp(s.grain_chroma, 0, 1);
  if (raw.saturation_mix === undefined && raw.grain_chroma !== undefined) s.saturation_mix = s.grain_chroma;
  s.grain_chroma = s.saturation_mix;
  return s;
}

// ---------------------------------------------------------------- numeric field helpers

const TYPED_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

// Shortest exact decimal form, never in exponent notation (the parser does not accept it).
export function formatNumeric(value) {
  const text = String(value);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!match) return text;
  const [, sign, lead, rest = "", exponent] = match;
  const digits = lead + rest;
  const point = 1 + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

export function parseNumericInput(text, spec) {
  const normalized = String(text).trim().replace(/−/g, "-").replace(/,/g, ".");
  const typed = TYPED_NUMBER.test(normalized) ? Number(normalized) : NaN;
  if (!Number.isFinite(typed)) return { ok: false, reason: "invalid" };
  if (spec.integer && !Number.isInteger(typed)) return { ok: false, reason: "integer" };
  const value = clamp(typed, spec.min, spec.max) || 0; // "|| 0" turns -0 into 0
  return { ok: true, value, clamped: value !== typed };
}

// What leaving or confirming a field does. Text that still shows the current value is never
// re-judged: a stored value the field would not accept when typed stays as it is.
export function resolveEdit(text, spec, current) {
  if (text === formatNumeric(current)) return { action: "unchanged", value: current, clamped: false };
  const parsed = parseNumericInput(text, spec);
  if (!parsed.ok) return { action: parsed.reason, value: current, clamped: false };
  return { action: parsed.value === current ? "unchanged" : "commit", value: parsed.value, clamped: parsed.clamped };
}

export function rangeLabel(spec) {
  const bound = (value) => formatNumeric(value).replace("-", "−");
  return `${bound(spec.min)} – ${bound(spec.max)}${spec.integer ? " · int" : ""}`;
}

function decimals(value) {
  const text = formatNumeric(value);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

export function stepValue(value, spec, direction, multiplier = 1) {
  const base = spec.integer ? Math.trunc(value) : value;
  const places = Math.min(100, Math.max(decimals(spec.step), decimals(base)));
  const next = Number((base + direction * spec.step * multiplier).toFixed(places));
  return clamp(next, spec.min, spec.max) || 0;
}

export function clampNotice(label, value) {
  return `${label} clamped to ${formatNumeric(value)}`;
}

export function rejectNotice(label, reason, current) {
  const why = reason === "integer" ? "whole numbers only" : "not a number";
  return `${label}: ${why}, kept ${formatNumeric(current)}`;
}

export function composeStatus(message, notice) {
  return notice ? `${notice}. ${message}` : message;
}
