import { app } from "../../scripts/app.js";

const EXTENSION_NAME = "Orion4D.FXMax";
const BACKEND_BASE = "/orion4d_fxmax";
const PIPELINES = ["Balanced", "USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack"];
const MODE_COLORS = ["Luma", "RGB"];
const BLEND_MODES = ["Overlay", "SoftLight"];
const CURVE_CHANNELS = ["rgb", "r", "g", "b"];
const CURVE_LABELS = { rgb: "RGB", r: "Red", g: "Green", b: "Blue" };
const CURVE_COLORS = { rgb: "rgba(255,220,0,1)", r: "rgba(255,80,80,1)", g: "rgba(80,230,80,1)", b: "rgba(80,130,255,1)" };
const DEFAULT_CURVES = { rgb: [[0,0],[1,1]], r: [[0,0],[1,1]], g: [[0,0],[1,1]], b: [[0,0],[1,1]] };
const DEFAULT_CURVES_JSON = JSON.stringify(DEFAULT_CURVES);
const GRAIN_TYPES = ["gaussian", "poisson", "perlin"];

const DEFAULT_SETTINGS = {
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

const NODE_SPECS = {
  Orion4D_FXMax: {
    nodeType: "sharpnessmax",
    title: "Orion4D · SharpnessMax APP",
    folder: "Sharpness_SharpnessMax",
    controls: ["pipeline", "mode_color", "texture", "clarity", "unsharp", "smart", "highpass", "mask"],
  },
  Orion4D_FXMax_Clarity: {
    nodeType: "clarity",
    title: "Orion4D · Clarity APP",
    folder: "Sharpness_Clarity",
    controls: ["mode_color", "clarity", "mask"],
  },
  Orion4D_FXMax_Texture: {
    nodeType: "texture",
    title: "Orion4D · Texture APP",
    folder: "Sharpness_Texture",
    controls: ["mode_color", "texture", "mask"],
  },
  Orion4D_FXMax_SmartSharpen: {
    nodeType: "smart_sharpen",
    title: "Orion4D · Smart Sharpen APP",
    folder: "Sharpness_SmartSharpen",
    controls: ["smart", "mask"],
  },
  Orion4D_FXMax_UnsharpMask: {
    nodeType: "unsharp_mask",
    title: "Orion4D · Unsharp Mask APP",
    folder: "Sharpness_UnsharpMask",
    controls: ["mode_color", "unsharp", "mask"],
  },
  Orion4D_FXMax_HighPass: {
    nodeType: "high_pass",
    title: "Orion4D · High Pass APP",
    folder: "Sharpness_HighPass",
    controls: ["mode_color", "highpass", "mask"],
  },
  Orion4D_FXMax_ChannelMixer: { nodeType: "color_fx_channel_mixer", title: "Orion4D · Channel Mixer APP", folder: "color_fx_channel_mixer", controls: ["channel_mixer", "mask"] },
  Orion4D_FXMax_ColorBalance: { nodeType: "color_fx_color_balance", title: "Orion4D · Color Balance APP", folder: "color_fx_color_balance", controls: ["color_balance", "mask"] },
  Orion4D_FXMax_CSSFilters: { nodeType: "color_fx_css_filters", title: "Orion4D · CSS Filters APP", folder: "color_fx_css_filters", controls: ["css_filters", "mask"] },
  Orion4D_FXMax_DCTLToneMapper: { nodeType: "color_fx_dctl_tone_mapper", title: "Orion4D · DCTL Tone Mapper APP", folder: "color_fx_dctl_tone_mapper", controls: ["dctl_tone_mapper", "mask"] },
  Orion4D_FXMax_HSL: { nodeType: "color_fx_hsl", title: "Orion4D · HSL APP", folder: "color_fx_hsl", controls: ["hsl", "mask"] },
  Orion4D_FXMax_Matrix3x3: { nodeType: "color_fx_matrix_3x3", title: "Orion4D · Matrix 3x3 APP", folder: "color_fx_matrix_3x3", controls: ["matrix_3x3", "mask"] },
  Orion4D_FXMax_PhotoFilter: { nodeType: "color_fx_photo_filter", title: "Orion4D · Photo Filter APP", folder: "color_fx_photo_filter", controls: ["photo_filter", "mask"] },
  Orion4D_FXMax_Vibrance: { nodeType: "color_fx_vibrance", title: "Orion4D · Vibrance APP", folder: "color_fx_vibrance", controls: ["vibrance", "mask"] },
  Orion4D_FXMax_Curves: { nodeType: "color_fx_curves", title: "Orion4D · Curves APP", folder: "color_fx_curves", controls: ["curves", "mask"] },
  Orion4D_FXMax_FilmGrain: { nodeType: "color_fx_film_grain", title: "Orion4D · Film Grain APP", folder: "filters_film_grain", controls: ["film_grain", "mask"] },
};

const DEFAULT_SETTINGS_BY_TYPE = {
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

function getSpecForNode(node) {
  return NODE_SPECS[node?.comfyClass || node?.type] || NODE_SPECS.Orion4D_FXMax;
}

function widget(node, name) {
  return node.widgets?.find((w) => w.name === name);
}

function getWidgetValue(node, name, fallback) {
  const w = widget(node, name);
  return w ? w.value : fallback;
}

function setWidgetValue(node, name, value) {
  const w = widget(node, name);
  if (!w) return;
  w.value = value;
  if (w.callback) w.callback(value, app.canvas, node, undefined);
  node.setDirtyCanvas(true, true);
  app.graph.setDirtyCanvas(true, true);
}

function hideRawSettingsWidget(node) {
  const w = widget(node, "raw_settings");
  if (!w) return;
  w.serialize = true;
  w.hidden = true;
  w.type = "hidden";
  w.computeSize = () => [0, 0];
  w.draw = () => {};
  w.name = "raw_settings";
  if (w.inputEl) w.inputEl.style.display = "none";
  if (w.element) w.element.style.display = "none";
  try { node.setDirtyCanvas?.(true, true); } catch (_) {}
}

function makeEmbeddedSettingsPayload(nodeType, presetName, settings) {
  return {
    version: 6,
    node_type: nodeType,
    preset: presetName || "",
    settings: normalizeSettings(settings || {}, nodeType),
  };
}

function readEmbeddedSettings(node, nodeType) {
  const w = widget(node, "raw_settings");
  const raw = String(w?.value || "").trim();
  if (!raw) return null;
  try {
    const payload = JSON.parse(raw);
    const settings = payload && typeof payload === "object" && payload.settings && typeof payload.settings === "object"
      ? payload.settings
      : payload;
    if (!settings || typeof settings !== "object") return null;
    return {
      node_type: payload.node_type || nodeType,
      preset: payload.preset || getWidgetValue(node, "preset", ""),
      settings: normalizeSettings(settings, nodeType),
    };
  } catch (err) {
    console.warn("[Orion4D_FXMax] Invalid raw_settings JSON ignored:", err);
    return null;
  }
}

function stableSettingsString(settings, nodeType) {
  const normalized = normalizeSettings(settings || {}, nodeType);
  return JSON.stringify(normalized, Object.keys(normalized).sort());
}

function settingsAreEqual(a, b, nodeType) {
  return stableSettingsString(a || {}, nodeType) === stableSettingsString(b || {}, nodeType);
}

function ensureSelectOption(select, value) {
  if (!select || !value) return;
  const exists = Array.from(select.options || []).some((opt) => opt.value === value);
  if (!exists) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = value;
    select.appendChild(opt);
  }
}

function writeEmbeddedSettings(node, nodeType, presetName, settings) {
  const w = widget(node, "raw_settings");
  if (!w) return;
  const payload = makeEmbeddedSettingsPayload(nodeType, presetName, settings);
  w.value = JSON.stringify(payload);
  try { w.callback?.(w.value, app.canvas, node, undefined); } catch (_) {}
  forceComfyRefreshAfterPresetSave(node);
}

function embeddedSettingsMatchesPreset(node, nodeType, presetName) {
  const embedded = readEmbeddedSettings(node, nodeType);
  if (!embedded) return false;
  if (embedded.node_type && embedded.node_type !== nodeType) return false;
  return String(embedded.preset || "") === String(presetName || "");
}

async function syncEmbeddedSettingsFromSelectedPreset(node, spec, presetName) {
  const nodeType = spec?.nodeType || "sharpnessmax";
  const name = String(presetName || getWidgetValue(node, "preset", "") || "");
  if (!name || node.__o4dFxMaxAppIsWritingPreset) return;
  if (embeddedSettingsMatchesPreset(node, nodeType, name)) return;
  try {
    const payload = await getPreset(nodeType, name);
    writeEmbeddedSettings(node, nodeType, payload.name || name, payload.settings || {});
    node.__o4dSharpnessPresetDirty = false;
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
  } catch (err) {
    console.warn(`[Orion4D_FXMax] Unable to sync raw_settings from preset ${name}:`, err);
  }
}

function bindPresetWidgetToEmbeddedSettings(node, spec) {
  const w = widget(node, "preset");
  if (!w || w.__o4dFxMaxPresetSyncBound) return;
  const oldCallback = w.callback;
  w.callback = function(value, ...args) {
    const result = oldCallback?.call(this, value, ...args);
    const selected = value ?? this.value;
    setTimeout(() => syncEmbeddedSettingsFromSelectedPreset(node, spec, selected), 0);
    return result;
  };
  w.__o4dFxMaxPresetSyncBound = true;
  setTimeout(() => syncEmbeddedSettingsFromSelectedPreset(node, spec, w.value), 250);
}

function ensurePresetOption(node, presetName) {
  const w = widget(node, "preset");
  if (!w || !presetName) return;
  if (!w.options) w.options = {};
  const values = Array.isArray(w.options.values) ? w.options.values : [];
  if (!values.includes(presetName)) {
    w.options.values = [...values, presetName];
  }
}

function updatePresetWidgetOptions(node, presets, selected) {
  const w = widget(node, "preset");
  if (!w) return;
  if (w.options) w.options.values = [...presets];
  if (selected && !w.options.values.includes(selected)) {
    w.options.values.push(selected);
  }
  if (!w.options.values.includes(w.value) || selected) {
    w.value = selected && w.options.values.includes(selected) ? selected : w.options.values[0];
    if (w.callback) w.callback(w.value, app.canvas, node, undefined);
  }
  node.setDirtyCanvas(true, true);
  app.graph.setDirtyCanvas(true, true);
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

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


function cloneDefaultCurves() {
  return JSON.parse(JSON.stringify(DEFAULT_CURVES));
}

function normalizeCurvePoints(points) {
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

function parseCurvesPayload(value) {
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

function curvesToJson(curves) {
  const c = parseCurvesPayload(curves);
  return JSON.stringify(c);
}

function curveLut(points, mode = "Smooth") {
  const pts = normalizeCurvePoints(points);
  const lut = new Float32Array(256);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    while (j < pts.length - 2 && x > pts[j + 1][0]) j++;
    const p1 = pts[j], p2 = pts[Math.min(j + 1, pts.length - 1)];
    const span = Math.max(1e-6, p2[0] - p1[0]);
    const t = clamp((x - p1[0]) / span, 0, 1);
    if (mode === "Smooth" && pts.length > 2) {
      const p0 = pts[Math.max(0, j - 1)];
      const p3 = pts[Math.min(pts.length - 1, j + 2)];
      const t2 = t * t, t3 = t2 * t;
      const y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      lut[i] = clamp(y, 0, 1);
    } else {
      lut[i] = clamp(p1[1] + (p2[1] - p1[1]) * t, 0, 1);
    }
  }
  return lut;
}

function buildCurvesApplier(curves, mode = "Smooth") {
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


function encodePresetName(name) {
  return encodeURIComponent(name || "");
}

async function fetchJSON(url, options = {}) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(await res.text());
  return await res.json();
}

async function listPresets(nodeType = "sharpnessmax") {
  return await fetchJSON(`${BACKEND_BASE}/presets/${encodeURIComponent(nodeType)}?t=${Date.now()}`);
}

async function getPreset(nodeType, name) {
  return await fetchJSON(`${BACKEND_BASE}/preset/${encodeURIComponent(nodeType)}/${encodePresetName(name)}?t=${Date.now()}`);
}

async function savePreset(nodeType, name, settings) {
  return await fetchJSON(`${BACKEND_BASE}/preset/${encodeURIComponent(nodeType)}/${encodePresetName(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings }),
  });
}

async function deletePreset(nodeType, name) {
  return await fetchJSON(`${BACKEND_BASE}/preset/${encodeURIComponent(nodeType)}/${encodePresetName(name)}`, { method: "DELETE" });
}

function normalizeSettings(raw = {}, nodeType = "sharpnessmax") {
  const s = { ...DEFAULT_SETTINGS, ...(DEFAULT_SETTINGS_BY_TYPE[nodeType] || {}), ...raw };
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
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (typeof DEFAULT_SETTINGS[key] === "number") s[key] = Number.isFinite(Number(s[key])) ? Number(s[key]) : DEFAULT_SETTINGS[key];
  }
  s.texture_strength = clamp(s.texture_strength, -1, 1);
  s.texture_radius = clamp(s.texture_radius, 0.3, 10);
  s.clarity_strength = clamp(s.clarity_strength, -1, 1);
  s.clarity_radius = clamp(s.clarity_radius, 1, 200);
  s.midtone_softness = clamp(s.midtone_softness, 0.05, 0.5);
  s.sharpen_amount = clamp(s.sharpen_amount, 0, 5);
  s.sharpen_radius = clamp(s.sharpen_radius, 0, 50);
  s.threshold = clamp(s.threshold, 0, 0.2);
  s.smart_amount = clamp(s.smart_amount, 0, 5);
  s.smart_radius = clamp(s.smart_radius, 0, 50);
  s.reduce_noise = clamp(s.reduce_noise, 0, 1);
  s.fade_shadows = clamp(s.fade_shadows, 0, 1);
  s.fade_highlights = clamp(s.fade_highlights, 0, 1);
  s.highpass_amount = clamp(s.highpass_amount, 0, 3);
  s.highpass_radius = clamp(s.highpass_radius, 0, 100);
  s.highpass_opacity = clamp(s.highpass_opacity, 0, 1);
  s.mask_blur = clamp(s.mask_blur, 0, 100);
  s.mask_opacity = clamp(s.mask_opacity, 0, 1);
  s.all_curves_json = curvesToJson(s.all_curves_json || DEFAULT_CURVES_JSON);
  s.curve_mode = (s.curve_mode === "Linear" ? "Linear" : "Smooth");
  if (!GRAIN_TYPES.includes(s.grain_type)) s.grain_type = "poisson";
  s.grain_amount = clamp(s.grain_amount, 0, 1);
  s.grain_size = clamp(s.grain_size, 0.5, 16);
  s.grain_softness = clamp(s.grain_softness, 0, 3);
  s.grain_chroma = clamp(s.grain_chroma, 0, 1);
  if (raw.saturation_mix === undefined && raw.grain_chroma !== undefined) s.saturation_mix = s.grain_chroma;
  s.saturation_mix = clamp(s.saturation_mix, 0, 1);
  s.grain_chroma = s.saturation_mix;
  s.adaptive_grain = clamp(s.adaptive_grain, 0, 2);
  s.grain_shadow_boost = clamp(s.grain_shadow_boost, 0, 2);
  s.grain_highlight_protect = clamp(s.grain_highlight_protect, 0, 1);
  s.halation_strength = clamp(s.halation_strength, 0, 1);
  s.vignette_strength = clamp(s.vignette_strength, 0, 1);
  s.chromatic_aberration = clamp(s.chromatic_aberration, 0, 5);
  s.lens_distortion = clamp(s.lens_distortion, -0.5, 0.5);
  s.grain_seed = clamp(s.grain_seed, 0, 999999);
  return s;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Unable to load ${url}`));
    img.src = url;
  });
}

function getGraphLink(linkId) {
  if (linkId === undefined || linkId === null || !app.graph?.links) return null;
  return app.graph.links[linkId] ?? app.graph.links.get?.(linkId) ?? null;
}

function getUpstreamImageSource(node, inputName = "image") {
  const input = node.inputs?.find((i) => i.name === inputName) || (inputName === "image" ? node.inputs?.[0] : null);
  if (!input?.link) return null;

  const link = getGraphLink(input.link);
  if (!link) return null;

  const originNode = app.graph?.getNodeById?.(link.origin_id);
  if (!originNode) return null;

  const img = originNode.imgs?.[0];
  if (img?.currentSrc || img?.src) return img.currentSrc || img.src;

  const imageWidget = originNode.widgets?.find((w) => w.name === "image");
  const value = imageWidget?.value;
  const filename = typeof value === "object" ? (value.filename || value.image || value.name) : value;
  if (!filename) return null;

  const type = value?.type || "input";
  const subfolder = value?.subfolder || "";
  return `/view?filename=${encodeURIComponent(filename)}&type=${encodeURIComponent(type)}&subfolder=${encodeURIComponent(subfolder)}`;
}

function fitRect(srcW, srcH, dstW, dstH, zoom = 1, panX = 0, panY = 0) {
  const scale = Math.min(dstW / srcW, dstH / srcH) * zoom;
  const w = srcW * scale;
  const h = srcH * scale;
  return { x: (dstW - w) / 2 + panX, y: (dstH - h) / 2 + panY, w, h, scale };
}

function imageDataFromImage(img, maxSize = 1024) {
  const ratio = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * ratio));
  const h = Math.max(1, Math.round(img.naturalHeight * ratio));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

function maskDataFromImage(img, w, h) {
  if (!img) return null;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const mask = new Float32Array(w * h);
  let hasAlpha = false;
  for (let p = 3; p < data.length; p += 4) {
    if (data[p] < 250) { hasAlpha = true; break; }
  }
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    mask[i] = hasAlpha ? data[p + 3] / 255 : (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) / 255;
  }
  return mask;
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
  return new ImageData(out, w, h);
}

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

function applyMask(base, effect, maskFloat, settings, w, h) {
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

function grainRand01(x, y, channel, seed) {
  let n = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(channel | 0, 1442695041) + Math.imul(seed | 0, 1274126177)) >>> 0;
  n ^= n >>> 13;
  n = Math.imul(n, 1274126177) >>> 0;
  n ^= n >>> 16;
  return n / 4294967295;
}

function grainNoise(x, y, channel, seed) {
  // Somme de deux uniformes : distribution triangulaire stable et légère.
  return (grainRand01(x, y, channel, seed) + grainRand01(x + 17, y - 31, channel + 7, seed + 101) - 1);
}

function filmPreviewNoise(x, y, channel, seed, type, luma = 0.5) {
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
  if (type === "poisson") {
    const shot = 0.45 + Math.sqrt(clamp(luma, 0, 1)) * 0.55;
    return grainNoise(x, y, channel, seed) * shot;
  }
  return grainNoise(x, y, channel, seed);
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
  const out = new ImageData(new Uint8ClampedArray(src), w, h);
  const d = out.data;
  for (let i = 0, q = 0, p = 0; i < w * h; i++, q += 3, p += 4) {
    d[p] = clampByte(d[p] + blurred[q] * strength);
    d[p + 1] = clampByte(d[p + 1] + blurred[q] * strength * 0.08);
  }
  return out;
}

function applyPreviewVignette(imageData, strength) {
  if (strength <= 0) return imageData;
  const out = new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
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
  const out = new ImageData(new Uint8ClampedArray(src), w, h);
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
  const out = new ImageData(new Uint8ClampedArray(src), w, h);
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
  let out = new ImageData(new Uint8ClampedArray(baseImageData.data), baseImageData.width, baseImageData.height);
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

  const out = new ImageData(new Uint8ClampedArray(workingData.data), workingData.width, workingData.height);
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

function applyPreviewEffect(originalImageData, maskFloat, settings, nodeType = "sharpnessmax") {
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

function putImageDataOnCanvas(imageData) {
  const c = document.createElement("canvas");
  c.width = imageData.width;
  c.height = imageData.height;
  c.getContext("2d").putImageData(imageData, 0, 0);
  return c;
}

function createSlider(label, min, max, step, value, onInput) {
  const wrap = makeEl("label", "o4d-row");
  const top = makeEl("div", "o4d-rowtop");
  const span = makeEl("span", null, label);
  const val = makeEl("strong", null, String(value));
  const input = document.createElement("input");
  input.type = "range";
  input.min = min;
  input.max = max;
  input.step = step;
  input.value = value;
  input.addEventListener("input", () => {
    const v = Number(input.value);
    val.textContent = String(v);
    onInput(v);
  });
  top.append(span, val);
  wrap.append(top, input);
  return { wrap, input, value: val };
}

function createSelect(label, values, value, onChange, display = (x) => x) {
  const wrap = makeEl("label", "o4d-row");
  const span = makeEl("span", null, label);
  const select = document.createElement("select");
  const isBooleanSelect = values.every((v) => typeof v === "boolean");
  values.forEach((v) => {
    const opt = document.createElement("option");
    opt.value = isBooleanSelect ? String(v) : v;
    opt.textContent = display(v);
    if (String(v) === String(value)) opt.selected = true;
    select.appendChild(opt);
  });
  select.addEventListener("change", () => onChange(isBooleanSelect ? select.value === "true" : select.value));
  wrap.append(span, select);
  return { wrap, select };
}

function createTextInput(label, value, onInput, opts = {}) {
  const wrap = makeEl("label", "o4d-row");
  const span = makeEl("span", null, label);
  const row = makeEl("div", "o4d-textrow");
  const input = document.createElement("input");
  input.type = "text";
  input.value = value ?? "";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.style.cssText = "width:100%;margin-top:6px;background:#202532;color:#fff;border:1px solid #3a4254;border-radius:8px;padding:7px;box-sizing:border-box;font-family:inherit";
  row.appendChild(input);
  let colorInput = null;
  if (opts.colorPicker) {
    colorInput = document.createElement("input");
    colorInput.type = "color";
    const normalized = /^#?[0-9a-fA-F]{6}$/.test(String(value || "")) ? ('#' + String(value).replace('#','')) : '#EC8A3C';
    colorInput.value = normalized;
    colorInput.style.cssText = "width:42px;height:36px;margin-top:6px;background:#202532;border:1px solid #3a4254;border-radius:8px;padding:2px;box-sizing:border-box";
    colorInput.addEventListener("input", () => {
      input.value = colorInput.value.toUpperCase();
      onInput(input.value);
    });
    row.style.display = 'grid'; row.style.gridTemplateColumns = '1fr 44px'; row.style.gap = '8px';
    row.appendChild(colorInput);
  }
  input.addEventListener("input", () => {
    let v = input.value.trim();
    if (opts.colorPicker) {
      if (v && !v.startsWith('#')) v = '#' + v;
      input.value = v.toUpperCase();
      if (colorInput && /^#[0-9a-fA-F]{6}$/.test(v)) colorInput.value = v;
      onInput(input.value);
    } else {
      onInput(input.value);
    }
  });
  wrap.append(span, row);
  return { wrap, input, colorInput };
}


function createCurvesEditor(value, getMode, onChange) {
  let active = "rgb";
  let curves = parseCurvesPayload(value);
  let dragging = -1;
  const wrap = makeEl("div", "o4d-curves-editor");
  const header = makeEl("div", "o4d-curves-head");
  const channel = document.createElement("select");
  for (const ch of CURVE_CHANNELS) {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = CURVE_LABELS[ch];
    channel.appendChild(opt);
  }
  const resetChannel = makeEl("button", null, "Reset channel");
  const resetAll = makeEl("button", null, "Reset all");
  header.append(channel, resetChannel, resetAll);

  const canvas = document.createElement("canvas");
  canvas.width = 280;
  canvas.height = 280;
  canvas.className = "o4d-curves-canvas";
  const hint = makeEl("div", "o4d-curves-hint", "Click to add • drag points • double-click a point to delete");
  wrap.append(header, canvas, hint);

  let commitTimer = null;
  function emit(immediate = false) {
    draw();
    const value = curvesToJson(curves);
    if (immediate) {
      clearTimeout(commitTimer);
      onChange(value);
      return;
    }
    clearTimeout(commitTimer);
    commitTimer = setTimeout(() => onChange(value), 220);
  }
  function pointToCanvas(p) {
    return { x: p[0] * canvas.width, y: (1 - p[1]) * canvas.height };
  }
  function canvasToPoint(x, y) {
    return [clamp(x / canvas.width, 0, 1), clamp(1 - y / canvas.height, 0, 1)];
  }
  function local(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * canvas.width / Math.max(1, r.width),
      y: (e.clientY - r.top) * canvas.height / Math.max(1, r.height),
    };
  }
  function hitTest(pos) {
    const pts = curves[active] || DEFAULT_CURVES[active];
    for (let i = 0; i < pts.length; i++) {
      const p = pointToCanvas(pts[i]);
      if (Math.hypot(pos.x - p.x, pos.y - p.y) <= 12) return i;
    }
    return -1;
  }
  function drawGrid(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#171a21";
    ctx.fillRect(0, 0, w, h);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,.055)";
    for (let i = 1; i < 16; i++) {
      const x = w * i / 16, y = h * i / 16;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255,255,255,.13)";
    for (let i = 1; i < 4; i++) {
      const x = w * i / 4, y = h * i / 4;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = "rgba(255,255,255,.22)";
    ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w, 0); ctx.stroke();
    ctx.setLineDash([]);
  }
  function draw() {
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    drawGrid(ctx, w, h);
    const pts = normalizeCurvePoints(curves[active]);
    curves[active] = pts;
    const color = CURVE_COLORS[active] || "white";
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.shadowColor = color;
    ctx.shadowBlur = 6;
    const mode = (typeof getMode === "function" ? getMode() : "Smooth") || "Smooth";
    const sp = pts.map(pointToCanvas);
    ctx.beginPath();
    ctx.moveTo(sp[0].x, sp[0].y);
    if (mode === "Smooth" && sp.length > 2) {
      for (let i = 0; i < sp.length - 1; i++) {
        const p0 = sp[Math.max(0, i - 1)], p1 = sp[i], p2 = sp[i + 1], p3 = sp[Math.min(sp.length - 1, i + 2)];
        for (let t = 1 / 20; t <= 1 + 1e-9; t += 1 / 20) {
          const t2 = t * t, t3 = t2 * t;
          ctx.lineTo(
            0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
            0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
          );
        }
      }
    } else {
      for (let i = 1; i < sp.length; i++) ctx.lineTo(sp[i].x, sp[i].y);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
    for (let i = 0; i < pts.length; i++) {
      const cp = pointToCanvas(pts[i]);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, i === dragging ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.lineWidth = 1.5;
      ctx.fill(); ctx.stroke();
    }
  }
  function setFromJson(value) {
    curves = parseCurvesPayload(value);
    draw();
  }

  channel.addEventListener("change", () => { active = channel.value; dragging = -1; draw(); });
  resetChannel.addEventListener("click", (e) => {
    e.preventDefault();
    curves[active] = [[0,0],[1,1]];
    emit(true);
  });
  resetAll.addEventListener("click", (e) => {
    e.preventDefault();
    curves = cloneDefaultCurves();
    emit(true);
  });
  canvas.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const pos = local(e);
    const hit = hitTest(pos);
    const pts = curves[active];
    if (hit >= 0) {
      dragging = hit;
      return;
    }
    const [x, y] = canvasToPoint(pos.x, pos.y);
    pts.push([x, y]);
    pts.sort((a, b) => a[0] - b[0]);
    dragging = pts.findIndex(p => p[0] === x && p[1] === y);
    emit(true);
  });
  canvas.addEventListener("mousemove", (e) => {
    if (dragging < 0 || e.buttons !== 1) return;
    e.preventDefault();
    const pts = curves[active];
    let [x, y] = canvasToPoint(...Object.values(local(e)));
    if (dragging === 0) x = 0;
    else if (dragging === pts.length - 1) x = 1;
    else {
      x = clamp(x, pts[dragging - 1][0] + 0.001, pts[dragging + 1][0] - 0.001);
    }
    pts[dragging] = [x, y];
    emit(false);
  });
  window.addEventListener("mouseup", () => {
    if (dragging >= 0) emit(true);
    dragging = -1;
  });
  canvas.addEventListener("dblclick", (e) => {
    e.preventDefault();
    const hit = hitTest(local(e));
    const pts = curves[active];
    if (hit > 0 && hit < pts.length - 1) {
      pts.splice(hit, 1);
      dragging = -1;
      emit(true);
    }
  });
  draw();
  return { wrap, setFromJson, draw };
}


function promptPresetName(defaultName = "New Preset") {
  const name = prompt("JSON preset name:", defaultName);
  if (!name) return null;
  return name.replace(/[\\/:*?\"<>|\x00-\x1f]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || null;
}


function forceComfyRefreshAfterPresetSave(node) {
  // The server-side IS_CHANGED fingerprint is the real cache invalidation.
  // These frontend calls make the current graph/session visibly dirty and
  // avoid stale UI state in ComfyUI until the next queue.
  try { node.setDirtyCanvas?.(true, true); } catch (_) {}
  try { app.canvas?.setDirty?.(true, true); } catch (_) {}
  try { app.graph?.setDirtyCanvas?.(true, true); } catch (_) {}
  try { app.graph?.change?.(); } catch (_) {}
  try { if (app.graph && typeof app.graph._version === "number") app.graph._version += 1; } catch (_) {}
}

async function openSharpnessApp(node, spec = getSpecForNode(node)) {
  const existing = document.querySelector(".o4d-sharpnessmax-overlay");
  if (existing) existing.remove();

  injectStyles();

  const nodeType = spec.nodeType || "sharpnessmax";
  hideRawSettingsWidget(node);
  const overlay = makeEl("div", "o4d-sharpnessmax-overlay");
  const panel = makeEl("div", "o4d-sharpnessmax-panel");
  const header = makeEl("div", "o4d-header");
  const title = makeEl("div", "o4d-title", spec.title || "Orion4D · SharpnessMax APP");
  const sub = makeEl("div", "o4d-sub", `Node #${node.id} — JSON presets stored in /presets/${spec.folder}`);
  const headerBtns = makeEl("div", "o4d-headerbuttons");
  const fullBtn = makeEl("button", "o4d-headerbtn", "⛶ Full screen");
  const closeBtn = makeEl("button", "o4d-icon", "×");
  headerBtns.append(fullBtn, closeBtn);
  header.append(title, sub, headerBtns);

  const body = makeEl("div", "o4d-body");
  const sidebar = makeEl("aside", "o4d-sidebar");
  const canvasWrap = makeEl("main", "o4d-canvaswrap");
  const toolbar = makeEl("div", "o4d-toolbar");
  const canvas = document.createElement("canvas");
  const status = makeEl("div", "o4d-status", "Loading…");
  canvasWrap.append(toolbar, canvas, status);

  body.append(sidebar, canvasWrap);
  panel.append(header, body);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  let state = normalizeSettings({}, nodeType);
  let presetName = getWidgetValue(node, "preset", "Soft Portrait");
  let presets = [];
  let sourceData = null;
  let maskData = null;
  let originalCanvas = null;
  let processedCanvas = null;
  let mode = "split";
  let tool = "pan";
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let split = 0.5;
  let draggingPan = false;
  let draggingSplit = false;
  let lastX = 0;
  let lastY = 0;
  let recomputeTimer = null;
  let spaceDown = false;
  let altDown = false;
  let displayRect = null;
  let isDirty = false;
  const controls = [];

  function activeTool(event = null) {
    const alt = Boolean(event?.altKey || altDown);
    if (alt && tool === "zoom") return "zoom_out";
    if (alt) return "zoom";
    if (spaceDown) return "pan";
    return tool;
  }

  function setPresetDirty(value) {
    isDirty = Boolean(value);
    const presetWidget = widget(node, "preset");
    if (presetWidget) presetWidget.__o4dSharpnessDirty = isDirty;
    node.__o4dSharpnessPresetDirty = isDirty;
    presetRow?.classList.toggle("dirty", isDirty);
    sub.textContent = isDirty
      ? `Node #${node.id} — preset modified, save required`
      : `Node #${node.id} — JSON presets stored in /presets/${spec.folder}`;
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
  }

  function markSettingsChanged() {
    writeEmbeddedSettings(node, nodeType, presetName, state);
    setPresetDirty(true);
    schedulePreview();
  }

  function setStatus(text) {
    status.textContent = text;
  }

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    draw();
  }

  function makeToolbarButton(label, isActive, onClick, title = "") {
    const b = makeEl("button", isActive ? "active" : "", label);
    if (title) b.title = title;
    b.addEventListener("click", onClick);
    return b;
  }

  function rebuildToolbar() {
    toolbar.innerHTML = "";
    toolbar.append(
      makeToolbarButton("✋ Pan", tool === "pan", () => { tool = "pan"; rebuildToolbar(); draw(); }, "Temporary shortcut: hold Space"),
      makeToolbarButton("🔍 Magnifier", tool === "zoom", () => { tool = "zoom"; rebuildToolbar(); draw(); }, "Click = zoom in; hold Alt = zoom out"),
      makeToolbarButton("Fit", false, () => { zoom = 1; panX = 0; panY = 0; draw(); }),
      makeToolbarButton("100%", false, () => { if (!sourceData) return; const r = fitRect(sourceData.width, sourceData.height, canvas.width, canvas.height, 1, 0, 0); zoom = 1 / r.scale; panX = 0; panY = 0; draw(); }),
      makeToolbarButton("Before", mode === "before", () => { mode = "before"; rebuildToolbar(); draw(); }),
      makeToolbarButton("After", mode === "after", () => { mode = "after"; rebuildToolbar(); draw(); }),
      makeToolbarButton("Compare", mode === "split", () => { mode = "split"; rebuildToolbar(); draw(); }, "Drag the vertical divider to move the comparison split"),
      makeToolbarButton("Side by side", mode === "side", () => { mode = "side"; rebuildToolbar(); draw(); })
    );
  }

  function drawChecker(ctx, x, y, w, h) {
    ctx.save();
    ctx.fillStyle = "#0b0d12";
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  }

  function drawSplitHandle(rect) {
    const x = rect.x + rect.w * split;
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, rect.y);
    ctx.lineTo(x, rect.y + rect.h);
    ctx.stroke();
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.fillRect(x - 36, rect.y + 12, 33, 20);
    ctx.fillRect(x + 3, rect.y + 12, 35, 20);
    ctx.fillStyle = "white";
    ctx.font = "12px Inter, Arial";
    ctx.textAlign = "right";
    ctx.fillText("before", x - 7, rect.y + 27);
    ctx.textAlign = "left";
    ctx.fillText("after", x + 7, rect.y + 27);
    ctx.restore();
  }

  function drawSideBySide(ctx) {
    if (!originalCanvas || !processedCanvas) return;
    const gap = 18;
    const half = (canvas.width - gap) / 2;
    const r1 = fitRect(originalCanvas.width, originalCanvas.height, half, canvas.height, zoom, panX, panY);
    const r2 = fitRect(processedCanvas.width, processedCanvas.height, half, canvas.height, zoom, panX, panY);
    ctx.drawImage(originalCanvas, r1.x, r1.y, r1.w, r1.h);
    ctx.drawImage(processedCanvas, half + gap + r2.x, r2.y, r2.w, r2.h);
    ctx.fillStyle = "rgba(0,0,0,.56)";
    ctx.fillRect(r1.x + 12, r1.y + 12, 55, 22);
    ctx.fillRect(half + gap + r2.x + 12, r2.y + 12, 48, 22);
    ctx.fillStyle = "white";
    ctx.font = "13px Inter, Arial";
    ctx.fillText("Before", r1.x + 22, r1.y + 28);
    ctx.fillText("After", half + gap + r2.x + 22, r2.y + 28);
  }

  function draw() {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawChecker(ctx, 0, 0, canvas.width, canvas.height);
    displayRect = null;

    if (!originalCanvas || !processedCanvas) {
      ctx.fillStyle = "#cfd8e8";
      ctx.font = "16px Inter, Arial";
      ctx.fillText("Connect an input image, or queue the prompt once to use the node cache.", 28, 42);
      return;
    }

    if (mode === "side") {
      drawSideBySide(ctx);
      return;
    }

    const rect = fitRect(originalCanvas.width, originalCanvas.height, canvas.width, canvas.height, zoom, panX, panY);
    displayRect = rect;
    if (mode === "before") {
      ctx.drawImage(originalCanvas, rect.x, rect.y, rect.w, rect.h);
    } else if (mode === "after") {
      ctx.drawImage(processedCanvas, rect.x, rect.y, rect.w, rect.h);
    } else {
      ctx.drawImage(processedCanvas, rect.x, rect.y, rect.w, rect.h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.w * split, rect.h);
      ctx.clip();
      ctx.drawImage(originalCanvas, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
      drawSplitHandle(rect);
    }
  }

  function schedulePreview() {
    clearTimeout(recomputeTimer);
    const wait = nodeType === "color_fx_curves" ? 260 : 70;
    recomputeTimer = setTimeout(() => {
      if (!sourceData) return;
      setStatus("Computing canvas preview…");
      setTimeout(() => {
        try {
          const processed = applyPreviewEffect(sourceData, maskData, state, nodeType);
          processedCanvas = putImageDataOnCanvas(processed);
          originalCanvas = putImageDataOnCanvas(sourceData);
          setStatus("Local preview. Save & close stores the JSON preset and syncs the node.");
          refreshControlsValues();
          draw();
        } catch (err) {
          setStatus(String(err.message || err));
        }
      }, 15);
    }, wait);
  }

  function refreshControlsValues() {
    for (const c of controls) {
      if (c.kind === "slider") {
        c.input.value = state[c.key];
        c.value.textContent = String(state[c.key]);
      } else if (c.kind === "select") {
        c.select.value = String(state[c.key]);
      } else if (c.kind === "text") {
        c.input.value = state[c.key] ?? "";
        if (c.colorInput && /^#?[0-9a-fA-F]{6}$/.test(String(state[c.key] ?? ""))) {
          c.colorInput.value = ('#' + String(state[c.key]).replace('#','')).toUpperCase();
        }
      } else if (c.kind === "curves") {
        c.editor?.setFromJson?.(state[c.key] || DEFAULT_CURVES_JSON);
      }
    }
  }

  function addSlider(label, key, min, max, step) {
    const c = createSlider(label, min, max, step, state[key], (v) => { state[key] = v; markSettingsChanged(); });
    controls.push({ kind: "slider", key, ...c });
    sidebar.appendChild(c.wrap);
  }

  function addSelect(label, key, values, display) {
    const c = createSelect(label, values, state[key], (v) => { state[key] = v; markSettingsChanged(); }, display);
    controls.push({ kind: "select", key, ...c });
    sidebar.appendChild(c.wrap);
  }

  function addText(label, key, opts = {}) {
    const c = createTextInput(label, state[key], (v) => { state[key] = v; markSettingsChanged(); }, opts);
    controls.push({ kind: "text", key, ...c });
    sidebar.appendChild(c.wrap);
  }

  function addCurves(label, key) {
    const title = makeEl("h3", null, label);
    const editor = createCurvesEditor(state[key] || DEFAULT_CURVES_JSON, () => state.curve_mode || "Smooth", (value) => {
      state[key] = value;
      markSettingsChanged();
    });
    controls.push({ kind: "curves", key, editor });
    sidebar.append(title, editor.wrap);
  }

  async function loadPresetIntoUI(name) {
    try {
      const payload = await getPreset(nodeType, name);
      presetName = payload.name || name;
      state = normalizeSettings(payload.settings || {}, nodeType);
      presetSelect.value = presetName;
      node.__o4dFxMaxAppIsWritingPreset = true;
      setWidgetValue(node, "preset", presetName);
      node.__o4dFxMaxAppIsWritingPreset = false;
      writeEmbeddedSettings(node, nodeType, presetName, state);
      refreshControlsValues();
      setPresetDirty(false);
      schedulePreview();
      setStatus(`Preset loaded: ${presetName}`);
    } catch (err) {
      setStatus(`Unable to load preset: ${String(err.message || err)}`);
    }
  }

  async function refreshPresetList(selected = null) {
    const payload = await listPresets(nodeType);
    presets = payload.presets || [];
    if (!presets.length) presets = ["Soft Portrait"];
    updatePresetWidgetOptions(node, presets, selected);
    presetSelect.innerHTML = "";
    for (const p of presets) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p;
      presetSelect.appendChild(opt);
    }
    presetName = selected && presets.includes(selected) ? selected : (presets.includes(presetName) ? presetName : presets[0]);
    presetSelect.value = presetName;
  }

  const presetTitle = makeEl("h3", null, "JSON Preset");
  const presetRow = makeEl("label", "o4d-row o4d-preset-row");
  presetRow.appendChild(makeEl("span", null, "Node preset"));
  const presetSelect = document.createElement("select");
  presetSelect.addEventListener("change", () => loadPresetIntoUI(presetSelect.value));
  presetRow.appendChild(presetSelect);

  const manage = makeEl("div", "o4d-manage");
  const newBtn = makeEl("button", null, "Create");
  const saveBtn = makeEl("button", null, "Save");
  const deleteBtn = makeEl("button", null, "Delete");
  manage.append(newBtn, saveBtn, deleteBtn);

  const controlsTitle = makeEl("h3", null, "Preview / Settings");
  sidebar.append(presetTitle, presetRow, manage, controlsTitle);

  const hasControl = (name) => spec.controls?.includes(name);
  if (hasControl("pipeline")) addSelect("Pipeline", "pipeline", PIPELINES);
  if (hasControl("mode_color")) addSelect("Color mode", "mode_color", MODE_COLORS, (v) => v === "Luma" ? "Luma / luminance" : "RGB / color");
  if (hasControl("texture")) {
    addSlider("Texture", "texture_strength", -1, 1, 0.01);
    addSlider("Texture radius", "texture_radius", 0.3, 10, 0.1);
  }
  if (hasControl("clarity")) {
    addSlider("Clarity", "clarity_strength", -1, 1, 0.01);
    addSlider("Clarity radius", "clarity_radius", 1, 200, 1);
    addSlider("Midtone softness", "midtone_softness", 0.05, 0.5, 0.01);
  }
  if (hasControl("unsharp")) {
    addSlider("Sharpen", "sharpen_amount", 0, 5, 0.05);
    addSlider("Sharpen radius", "sharpen_radius", 0, 50, 0.1);
    addSlider("Threshold", "threshold", 0, 0.2, 0.005);
  }
  if (hasControl("smart")) {
    addSlider("Smart amount", "smart_amount", 0, 5, 0.05);
    addSlider("Smart radius", "smart_radius", 0, 50, 0.1);
    addSlider("Reduce noise", "reduce_noise", 0, 1, 0.01);
    addSlider("Fade shadows", "fade_shadows", 0, 1, 0.01);
    addSlider("Fade highlights", "fade_highlights", 0, 1, 0.01);
  }
  if (hasControl("highpass")) {
    addSlider("High pass", "highpass_amount", 0, 3, 0.05);
    addSlider("High pass radius", "highpass_radius", 0, 100, 0.1);
    addSelect("High pass blend", "highpass_blend", BLEND_MODES);
    addSlider("High pass opacity", "highpass_opacity", 0, 1, 0.01);
  }

  if (hasControl("channel_mixer")) {
    addSelect("Output channel", "output_channel", ["Red", "Green", "Blue"]);
    addSlider("Red source", "red_source", -200, 200, 1); addSlider("Green source", "green_source", -200, 200, 1); addSlider("Blue source", "blue_source", -200, 200, 1); addSlider("Constant", "constant", -200, 200, 1);
    addSelect("Monochrome", "monochrome", [false, true], v => v ? "On" : "Off"); addSelect("Preserve luminosity", "preserve_luminosity", [false, true], v => v ? "On" : "Off");
  }
  if (hasControl("color_balance")) {
    addSelect("Tone range", "adjust_type", ["shadows", "midtones", "highlights"]);
    addSlider("Cyan / Red", "cyan_red", -100, 100, 1); addSlider("Magenta / Green", "magenta_green", -100, 100, 1); addSlider("Yellow / Blue", "yellow_blue", -100, 100, 1);
    addSelect("Preserve luminosity", "preserve_luminosity", [false, true], v => v ? "On" : "Off");
  }
  if (hasControl("css_filters")) {
    addSlider("Blur", "blur", 0, 20, 0.1); addSlider("Brightness", "brightness", 0, 300, 1); addSlider("Contrast", "contrast", 0, 300, 1); addSlider("Saturate", "saturate", 0, 300, 1);
    addSlider("Grayscale", "grayscale", 0, 100, 1); addSlider("Sepia", "sepia", 0, 100, 1); addSlider("Hue rotate", "hue_rotate", -180, 180, 1); addSlider("Invert", "invert", 0, 100, 1);
  }
  if (hasControl("dctl_tone_mapper")) {
    addSelect("Mode", "mode", ["Filmic Soft", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish"]); addSlider("Exposure", "exposure", -5, 5, 0.01); addSlider("Contrast", "contrast", 0, 3, 0.01); addSlider("Pivot", "pivot", 0.01, 1, 0.001);
    addSlider("Highlight rolloff", "highlight_rolloff", 0, 2, 0.01); addSlider("Shadow lift", "shadow_lift", -1, 1, 0.01); addSlider("Black floor", "black_floor", 0, 0.25, 0.001); addSlider("Saturation", "saturation", 0, 3, 0.01); addSlider("Strength", "strength", 0, 2, 0.01);
  }
  if (hasControl("hsl")) {
    addSelect("Target", "target", ["Master", "Reds", "Yellows", "Greens", "Cyans", "Blues", "Magentas"]); addSlider("Hue", "hue", -180, 180, 1); addSlider("Saturation", "saturation", -100, 100, 1); addSlider("Lightness", "lightness", -100, 100, 1);
    addSelect("Colorize", "colorize", [false, true], v => v ? "On" : "Off"); addSlider("Colorize hue", "colorize_hue", 0, 360, 1); addSlider("Colorize saturation", "colorize_saturation", 0, 100, 1);
  }
  if (hasControl("matrix_3x3")) {
    for (const k of ["m00","m01","m02","m10","m11","m12","m20","m21","m22"]) addSlider(k, k, -3, 3, 0.001);
    addSlider("Offset R", "offset_r", -1, 1, 0.001); addSlider("Offset G", "offset_g", -1, 1, 0.001); addSlider("Offset B", "offset_b", -1, 1, 0.001); addSlider("Strength", "strength", 0, 2, 0.01);
  }
  if (hasControl("photo_filter")) {
    addText("Filter color", "color_hex", { colorPicker: true }); addSlider("Density", "density", 0, 100, 1); addSelect("Preserve luminosity", "preserve_luminosity", [false, true], v => v ? "On" : "Off");
  }
  if (hasControl("vibrance")) {
    addSlider("Vibrance", "vibrance", -100, 100, 1); addSlider("Saturation", "saturation", -100, 100, 1); addSelect("Protect skin tones", "protect_skin_tones", [false, true], v => v ? "On" : "Off"); addSlider("Strength", "strength", 0, 2, 0.01);
  }
  if (hasControl("curves")) {
    addSelect("Curve mode", "curve_mode", ["Linear", "Smooth"]);
    addCurves("Curve editor", "all_curves_json");
  }
  if (hasControl("film_grain")) {
    addSelect("Grain type", "grain_type", GRAIN_TYPES);
    addSlider("Grain amount", "grain_amount", 0, 1, 0.01);
    addSlider("Grain size", "grain_size", 0.5, 16, 0.1);
    addSlider("Grain softness", "grain_softness", 0, 3, 0.05);
    addSelect("Monochrome grain", "grain_monochrome", [false, true], v => v ? "On" : "Off");
    addSlider("Saturation mix", "saturation_mix", 0, 1, 0.01);
    addSlider("Adaptive grain", "adaptive_grain", 0, 2, 0.01);
    addSlider("Shadow boost", "grain_shadow_boost", 0, 2, 0.01);
    addSlider("Highlight protect", "grain_highlight_protect", 0, 1, 0.01);
    addSlider("Halation", "halation_strength", 0, 1, 0.01);
    addSlider("Vignette", "vignette_strength", 0, 1, 0.01);
    addSlider("Chromatic aberration", "chromatic_aberration", 0, 5, 0.1);
    addSlider("Lens distortion", "lens_distortion", -0.5, 0.5, 0.01);
    addSlider("Seed", "grain_seed", 0, 999999, 1);
  }

  if (hasControl("mask")) {
    addSelect("Mask", "invert_mask", ["No", "Yes"], (v) => v === "Yes" ? "Inverted" : "Normal");
    addSlider("Mask blur", "mask_blur", 0, 100, 0.1);
    addSlider("Mask opacity", "mask_opacity", 0, 1, 0.01);
  }

  const saveClose = makeEl("button", "o4d-saveclose", "Save & close");
  sidebar.appendChild(saveClose);

  function chooseSaveTargetName(actionLabel = "Save") {
    if (!isDirty) return presetName;
    const overwrite = confirm(
      `${actionLabel}: preset “${presetName}” has been modified.\n\n` +
      `OK = overwrite the current JSON preset.\n` +
      `Cancel = save it under another name.`
    );
    if (overwrite) return presetName;
    return promptPresetName(`${presetName} copy`);
  }

  async function saveCurrentSettings({ closeAfter = false, actionLabel = "Save" } = {}) {
    const targetName = chooseSaveTargetName(actionLabel);
    if (!targetName) {
      setStatus("Save cancelled.");
      return;
    }
    const payload = await savePreset(nodeType, targetName, state);
    presetName = payload.name;
    await refreshPresetList(payload.name);
    setWidgetValue(node, "preset", payload.name);
    writeEmbeddedSettings(node, nodeType, payload.name, state);
    forceComfyRefreshAfterPresetSave(node);
    setPresetDirty(false);
    setStatus(`Preset saved: ${payload.name}. Queue the workflow to render with the updated JSON.`);
    if (closeAfter) overlay.remove();
  }

  newBtn.addEventListener("click", async () => {
    const name = promptPresetName("New Sharpness Preset");
    if (!name) return;
    try {
      const payload = await savePreset(nodeType, name, state);
      await refreshPresetList(payload.name);
      await loadPresetIntoUI(payload.name);
      forceComfyRefreshAfterPresetSave(node);
      setStatus(`Preset created: ${payload.name}`);
    } catch (err) {
      setStatus(`Preset creation error: ${String(err.message || err)}`);
    }
  });

  saveBtn.addEventListener("click", async () => {
    try {
      await saveCurrentSettings({ closeAfter: false, actionLabel: "Save" });
    } catch (err) {
      setStatus(`Preset save error: ${String(err.message || err)}`);
    }
  });

  deleteBtn.addEventListener("click", async () => {
    if (!confirm(`Delete JSON preset “${presetName}”?`)) return;
    try {
      const payload = await deletePreset(nodeType, presetName);
      const next = (payload.presets || [])[0] || "Soft Portrait";
      await refreshPresetList(next);
      await loadPresetIntoUI(next);
      setStatus("Preset deleted.");
    } catch (err) {
      setStatus(`Preset deletion error: ${String(err.message || err)}`);
    }
  });

  saveClose.addEventListener("click", async () => {
    try {
      await saveCurrentSettings({ closeAfter: true, actionLabel: "Save & close" });
    } catch (err) {
      setStatus(`Save & close error: ${String(err.message || err)}`);
    }
  });

  closeBtn.addEventListener("click", () => {
    if (isDirty && !confirm("Close without saving preset changes?")) return;
    overlay.remove();
  });
  fullBtn.addEventListener("click", async () => {
    panel.classList.toggle("fullscreen");
    fullBtn.textContent = panel.classList.contains("fullscreen") ? "⛶ Window" : "⛶ Full screen";
    try {
      if (panel.classList.contains("fullscreen") && document.fullscreenElement !== panel) await panel.requestFullscreen?.();
      else if (!panel.classList.contains("fullscreen") && document.fullscreenElement === panel) await document.exitFullscreen?.();
    } catch (_) {}
    setTimeout(resizeCanvas, 60);
  });

  function getMouseCanvasPos(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (canvas.width / r.width),
      y: (e.clientY - r.top) * (canvas.height / r.height),
    };
  }

  function isNearSplit(pos) {
    if (mode !== "split" || !displayRect) return false;
    const x = displayRect.x + displayRect.w * split;
    return pos.x >= displayRect.x && pos.x <= displayRect.x + displayRect.w && pos.y >= displayRect.y && pos.y <= displayRect.y + displayRect.h && Math.abs(pos.x - x) <= 18;
  }

  canvas.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const pos = getMouseCanvasPos(e);
    lastX = pos.x;
    lastY = pos.y;

    if (isNearSplit(pos)) {
      draggingSplit = true;
      return;
    }

    const t = activeTool(e);
    if (t === "zoom" || t === "zoom_out") {
      const oldZoom = zoom;
      zoom = clamp(zoom * (t === "zoom_out" || e.shiftKey || e.button === 2 ? 0.67 : 1.5), 0.25, 16);
      panX = (panX - (pos.x - canvas.width / 2)) * (zoom / oldZoom) + (pos.x - canvas.width / 2);
      panY = (panY - (pos.y - canvas.height / 2)) * (zoom / oldZoom) + (pos.y - canvas.height / 2);
      draw();
      return;
    }

    draggingPan = true;
  });

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  window.addEventListener("mouseup", () => {
    draggingPan = false;
    draggingSplit = false;
  }, { passive: true });

  canvas.addEventListener("mousemove", (e) => {
    const pos = getMouseCanvasPos(e);
    if (!draggingPan && !draggingSplit) {
      canvas.classList.toggle("split-hover", isNearSplit(pos));
      canvas.classList.toggle("zoom-tool", activeTool(e) === "zoom");
      canvas.classList.toggle("zoom-out-tool", activeTool(e) === "zoom_out");
      return;
    }

    const dx = pos.x - lastX;
    const dy = pos.y - lastY;
    lastX = pos.x;
    lastY = pos.y;

    if (draggingSplit && displayRect) {
      split = clamp((pos.x - displayRect.x) / displayRect.w, 0.02, 0.98);
    } else if (draggingPan) {
      panX += dx;
      panY += dy;
    }
    draw();
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const pos = getMouseCanvasPos(e);
    const oldZoom = zoom;
    zoom = clamp(zoom * (e.deltaY < 0 ? 1.1 : 0.9), 0.25, 16);
    panX = (panX - (pos.x - canvas.width / 2)) * (zoom / oldZoom) + (pos.x - canvas.width / 2);
    panY = (panY - (pos.y - canvas.height / 2)) * (zoom / oldZoom) + (pos.y - canvas.height / 2);
    draw();
  }, { passive: false });

  function isEditableTarget(target) {
    return target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
  }

  const keydown = (e) => {
    if (isEditableTarget(e.target)) return;
    if (e.code === "Space") { spaceDown = true; e.preventDefault(); canvas.classList.add("space-pan"); }
    if (e.code === "AltLeft" || e.code === "AltRight") {
      altDown = true;
      e.preventDefault();
      canvas.classList.toggle("zoom-tool", tool !== "zoom");
      canvas.classList.toggle("zoom-out-tool", tool === "zoom");
    }
  };
  const keyup = (e) => {
    if (e.code === "Space") { spaceDown = false; canvas.classList.remove("space-pan"); }
    if (e.code === "AltLeft" || e.code === "AltRight") { altDown = false; canvas.classList.remove("zoom-tool", "zoom-out-tool"); }
  };
  window.addEventListener("keydown", keydown, { passive: false });
  window.addEventListener("keyup", keyup, { passive: true });

  const resizeObs = new ResizeObserver(resizeCanvas);
  resizeObs.observe(canvasWrap);

  const cleanup = () => {
    window.removeEventListener("keydown", keydown);
    window.removeEventListener("keyup", keyup);
    resizeObs.disconnect();
  };
  const oldRemove = overlay.remove.bind(overlay);
  overlay.remove = () => { cleanup(); oldRemove(); };

  async function loadPreview() {
    const stamp = Date.now();
    const directOriginal = getUpstreamImageSource(node, "image");
    const directMask = getUpstreamImageSource(node, "mask");
    const cachedOriginal = `${BACKEND_BASE}/image/${encodeURIComponent(node.id)}?kind=original&t=${stamp}`;
    const cachedMask = `${BACKEND_BASE}/image/${encodeURIComponent(node.id)}?kind=mask&t=${stamp}`;

    let original = null;
    let sourceLabel = "node cache";

    if (directOriginal) {
      try {
        original = await loadImage(`${directOriginal}${String(directOriginal).includes("?") ? "&" : "?"}t=${stamp}`);
        sourceLabel = "connected input image";
      } catch (_) {
        original = null;
      }
    }

    if (!original) {
      try {
        original = await loadImage(cachedOriginal);
      } catch (_) {
        original = null;
      }
    }

    if (!original) {
      setStatus("No image available. Connect an input image, or queue the prompt once to create a node cache.");
      draw();
      return;
    }

    let mask = null;
    if (directMask) {
      try { mask = await loadImage(`${directMask}${String(directMask).includes("?") ? "&" : "?"}t=${stamp}`); } catch (_) { mask = null; }
    }
    if (!mask) {
      try { mask = await loadImage(cachedMask); } catch (_) { mask = null; }
    }

    sourceData = imageDataFromImage(original);
    maskData = maskDataFromImage(mask, sourceData.width, sourceData.height);
    setStatus(`Preview from ${sourceLabel}.`);
    schedulePreview();
  }

  try {
    await refreshPresetList(presetName);
    const embedded = readEmbeddedSettings(node, nodeType);
    if (embedded) {
      presetName = embedded.preset || presetName;
      state = normalizeSettings(embedded.settings || {}, nodeType);

      if (presetName && !presets.includes(presetName)) presets.push(presetName);
      ensureSelectOption(presetSelect, presetName);
      presetSelect.value = presetName;
      ensurePresetOption(node, presetName);

      node.__o4dFxMaxAppIsWritingPreset = true;
      setWidgetValue(node, "preset", presetName);
      node.__o4dFxMaxAppIsWritingPreset = false;

      refreshControlsValues();

      let localMatchesEmbedded = false;
      try {
        const localPayload = await getPreset(nodeType, presetName);
        localMatchesEmbedded = settingsAreEqual(localPayload.settings || {}, state, nodeType);
      } catch (_) {
        localMatchesEmbedded = false;
      }

      setPresetDirty(!localMatchesEmbedded);
      schedulePreview();
      setStatus(localMatchesEmbedded
        ? `Embedded workflow settings loaded from preset: ${presetName}.`
        : `Embedded workflow settings loaded. They differ from the local “${presetName}” preset.`);
    } else {
      await loadPresetIntoUI(presetName);
    }
  } catch (err) {
    setStatus(`Preset error: ${String(err.message || err)}`);
  }

  rebuildToolbar();
  resizeCanvas();
  await loadPreview();
}

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
    .o4d-sharpnessmax-overlay{position:fixed;inset:0;background:rgba(0,0,0,.62);z-index:999999;display:flex;align-items:center;justify-content:center;font-family:Inter,Arial,sans-serif;color:#f5f7fa}
    .o4d-sharpnessmax-panel{width:min(1480px,96vw);height:min(900px,92vh);background:#171a21;border:1px solid rgba(255,255,255,.12);box-shadow:0 22px 80px rgba(0,0,0,.55);border-radius:16px;overflow:hidden;display:flex;flex-direction:column}
    .o4d-sharpnessmax-panel.fullscreen{width:100vw!important;height:100vh!important;border-radius:0;border:0}
    .o4d-header{height:58px;background:linear-gradient(90deg,#202532,#171a21);display:grid;grid-template-columns:auto 1fr auto;gap:14px;align-items:center;padding:0 16px;border-bottom:1px solid rgba(255,255,255,.1)}
    .o4d-title{font-weight:800;letter-spacing:.2px;font-size:18px;white-space:nowrap}.o4d-sub{opacity:.72;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.o4d-headerbuttons{display:flex;gap:8px;align-items:center}.o4d-headerbtn,.o4d-icon{border:0;background:#303645;color:white;border-radius:10px;height:38px;cursor:pointer}.o4d-headerbtn{padding:0 12px;font-weight:700}.o4d-icon{font-size:26px;line-height:38px;width:42px}.o4d-headerbtn:hover,.o4d-icon:hover{background:#475066}
    .o4d-body{display:grid;grid-template-columns:330px 1fr;min-height:0;flex:1}.o4d-sidebar{background:#101319;border-right:1px solid rgba(255,255,255,.1);padding:14px;overflow:auto}.o4d-sidebar h3{margin:0 0 12px;font-size:14px;letter-spacing:.4px;text-transform:uppercase;color:#bfc8d8}.o4d-sidebar h3:not(:first-child){margin-top:16px}
    .o4d-row{display:block;margin:0 0 13px;color:#dbe2ee;font-size:12px}.o4d-row select{width:100%;margin-top:6px;background:#202532;color:#fff;border:1px solid #3a4254;border-radius:8px;padding:7px}.o4d-preset-row.dirty{color:#ff7b7b}.o4d-preset-row.dirty select{border-color:#ff4b4b!important;background:#3a1f28!important;color:#fff}.o4d-preset-row.dirty span::after{content:"  — modified";font-weight:800;color:#ff4b4b}.o4d-row input[type=range]{width:100%;accent-color:#8cb4ff}.o4d-textrow{display:block}.o4d-rowtop{display:flex;justify-content:space-between;gap:10px}.o4d-rowtop strong{font-variant-numeric:tabular-nums;color:#fff}.o4d-manage{display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;margin:8px 0 14px}.o4d-manage button{background:#202838;border:1px solid #323b50;color:#eaf0fb;border-radius:9px;height:32px;cursor:pointer}.o4d-manage button:hover{background:#e8eefc;color:#111827;border-color:#e8eefc}
    .o4d-saveclose{width:100%;position:sticky;bottom:0;margin-top:10px;padding:12px 12px;border:0;border-radius:10px;background:#e8eefc;color:#111827;font-weight:900;cursor:pointer;box-shadow:0 -8px 18px rgba(16,19,25,.8)}.o4d-saveclose:hover{filter:brightness(1.08)}
    .o4d-canvaswrap{position:relative;min-width:0;background:#0b0d12;display:flex;flex-direction:column}.o4d-toolbar{height:44px;display:flex;gap:7px;align-items:center;padding:6px 10px;background:#121722;border-bottom:1px solid rgba(255,255,255,.08);flex-wrap:wrap}.o4d-toolbar button{background:#202838;border:1px solid #323b50;color:#eaf0fb;border-radius:9px;height:30px;padding:0 10px;cursor:pointer}.o4d-toolbar button.active,.o4d-toolbar button:hover{background:#e8eefc;color:#111827;border-color:#e8eefc}.o4d-canvaswrap canvas{flex:1;display:block;width:100%;height:calc(100% - 44px);cursor:grab}.o4d-canvaswrap canvas:active,.o4d-canvaswrap canvas.space-pan{cursor:grabbing}.o4d-canvaswrap canvas.zoom-tool{cursor:zoom-in}.o4d-canvaswrap canvas.zoom-out-tool{cursor:zoom-out}.o4d-canvaswrap canvas.split-hover{cursor:ew-resize}.o4d-status{position:absolute;left:14px;bottom:14px;right:14px;background:rgba(0,0,0,.62);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:9px 11px;font-size:12px;color:#dfe7f5;pointer-events:none}
  `;
  document.head.appendChild(style);
}


function roundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawDirtyPresetRow(node, ctx) {
  const presetWidget = widget(node, "preset");
  const y = Number.isFinite(presetWidget?.last_y) ? presetWidget.last_y : 58;
  const h = Number.isFinite(presetWidget?.computedHeight) ? presetWidget.computedHeight : 28;
  ctx.save();
  ctx.globalAlpha = 1;
  roundedRectPath(ctx, 5, y - 2, Math.max(40, node.size?.[0] - 10 || 300), h + 4, 8);
  ctx.fillStyle = "rgba(255, 42, 42, 0.16)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 75, 75, 0.95)";
  ctx.stroke();
  ctx.fillStyle = "#ff6969";
  ctx.font = "bold 10px Arial";
  ctx.textAlign = "right";
  ctx.fillText("MODIFIED", Math.max(40, node.size?.[0] - 12 || 300), y + h - 7);
  ctx.restore();
}

app.registerExtension({
  name: EXTENSION_NAME,
  async beforeRegisterNodeDef(nodeType, nodeData) {
    const spec = NODE_SPECS[nodeData.name];
    if (!spec) return;
    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const ret = onNodeCreated?.apply(this, arguments);
      hideRawSettingsWidget(this);
      bindPresetWidgetToEmbeddedSettings(this, spec);
      if (!this.widgets?.some((w) => w.name === "Open APP")) {
        this.addWidget("button", "Open APP", "open", () => openSharpnessApp(this, spec));
      }
      this.setSize([360, Math.max(this.size?.[1] || 0, 150)]);
      return ret;
    };

    const onDrawForeground = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function (ctx) {
      const ret = onDrawForeground?.apply(this, arguments);
      if (this.__o4dSharpnessPresetDirty) drawDirtyPresetRow(this, ctx);
      return ret;
    };
  },
});
