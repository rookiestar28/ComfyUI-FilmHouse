// Settings normalization, numeric-field helpers and preview-source resolution for the APP.
//
// ComfyUI imports every web/**/*.js file as an extension, and the node:test suite loads this file
// from a data: URL, so it must keep having no imports and no side effects at load.

export const PIPELINES = ["Balanced", "USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack"];
export const MODE_COLORS = ["Luma", "RGB"];
export const BLEND_MODES = ["Overlay", "SoftLight"];
export const DEFAULT_CURVES = { rgb: [[0,0],[1,1]], r: [[0,0],[1,1]], g: [[0,0],[1,1]], b: [[0,0],[1,1]] };
export const DEFAULT_CURVES_JSON = JSON.stringify(DEFAULT_CURVES);
export const GRAIN_TYPES = ["gaussian", "poisson", "perlin", "uniform", "laplacian"];
export const GRAIN_MOTIONS = ["Per frame", "Static"];
export const GRAIN_NOISES = ["Legacy", "Fast"];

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
  grain_type: "poisson", grain_motion: "Per frame", grain_noise: "Legacy", grain_amount: 0.18, grain_size: 1.5, grain_softness: 0.20, grain_monochrome: false, grain_chroma: 0.22, saturation_mix: 0.22, adaptive_grain: 0.30, grain_shadow_boost: 0.65, grain_highlight_protect: 0.45, halation_strength: 0, vignette_strength: 0, chromatic_aberration: 0, lens_distortion: 0, grain_seed: 0,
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
  color_fx_film_grain: { grain_type: "poisson", grain_motion: "Per frame", grain_noise: "Legacy", grain_amount: 0.18, grain_size: 1.5, grain_softness: 0.20, grain_monochrome: false, grain_chroma: 0.22, saturation_mix: 0.22, adaptive_grain: 0.30, grain_shadow_boost: 0.65, grain_highlight_protect: 0.45, halation_strength: 0, vignette_strength: 0, chromatic_aberration: 0, lens_distortion: 0, grain_seed: 0 },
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

// Despite the name the result is uniform in [-0.5, 0.5]: the last XOR leaves a signed integer.
function grainRand01(x, y, channel, seed) {
  let n = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(channel | 0, 1442695041) + Math.imul(seed | 0, 1274126177)) >>> 0;
  n ^= n >>> 13;
  n = Math.imul(n, 1274126177) >>> 0;
  n ^= n >>> 16;
  return n / 4294967295;
}

function grainNoise(x, y, channel, seed) {
  // Somme de deux uniformes : distribution triangulaire stable et légère.
  return grainRand01(x, y, channel, seed) + grainRand01(x + 17, y - 31, channel + 7, seed + 101);
}

// One value of the preview's grain, deviation 0.4; approximate, not the render's noise.
export function filmPreviewNoise(x, y, channel, seed, type, luma = 0.5) {
  if (type === "perlin") {
    let amp = 1;
    let total = 0;
    let maxAmp = 0;
    for (let o = 0; o < 4; o++) {
      const scale = 8 / Math.pow(2, o);
      const nx = Math.floor(x / Math.max(1, scale));
      const ny = Math.floor(y / Math.max(1, scale));
      total += grainNoise(nx, ny, channel + o * 11, seed + o * 37) * amp;
      maxAmp += amp;
      amp *= 0.5;
    }
    return total / Math.max(1e-6, maxAmp);
  }
  // The render normalizes every type to one deviation; these match the 0.408 of grainNoise.
  if (type === "uniform") return grainRand01(x, y, channel, seed) * Math.SQRT2;
  if (type === "laplacian") {
    const u = grainRand01(x, y, channel, seed);
    return -Math.sign(u) * Math.log(Math.max(1e-6, 1 - 2 * Math.abs(u))) / Math.sqrt(12);
  }
  if (type === "poisson") {
    const shot = 0.45 + Math.sqrt(clamp(luma, 0, 1)) * 0.55;
    return grainNoise(x, y, channel, seed) * shot;
  }
  return grainNoise(x, y, channel, seed);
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
  if (!GRAIN_MOTIONS.includes(s.grain_motion)) s.grain_motion = "Per frame";
  if (!GRAIN_NOISES.includes(s.grain_noise)) s.grain_noise = "Legacy";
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

// ---------------------------------------------------------------- preview source

// Video loaders whose file sits in the input folder, so the browser can decode its first frame.
const VIDEO_LOADERS = {
  VHS_LoadVideo: "VHS Load Video",
  VHS_LoadVideoFFmpeg: "VHS Load Video FFmpeg",
};

const nodeType = (node) => node?.comfyClass ?? node?.type ?? "";

const widgetValue = (node, name) => node?.widgets?.find((w) => w.name === name)?.value;

// A widget converted to an input keeps its old value: with a link, that value is not what runs.
const isLinked = (node, name) => Boolean(node?.inputs?.some((i) => i.name === name && i.link != null));

// The address of a server route. `client` is the frontend's API client, whose apiURL adds the path
// prefix ComfyUI is served under; without one the route is used as it is.
export function serverUrl(route, client) {
  return typeof client?.apiURL === "function" ? client.apiURL(route) : route;
}

// How the preset list names a preset. `info` is the server's entry for it: its source, and whether it
// replaces a built-in preset. Built-in ones carry no mark.
export function presetLabel(name, info) {
  if (info?.source !== "user") return name;
  return `${name} (${info.overrides_bundled ? "user override" : "user"})`;
}

// A file widget's value ("sub/name.mp4", "name.png [temp]" or an object) as a /view file reference.
// `toUrl` turns the route into the address to load.
function viewFile(value, toUrl = (route) => route) {
  const object = value && typeof value === "object" ? value : null;
  const text = String((object ? object.filename || object.image || object.name : value) ?? "");
  const tagged = /^(.*?) ?\[(input|output|temp)\]$/.exec(text);
  const path = (tagged ? tagged[1] : text).replace(/\\/g, "/");
  const slash = path.lastIndexOf("/");
  const filename = path.slice(slash + 1);
  if (!filename) return null;
  const type = tagged?.[2] || object?.type || "input";
  const subfolder = object?.subfolder || path.slice(0, Math.max(0, slash));
  const route = `/view?filename=${encodeURIComponent(filename)}&type=${encodeURIComponent(type)}&subfolder=${encodeURIComponent(subfolder)}`;
  return { filename, url: toUrl(route) };
}

function nameFromUrl(url) {
  const match = /[?&]filename=([^&]*)/.exec(url);
  if (!match) return "";
  try { return decodeURIComponent(match[1]); } catch (_) { return match[1]; }
}

function videoSource(node, widgetName, loader, origin, toUrl) {
  const file = isLinked(node, widgetName) ? null : viewFile(widgetValue(node, widgetName), toUrl);
  if (!file) return null;
  const number = (name) => Number(widgetValue(node, name)) || 0;
  const params = {
    skipFirstFrames: number("skip_first_frames"),
    startTime: number("start_time"),
    customWidth: number("custom_width"),
    customHeight: number("custom_height"),
    linked: ["skip_first_frames", "start_time", "custom_width", "custom_height"].filter((name) => isLinked(node, name)),
  };
  // <video> cannot decode GIF; an <img> shows its first frame.
  return { kind: "video", url: file.url, name: file.filename, loader, asImage: /\.gif$/i.test(file.filename), params, origin };
}

// The loaders whose MASK output can be worked out from their file.
const MASK_LOADERS = new Set(["LoadImage", "LoadImageOutput", "LoadImageMask"]);

// Their MASK as ComfyUI computes it (nodes.py at the approved host revision): LoadImage and
// LoadImageOutput give 1 - alpha, zeros without alpha; LoadImageMask gives that for "alpha", else the
// chosen color channel. `maskRule` names it for maskFromPixels. From the file itself: the preview a node
// shows may be re-encoded without its alpha.
function maskFileSource(node, type, origin, toUrl = (route) => route) {
  let rule = "inverseAlpha";
  if (type === "LoadImageMask") {
    const channel = widgetValue(node, "channel");
    if (isLinked(node, "channel") || !["alpha", "red", "green", "blue"].includes(channel)) return null;
    if (channel !== "alpha") rule = channel;
  }
  const file = isLinked(node, "image") ? null : viewFile(widgetValue(node, "image"));
  if (!file) return null;
  // A color channel is read without the alpha, which would take the color of transparent pixels from the
  // canvas. A JPEG has none, and re-encoding it could lose its orientation tag.
  const plain = rule === "inverseAlpha" || /\.jpe?g$/i.test(file.filename);
  return { kind: "image", url: toUrl(plain ? file.url : `${file.url}&channel=rgb`), name: file.filename, maskRule: rule, origin };
}

// A mask in [0, 1] from RGBA bytes. Without a rule (the mask of the last run, or what another node
// shows): the alpha when any of it is transparent, else the luminance.
export function maskFromPixels(data, rule) {
  const mask = new Float32Array(data.length / 4);
  const channel = { red: 0, green: 1, blue: 2 }[rule];
  let hasAlpha = false;
  if (!rule) {
    for (let p = 3; p < data.length; p += 4) {
      if (data[p] < 250) { hasAlpha = true; break; }
    }
  }
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (rule === "inverseAlpha") mask[i] = 1 - data[p + 3] / 255;
    else if (channel !== undefined) mask[i] = data[p + channel] / 255;
    else mask[i] = hasAlpha ? data[p + 3] / 255 : (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) / 255;
  }
  return mask;
}

// What feeds `inputName` of `node`: null (nothing connected), {kind: "image"|"video"} with a URL,
// or {kind: "cache"} when only a run of the workflow can show it. `graph.originOf(node, inputName)`
// returns the connected node or null; `graph.fromOutside(node, inputName)`, when given, says that the
// input is connected to the boundary of the node's subgraph; `graph.toUrl(route)`, when given,
// addresses a server route. An image the node already shows keeps its own address.
export function resolvePreviewSource(node, graph, inputName = "image") {
  const origin = graph.originOf(node, inputName);
  if (!origin) return graph.fromOutside?.(node, inputName) ? { kind: "cache", outside: true } : null;
  const type = nodeType(origin);
  const where = { id: origin.id, title: origin.title || type || "node" };
  const cache = { kind: "cache", origin: where };

  if (inputName === "mask" && MASK_LOADERS.has(type)) return maskFileSource(origin, type, where, graph.toUrl) ?? cache;
  if (VIDEO_LOADERS[type]) return videoSource(origin, "video", VIDEO_LOADERS[type], where, graph.toUrl) ?? cache;
  if (type === "GetVideoComponents") {
    const loader = graph.originOf(origin, "video");
    if (nodeType(loader) !== "LoadVideo") return cache;
    return videoSource(loader, "file", "Load Video", where, graph.toUrl) ?? cache;
  }

  const shown = origin.imgs?.[0];
  const url = shown?.currentSrc || shown?.src;
  if (url) return { kind: "image", url, name: nameFromUrl(url), origin: where };
  const file = viewFile(widgetValue(origin, "image"), graph.toUrl);
  return file ? { kind: "image", url: file.url, name: file.filename, origin: where } : cache;
}

// Whether the decoded first frame of the file is the loader's first frame. Rounding crops to the
// format's size multiple count as exact.
export function describeVideoFrame(params, width, height) {
  const linked = (name) => params.linked.includes(name);
  const reasons = [];
  if (linked("skip_first_frames")) reasons.push("loader skip is set by a link");
  else if (params.skipFirstFrames > 0) {
    reasons.push(`loader skips ${params.skipFirstFrames} frame${params.skipFirstFrames === 1 ? "" : "s"}`);
  }
  if (linked("start_time")) reasons.push("loader start is set by a link");
  else if (params.startTime > 0) reasons.push(`loader starts at ${params.startTime} s`);
  const { customWidth, customHeight } = params;
  if (linked("custom_width") || linked("custom_height")) reasons.push("loader size is set by a link");
  else if (customWidth > 0 && customHeight > 0 && Math.abs((height * customWidth) / customHeight - width) >= 1) {
    reasons.push(`loader crops to ${customWidth}×${customHeight}`);
  }
  return { exact: reasons.length === 0, note: reasons.join(", ") };
}

// Decode one frame of a video file in an offscreen element and hand the element to `capture` while it
// is alive. Rejects with `reason` "codec" or "timeout". The element is released in every case.
export function extractFirstVideoFrame(url, capture, options) {
  const { document, startTime = 0, timeoutMs = 8000, setTimeout: after = setTimeout, clearTimeout: cancel = clearTimeout } = options;
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    let timer = null;
    let settled = false;
    const listeners = {};
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      cancel(timer);
      for (const [name, listener] of Object.entries(listeners)) video.removeEventListener(name, listener);
      video.removeAttribute("src");
      video.load(); // drops the buffered file
      settle(value);
    };
    const fail = (reason) => finish(reject, Object.assign(new Error(`video ${reason}: ${url}`), { reason }));
    const grab = () => {
      if (!video.videoWidth || !video.videoHeight) return fail("codec"); // audio only, or an unknown video track
      try {
        finish(resolve, capture(video));
      } catch (error) {
        finish(reject, error);
      }
    };
    listeners.error = () => fail("codec");
    listeners.seeked = grab;
    listeners.loadeddata = () => {
      // Time 0 is already decoded; seeking there may never report "seeked".
      if (!(startTime > 0)) return grab();
      const end = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.001) : startTime;
      video.currentTime = Math.min(startTime, end);
    };
    for (const [name, listener] of Object.entries(listeners)) video.addEventListener(name, listener);
    timer = after(() => fail("timeout"), timeoutMs);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.src = url;
  });
}

const FAILURES = {
  codec: "cannot be decoded here (codec)",
  timeout: "took too long to decode",
  load: "cannot be loaded here",
};

// The token an executed node reports, or null. A run that ends while its workflow is not the active
// tab delivers none.
export function previewToken(output) {
  return output?.orion4d_fxmax_preview?.[0]?.token || null;
}

// Where the APP reads a node's server cache: this node's own run while its token is still stored,
// else the latest run of the node id (a deprecated route, which may serve another workflow's run).
// The server knows a run by its execution id, and inside a subgraph node.id is only the local number:
// that route could then show nothing but another node's run, so such a node gets null instead.
export async function previewCacheRoot(backend, nodeId, token, isStored, inRootGraph = true) {
  if (token) {
    const own = `${backend}/preview/${encodeURIComponent(token)}`;
    if (await isStored(`${own}/status`)) return own;
  }
  return inRootGraph ? `${backend}/image/${encodeURIComponent(nodeId)}` : null;
}

// Where the server says what it stores under a cache root, the source size of the frame included.
export function previewStatusUrl(root) {
  return root.includes("/preview/") ? `${root}/status` : root.replace("/image/", "/status/");
}

// Preview pixels per render pixel: what the settings measured in pixels are multiplied by.
export function previewScale(previewWidth, frame) {
  return frame?.width > 0 ? previewWidth / (frame.width * (frame.renderScale ?? 1)) : 1;
}

// Render pixels per file pixel of a video loader with a custom size; it scales to cover, then crops.
// A linked size is unknown here, and the source row already says so.
function loaderScale({ customWidth, customHeight, linked }, width, height) {
  if (linked.includes("custom_width") || linked.includes("custom_height")) return 1;
  return Math.max(customWidth > 0 ? customWidth / width : 0, customHeight > 0 ? customHeight / height : 0) || 1;
}

// The frame the APP should show and the text of its source row. The selected file wins over the
// server cache: the cache holds the last run's input, which may be a file selected earlier.
// Each injected loader resolves to {data, width, height} or rejects.
export async function loadPreviewFrame(source, { loadImage, loadVideo, loadCache }) {
  let failure = "";
  if (source?.kind === "image" || source?.kind === "video") {
    try {
      const still = source.kind === "image" || source.asImage;
      let frame = still ? await loadImage(source.url) : await loadVideo(source.url, source.params.startTime);
      if (source.kind === "image") {
        const label = source.name ? `Connected image · ${source.name}` : "Connected image";
        return { frame, row: { tone: "exact", label, badge: "" } };
      }
      const { exact, note } = describeVideoFrame(source.params, frame.width, frame.height);
      const renderScale = loaderScale(source.params, frame.width, frame.height);
      if (renderScale !== 1) frame = { ...frame, renderScale };
      const label = `First frame · ${source.name}`;
      return exact
        ? { frame, row: { tone: "exact", label: `${label} (${source.loader})`, badge: "" } }
        : { frame, row: { tone: "approximate", label: `${label} · ${note}`, badge: "Approximate" } };
    } catch (error) {
      const reason = source.kind === "image" || source.asImage ? "load" : error?.reason || "codec";
      failure = `${source.name || "Connected image"} ${FAILURES[reason] || FAILURES.codec}`;
    }
  }

  let frame = null;
  try { frame = await loadCache(); } catch (_) { frame = null; }
  if (frame) {
    if (failure) return { frame, row: { tone: "fallback", label: `${failure} · frame 0 from last run`, badge: "Fallback" } };
    let from = source?.origin ? ` · ${source.origin.title} (#${source.origin.id})` : "";
    if (source?.outside) from = " · input from outside this subgraph";
    return { frame, row: { tone: "cached", label: `Frame 0 from last run${from}`, badge: "Cached" } };
  }
  let label = "No input connected";
  if (failure) label = `${failure} · queue the workflow once`;
  else if (source?.outside) label = "Input from outside this subgraph · queue the workflow once";
  else if (source) label = "Video decoder output · queue the workflow once";
  return { frame: null, row: { tone: "none", label, badge: "No preview" } };
}

// ---------------------------------------------------------------- exact preview

// The file and the settings a loader source was read with, to tell whether it still is what a run
// read; "" for a source that is not a file, null where it cannot be told. A file overwritten under the
// same name is not noticed.
export function sourceIdentity(source) {
  if (source?.kind !== "image" && source?.kind !== "video") return "";
  if (source.params?.linked.length) return null;
  const query = new URLSearchParams(source.url.slice(source.url.indexOf("?") + 1));
  const filename = query.get("filename");
  const file = filename ? [filename, query.get("subfolder") ?? "", query.get("type") ?? ""] : [source.url];
  return JSON.stringify([source.kind, ...file, source.maskRule ?? "", source.params ?? null]);
}

// Why the server's render of the stored frame cannot stand for the pictures on screen; "" when it can.
// `recorded` is what the run that gave `token` read. `tone` is the source row's, for the image.
export function exactRefusal({ token, recorded, tone, image, mask, maskFromFile }) {
  if (!token) return "Run once for exact preview";
  // The first frame of a video that is not the loader's first frame: another run does not change that.
  if (tone === "approximate") return "The loader changes this frame";
  const unchanged = (name, source) => {
    const now = sourceIdentity(source);
    return now !== null && recorded?.token === token && recorded[name] === now;
  };
  const frameStored = tone === "cached" || tone === "fallback";
  if ((!frameStored && !unchanged("image", image)) || (maskFromFile && !unchanged("mask", mask))) {
    return "Run again for exact preview";
  }
  return "";
}

// The render route of a cache root; a node-id root has none.
export function previewRenderUrl(root) {
  return root?.includes("/preview/") ? root.replace("/preview/", "/render/") : null;
}

// How much smaller than the source the previewed frame is, such as 1:4.
export function scaleLabel(previewWidth, sourceWidth) {
  const ratio = sourceWidth > previewWidth ? sourceWidth / previewWidth : 1;
  const near = Math.round(ratio);
  return `1:${Math.abs(ratio - near) < 0.05 ? near : ratio.toFixed(1)}`;
}

// One exact render at a time: a newer request waits for the one in flight and replaces any other that
// waits. The answer to a request that was followed by another, or cancelled, is dropped.
export function createExactQueue({ render, apply, fail }) {
  let latest = 0;
  let waiting = null;
  let running = false;
  async function pump() {
    if (running || !waiting) return;
    const { id, body } = waiting;
    waiting = null;
    running = true;
    try {
      const result = await render(body);
      if (id === latest) apply(result);
    } catch (error) {
      if (id === latest) fail(error);
    } finally {
      running = false;
      pump();
    }
  }
  return {
    request(body) { latest += 1; waiting = { id: latest, body }; pump(); },
    cancel() { latest += 1; waiting = null; },
  };
}

// ---------------------------------------------------------------- APP presentation

// Colors of the approved APP design; fieldBorder and range carry the owner's contrast fixes. The APP
// sets each as a --ppx-* custom property on its root, and node:test checks the contrast pairs.
export const APP_TOKENS = Object.freeze({
  panel: "#15171c", panelBorder: "#2a2e37", sidebar: "#111317", bar: "#121419", canvas: "#0c0d10", dot: "#1a1d23",
  field: "#1b1e25", fieldHover: "#1f232b", fieldBorder: "#596275", fieldBorderHover: "#7a8396",
  divider: "#22262e", dividerStrong: "#262a33", sectionLine: "#1d2027", buttonBorder: "#343a46", raised: "#2c313c",
  text: "#e6e9ef", bright: "#f2f4f8", label: "#d5dae3", buttonText: "#dfe3ea", ghostText: "#c9cfd9",
  soft: "#aeb5c1", iconText: "#b9c0cc", chipText: "#9aa3b2", title: "#8e97a8", muted: "#8b94a5", range: "#7d8697",
  accent: "#6ea8fe", accentText: "#0b1220", ring: "rgba(110,168,254,.28)", info: "#9cc2ff", infoBorder: "#2c4570",
  modified: "#f2b14c", modifiedBorder: "#b07a2a", approximateBorder: "#5c4521", ok: "#5fcf8a",
  invalid: "#ff6b6b", invalidText: "#ff8a8a", invalidRing: "rgba(255,107,107,.22)",
  primary: "#e9edf5", primaryText: "#0f1218",
});

// Each control: `label` is the visible text; `name`, when the label is shortened by its section title,
// is the full one that the clamp and reject notices use.
const control = (kind, key, label, name, options) => ({
  kind, key, label, ...(name ? { name } : {}), ...(options ? { options } : {}),
});
const number = (key, label, name) => control("number", key, label, name);
const toggle = (key, label, name) => control("switch", key, label, name);
const select = (key, label, options, name) =>
  control("select", key, label, name, options.map((option) => (Array.isArray(option) ? option : [option, option])));
const section = (id, title, controls, open = true) => ({ id, title, open, controls });

const MASK = section("mask", "Mask", [
  select("invert_mask", "Mask", [["No", "Normal"], ["Yes", "Inverted"]]),
  number("mask_blur", "Blur", "Mask blur"),
  number("mask_opacity", "Opacity", "Mask opacity"),
], false);

const COLOR_MODE = select("mode_color", "Color mode",
  MODE_COLORS.map((value) => [value, value === "Luma" ? "Luma / luminance" : "RGB / color"]));
const GENERAL = section("general", "General", [COLOR_MODE]);
const TEXTURE = section("texture", "Texture", [
  number("texture_strength", "Strength", "Texture"),
  number("texture_radius", "Radius", "Texture radius"),
]);
const CLARITY = section("clarity", "Clarity", [
  number("clarity_strength", "Strength", "Clarity"),
  number("clarity_radius", "Radius", "Clarity radius"),
  number("midtone_softness", "Midtone softness"),
]);
const UNSHARP = section("unsharp", "Unsharp mask", [
  number("sharpen_amount", "Amount", "Sharpen"),
  number("sharpen_radius", "Radius", "Sharpen radius"),
  number("threshold", "Threshold"),
]);
const SMART = section("smart", "Smart sharpen", [
  number("smart_amount", "Amount", "Smart amount"),
  number("smart_radius", "Radius", "Smart radius"),
  number("reduce_noise", "Reduce noise"),
  number("fade_shadows", "Fade shadows"),
  number("fade_highlights", "Fade highlights"),
]);
const HIGH_PASS = section("highpass", "High pass", [
  number("highpass_amount", "Amount", "High pass"),
  number("highpass_radius", "Radius", "High pass radius"),
  select("highpass_blend", "Blend", BLEND_MODES, "High pass blend"),
  number("highpass_opacity", "Opacity", "High pass opacity"),
]);

const layout = (appName, category, sections, icon = "star") => ({ appName, category, icon, sections: [...sections, MASK] });
const color = (appName, category, sections) => layout(appName, `Color · ${category}`, sections, "film");

// The APP sidebar of every node type, in the order it is shown.
export const APP_LAYOUTS = Object.freeze({
  sharpnessmax: layout("Sharpness", "Detail · Texture, Clarity, Unsharp mask", [
    section("general", "General", [select("pipeline", "Pipeline", PIPELINES), COLOR_MODE]),
    TEXTURE, CLARITY, UNSHARP, SMART, HIGH_PASS,
  ]),
  clarity: layout("Clarity", "Detail · Local contrast", [GENERAL, CLARITY]),
  texture: layout("Texture", "Detail · Fine detail", [GENERAL, TEXTURE]),
  smart_sharpen: layout("Smart Sharpen", "Detail · Edge-aware sharpening", [SMART]),
  unsharp_mask: layout("Unsharp Mask", "Detail · Sharpening", [GENERAL, UNSHARP]),
  high_pass: layout("High Pass", "Detail · High pass sharpening", [GENERAL, HIGH_PASS]),
  color_fx_channel_mixer: color("Channel Mixer", "Channel mixing", [section("channel_mixer", "Channel mixer", [
    select("output_channel", "Output channel", ["Red", "Green", "Blue"]),
    number("red_source", "Red source"), number("green_source", "Green source"), number("blue_source", "Blue source"),
    number("constant", "Constant"),
    toggle("monochrome", "Monochrome"), toggle("preserve_luminosity", "Preserve luminosity"),
  ])]),
  color_fx_color_balance: color("Color Balance", "Tone ranges", [section("color_balance", "Color balance", [
    select("adjust_type", "Tone range", ["shadows", "midtones", "highlights"]),
    number("cyan_red", "Cyan / Red"), number("magenta_green", "Magenta / Green"), number("yellow_blue", "Yellow / Blue"),
    toggle("preserve_luminosity", "Preserve luminosity"),
  ])]),
  color_fx_css_filters: color("CSS Filters", "Filter effects", [section("css_filters", "CSS filters", [
    number("blur", "Blur"), number("brightness", "Brightness"), number("contrast", "Contrast"),
    number("saturate", "Saturate"), number("grayscale", "Grayscale"), number("sepia", "Sepia"),
    number("hue_rotate", "Hue rotate"), number("invert", "Invert"),
  ])]),
  color_fx_dctl_tone_mapper: color("DCTL Tone Mapper", "Tone mapping", [
    section("tone", "Tone", [
      select("mode", "Mode", ["Filmic Soft", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish"]),
      number("exposure", "Exposure"), number("contrast", "Contrast"), number("pivot", "Pivot"),
      number("highlight_rolloff", "Highlight rolloff"), number("shadow_lift", "Shadow lift"),
      number("black_floor", "Black floor"),
    ]),
    section("color", "Color", [number("saturation", "Saturation"), number("strength", "Strength")]),
  ]),
  color_fx_hsl: color("HSL", "Hue, saturation, lightness", [
    section("adjust", "Adjust", [
      select("target", "Target", ["Master", "Reds", "Yellows", "Greens", "Cyans", "Blues", "Magentas"]),
      number("hue", "Hue"), number("saturation", "Saturation"), number("lightness", "Lightness"),
    ]),
    section("colorize", "Colorize", [
      toggle("colorize", "Colorize"),
      number("colorize_hue", "Hue", "Colorize hue"),
      number("colorize_saturation", "Saturation", "Colorize saturation"),
    ]),
  ]),
  color_fx_matrix_3x3: color("Matrix 3x3", "Matrix transform", [
    section("matrix", "Matrix", ["m00", "m01", "m02", "m10", "m11", "m12", "m20", "m21", "m22"].map((key) => number(key, key))),
    section("offset", "Offset and strength", [
      number("offset_r", "Offset R"), number("offset_g", "Offset G"), number("offset_b", "Offset B"),
      number("strength", "Strength"),
    ]),
  ]),
  color_fx_photo_filter: color("Photo Filter", "Tint", [section("photo_filter", "Photo filter", [
    control("color", "color_hex", "Filter color"), number("density", "Density"),
    toggle("preserve_luminosity", "Preserve luminosity"),
  ])]),
  color_fx_vibrance: color("Vibrance", "Saturation", [section("vibrance", "Vibrance", [
    number("vibrance", "Vibrance"), number("saturation", "Saturation"),
    toggle("protect_skin_tones", "Protect skin tones"), number("strength", "Strength"),
  ])]),
  color_fx_curves: color("Curves", "Tone curves", [section("curves", "Curves", [
    select("curve_mode", "Curve mode", ["Linear", "Smooth"]),
    control("curves", "all_curves_json", "Curve editor"),
  ])]),
  color_fx_film_grain: color("Film Grain", "Film emulation", [
    section("grain", "Grain", [
      select("grain_type", "Grain type", GRAIN_TYPES),
      select("grain_motion", "Motion", GRAIN_MOTIONS),
      select("grain_noise", "Noise", GRAIN_NOISES),
      number("grain_amount", "Amount", "Grain amount"),
      number("grain_size", "Size", "Grain size"),
      number("grain_softness", "Softness", "Grain softness"),
      toggle("grain_monochrome", "Monochrome", "Monochrome grain"),
      number("saturation_mix", "Saturation mix"),
    ]),
    section("tone_response", "Tone response", [
      number("adaptive_grain", "Adaptive grain"),
      number("grain_shadow_boost", "Shadow boost"),
      number("grain_highlight_protect", "Highlight protect"),
    ]),
    section("optics", "Optics", [
      number("halation_strength", "Halation"), number("vignette_strength", "Vignette"),
      number("chromatic_aberration", "Chromatic aberration"), number("lens_distortion", "Lens distortion"),
    ]),
    section("seed", "Seed", [number("grain_seed", "Seed")]),
  ]),
});

// The accessible name of a control: its full name, which must contain the visible label (WCAG 2.5.3).
export function accessibleName({ label, name = label }) {
  return name.toLowerCase().includes(label.toLowerCase()) ? name : `${name} ${label.toLowerCase()}`;
}

// The one clamp or reject notice on screen, inside the section that owns the field. The elements are
// live regions from the start, so a later text is announced.
export function createNoticeBoard() {
  const slots = new Map();
  const clear = () => { for (const element of slots.values()) element.textContent = ""; };
  return {
    clear,
    add(id, element) {
      element.setAttribute("role", "status");
      element.setAttribute("aria-live", "polite");
      slots.set(id, element);
    },
    show(id, text, tone = "info") {
      clear();
      const element = slots.get(id);
      if (!element) return;
      element.dataset.tone = tone;
      element.textContent = text;
    },
  };
}

// One line for a preset that does not exist here and was replaced by another; "" when none was.
export function presetFallbackNotice(missing, substituted) {
  if (!missing || !substituted || missing === substituted) return "";
  return `Preset “${missing}” was not found. Showing “${substituted}” instead.`;
}

// Status-bar sizes. A cached frame is already downscaled, so its original size is unknown.
export function resolutionLabel(tone, natural, preview) {
  if (!preview) return "No cached frame yet";
  const shown = `preview ${preview.width} × ${preview.height}`;
  if (tone === "cached" || tone === "fallback") return shown;
  return `${natural.width} × ${natural.height} → ${shown}`;
}

// The card in place of the preview when there is no frame to show.
export function emptyState(source) {
  const note = "Settings stay editable meanwhile.";
  const after = "Queue the workflow once; the preview then shows frame 0 of the batch.";
  if (!source) {
    return { title: "No input connected", lead: "Connect an image or video input, then open the APP again.", strong: "", tail: "", note };
  }
  if (source.outside) {
    const lead = `This input is connected outside the subgraph, so there is nothing to show before a run. ${after}`;
    return { title: "Input from outside the subgraph", lead, strong: "", tail: "", note };
  }
  if (source.kind !== "cache") {
    const what = source.name || "The connected image";
    return { title: "Preview not available", lead: `${what} could not be shown here. ${after}`, strong: "", tail: "", note };
  }
  return {
    title: "Video decoder output",
    lead: "This input comes from ",
    strong: `${source.origin.title} (#${source.origin.id})`,
    tail: `, which has no frames until the workflow runs. ${after}`,
    note,
  };
}
