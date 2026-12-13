import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
  APP_LAYOUTS, APP_TOKENS, BLEND_MODES, DEFAULT_CURVES, DEFAULT_CURVES_JSON, GRAIN_TYPES, MODE_COLORS, PIPELINES,
  accessibleName, clamp, clampNotice, cloneDefaultCurves, createNoticeBoard, curvesToJson, emptyState,
  curveLut, extractFirstVideoFrame, filmPreviewNoise, formatNumeric, loadPreviewFrame, normalizeCurvePoints, normalizeSettings, numericSpec,
  parseCurvesPayload, previewCacheRoot, previewToken, rangeLabel, rejectNotice, resolutionLabel, resolveEdit, presetLabel, resolvePreviewSource, serverUrl, stepValue,
} from "./fxmax_ui_core.js";

const EXTENSION_NAME = "Orion4D.FXMax";
const BACKEND_BASE = "/orion4d_fxmax";
const CURVE_CHANNELS = ["rgb", "r", "g", "b"];
const CURVE_LABELS = { rgb: "RGB", r: "Red", g: "Green", b: "Blue" };
const CURVE_COLORS = { rgb: "rgba(255,220,0,1)", r: "rgba(255,80,80,1)", g: "rgba(80,230,80,1)", b: "rgba(80,130,255,1)" };

// The sidebar, header name and icon of each node type are data: APP_LAYOUTS in fxmax_ui_core.js.
const NODE_SPECS = {
  Orion4D_FXMax: { nodeType: "sharpnessmax" },
  Orion4D_FXMax_Clarity: { nodeType: "clarity" },
  Orion4D_FXMax_Texture: { nodeType: "texture" },
  Orion4D_FXMax_SmartSharpen: { nodeType: "smart_sharpen" },
  Orion4D_FXMax_UnsharpMask: { nodeType: "unsharp_mask" },
  Orion4D_FXMax_HighPass: { nodeType: "high_pass" },
  Orion4D_FXMax_ChannelMixer: { nodeType: "color_fx_channel_mixer" },
  Orion4D_FXMax_ColorBalance: { nodeType: "color_fx_color_balance" },
  Orion4D_FXMax_CSSFilters: { nodeType: "color_fx_css_filters" },
  Orion4D_FXMax_DCTLToneMapper: { nodeType: "color_fx_dctl_tone_mapper" },
  Orion4D_FXMax_HSL: { nodeType: "color_fx_hsl" },
  Orion4D_FXMax_Matrix3x3: { nodeType: "color_fx_matrix_3x3" },
  Orion4D_FXMax_PhotoFilter: { nodeType: "color_fx_photo_filter" },
  Orion4D_FXMax_Vibrance: { nodeType: "color_fx_vibrance" },
  Orion4D_FXMax_Curves: { nodeType: "color_fx_curves" },
  Orion4D_FXMax_FilmGrain: { nodeType: "color_fx_film_grain" },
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

// The preset widget's label marks edited settings: both node renderers draw it, while only the classic
// one calls onDrawForeground.
function setPresetModified(node, modified) {
  node.__o4dSharpnessPresetDirty = modified;
  const w = widget(node, "preset");
  if (!w) return;
  if (w.__o4dFxMaxLabel === undefined) w.__o4dFxMaxLabel = w.label ?? null;
  w.label = modified ? `${w.__o4dFxMaxLabel || w.name} • modified` : w.__o4dFxMaxLabel ?? undefined;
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
    // Never embed a substitute under the missing name: the node would then render the wrong settings.
    // Left alone, the queue refuses the node and names the preset.
    if (payload.fallback) {
      console.warn(`FilmHouse: ${presetFallbackNotice(name, payload.substituted)}`);
      return;
    }
    writeEmbeddedSettings(node, nodeType, payload.name || name, payload.settings || {});
    setPresetModified(node, false);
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

// Static markup authored here; nothing from data reaches innerHTML.
const ICONS = {
  star: [2, '<path d="M12 3l2.2 5.6L20 9.3l-4.5 3.8L17 19l-5-3.2L7 19l1.5-5.9L4 9.3l5.8-.7z"/>'],
  film: [2, '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>'],
  fullscreen: [1.75, '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'],
  close: [1.75, '<path d="M6 6l12 12M18 6L6 18"/>'],
  plus: [2, '<path d="M12 5v14M5 12h14"/>'],
  save: [2, '<path d="M5 4h11l3 3v13H5z M8 4v5h7V4 M8 20v-6h8v6"/>'],
  trash: [2, '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'],
  chevronDown: [2, '<path d="M6 9l6 6 6-6"/>'],
  chevronRight: [2.25, '<path d="M9 6l6 6-6 6"/>'],
  pan: [1.75, '<path d="M8 13V5a1.5 1.5 0 013 0v6M11 11V4a1.5 1.5 0 013 0v7M14 11V6a1.5 1.5 0 013 0v8c0 4-3 7-6.5 7S5 18.5 4 16l-1.5-3.5a1.5 1.5 0 012.6-1.4L8 14"/>'],
  zoom: [1.75, '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M11 8.5v5M8.5 11h5"/>'],
  video: [1.75, '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 9.5v5l4-2.5z"/>'],
};

function icon(name, size) {
  const [stroke, shapes] = ICONS[name];
  const span = makeEl("span", "ppx-icon");
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
  return span;
}

function makeButton(className, text, iconName, size) {
  const b = makeEl("button", className);
  b.type = "button";
  if (iconName) b.appendChild(icon(iconName, size));
  if (text) b.appendChild(makeEl("span", null, text));
  return b;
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

// The one place a request is sent. `route` is a server route: the API client adds the path prefix.
async function fetchJSON(route, options = {}) {
  const res = await (typeof api?.fetchApi === "function" ? api.fetchApi(route, options) : fetch(route, options));
  if (!res.ok) {
    const text = await res.text();
    let reason = "";
    try { reason = JSON.parse(text).error; } catch (_) {}
    throw new Error(reason || text);
  }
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

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Unable to load ${url}`));
    img.src = url;
  });
}

// Links and nodes are looked up in the graph that holds the node: inside a subgraph, that is not
// app.graph, and the same numbers there name other nodes.
const previewGraph = {
  toUrl: (route) => serverUrl(route, api),
  originOf(node, inputName) {
    const graph = node.graph ?? app.graph;
    const input = node.inputs?.find((i) => i.name === inputName) || (inputName === "image" ? node.inputs?.[0] : null);
    const linkId = input?.link;
    const link = linkId ? graph?.links?.[linkId] ?? graph?.links?.get?.(linkId) ?? null : null;
    return link ? graph.getNodeById?.(link.origin_id) ?? null : null;
  },
};

function fitRect(srcW, srcH, dstW, dstH, zoom = 1, panX = 0, panY = 0) {
  const scale = Math.min(dstW / srcW, dstH / srcH) * zoom;
  const w = srcW * scale;
  const h = srcH * scale;
  return { x: (dstW - w) / 2 + panX, y: (dstH - h) / 2 + panY, w, h, scale };
}

function imageDataFromImage(img, maxSize = 1024) {
  const naturalWidth = img.naturalWidth || img.videoWidth;
  const naturalHeight = img.naturalHeight || img.videoHeight;
  const ratio = Math.min(1, maxSize / Math.max(naturalWidth, naturalHeight));
  const w = Math.max(1, Math.round(naturalWidth * ratio));
  const h = Math.max(1, Math.round(naturalHeight * ratio));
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

function createNumberField(label, key, spec, value, { onCommit, onNotice, name = label, ariaLabel = name }) {
  const wrap = makeEl("label", "ppx-row ppx-numrow");
  const text = makeEl("span", "ppx-row-label", label);
  const hint = makeEl("span", "ppx-range", rangeLabel(spec));
  hint.id = `ppx-range-${key}`;
  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "decimal";
  input.className = "ppx-num";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", ariaLabel);
  input.setAttribute("aria-describedby", hint.id);
  wrap.append(text, hint, input);

  let current = value;
  let editing = false; // an uncommitted edit, including a rejected one still on screen
  function show(next) {
    current = next;
    editing = false;
    input.value = formatNumeric(next);
    input.removeAttribute("aria-invalid");
  }
  function commit(next, clamped) {
    const changed = next !== current;
    show(next);
    const notice = clamped ? clampNotice(name, next) : "";
    if (changed) onCommit(next, notice);
    else if (notice) onNotice(notice, "info");
  }
  function confirmEdit(leaving) {
    const result = resolveEdit(input.value, spec, current);
    if (result.action === "commit" || result.action === "unchanged") {
      commit(result.value, result.clamped);
      return;
    }
    onNotice(rejectNotice(name, result.action, current), "error");
    if (leaving) show(current);
    else input.setAttribute("aria-invalid", "true");
  }

  input.addEventListener("input", () => { editing = true; input.removeAttribute("aria-invalid"); });
  input.addEventListener("blur", () => { if (editing) confirmEdit(true); });
  input.addEventListener("keydown", (e) => {
    if (!["Enter", "Escape", "ArrowUp", "ArrowDown"].includes(e.key) || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Enter") confirmEdit(false);
    else if (e.key === "Escape") show(current);
    else {
      const typed = resolveEdit(input.value, spec, current);
      commit(stepValue(typed.value, spec, e.key === "ArrowUp" ? 1 : -1, e.shiftKey ? 10 : 1), typed.clamped);
    }
  });
  show(value);
  return { wrap, input, show, isEditing: () => editing };
}

function createSelect(label, options, value, onChange, ariaLabel = label) {
  const wrap = makeEl("label", "ppx-row");
  const box = makeEl("span", "ppx-selectbox");
  const select = document.createElement("select");
  select.setAttribute("aria-label", ariaLabel);
  for (const [optionValue, text] of options) {
    const opt = document.createElement("option");
    opt.value = optionValue;
    opt.textContent = text;
    if (String(optionValue) === String(value)) opt.selected = true;
    select.appendChild(opt);
  }
  select.addEventListener("change", () => onChange(select.value));
  box.append(select, icon("chevronDown", 14));
  wrap.append(makeEl("span", "ppx-row-label", label), box);
  return { wrap, select };
}

// An on/off setting as a two-option switch; the value stays a boolean.
function createSwitch(label, value, onChange, ariaLabel = label) {
  const wrap = makeEl("div", "ppx-row");
  const group = makeEl("div", "ppx-switch");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", ariaLabel);
  const buttons = [false, true].map((state) => {
    const b = makeButton("ppx-switch-option", state ? "On" : "Off");
    b.addEventListener("click", () => {
      set(state);
      onChange(state);
    });
    group.appendChild(b);
    return b;
  });
  function set(next) {
    buttons.forEach((b, index) => b.setAttribute("aria-pressed", String(Boolean(next) === Boolean(index))));
  }
  set(value);
  wrap.append(makeEl("span", "ppx-row-label", label), group);
  return { wrap, set };
}

// A hex color as text, with the native color input as its swatch.
function createColorField(label, value, onInput, ariaLabel = label) {
  const wrap = makeEl("div", "ppx-row");
  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.className = "ppx-swatch";
  colorInput.setAttribute("aria-label", `${ariaLabel} picker`);
  colorInput.value = /^#?[0-9a-fA-F]{6}$/.test(String(value || "")) ? "#" + String(value).replace("#", "") : "#EC8A3C";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "ppx-hex";
  input.value = value ?? "";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", ariaLabel);
  colorInput.addEventListener("input", () => {
    input.value = colorInput.value.toUpperCase();
    onInput(input.value);
  });
  input.addEventListener("input", () => {
    let v = input.value.trim();
    if (v && !v.startsWith("#")) v = "#" + v;
    input.value = v.toUpperCase();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) colorInput.value = v;
    onInput(input.value);
  });
  wrap.append(makeEl("span", "ppx-row-label", label), colorInput, input);
  return { wrap, input, colorInput };
}


function createCurvesEditor(value, getMode, onChange) {
  let active = "rgb";
  let curves = parseCurvesPayload(value);
  let dragging = -1;
  const wrap = makeEl("div", "ppx-curves");
  const header = makeEl("div", "ppx-curves-head");
  const channel = document.createElement("select");
  channel.setAttribute("aria-label", "Curve channel");
  for (const ch of CURVE_CHANNELS) {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = CURVE_LABELS[ch];
    channel.appendChild(opt);
  }
  const resetChannel = makeButton("ppx-ghost", "Reset channel");
  const resetAll = makeButton("ppx-ghost", "Reset all");
  header.append(channel, resetChannel, resetAll);

  const canvas = document.createElement("canvas");
  canvas.width = 280;
  canvas.height = 280;
  canvas.className = "ppx-curves-canvas";
  const hint = makeEl("div", "ppx-curves-hint", "Click to add • drag points • double-click a point to delete");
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
    ctx.fillStyle = APP_TOKENS.field;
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
  const existing = document.querySelector(".ppx-overlay");
  if (existing) existing.remove();

  injectStyles();

  const nodeType = spec.nodeType || "sharpnessmax";
  const layout = APP_LAYOUTS[nodeType];
  hideRawSettingsWidget(node);
  const overlay = makeEl("div", "ppx-overlay");
  for (const [name, value] of Object.entries(APP_TOKENS)) {
    overlay.style.setProperty(`--ppx-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value);
  }
  const panel = makeEl("div", "ppx-panel");
  const header = makeEl("header", "ppx-header");
  const appIcon = icon(layout.icon, 20);
  appIcon.classList.add("ppx-app-icon");
  const fullBtn = makeButton("ppx-iconbtn", "", "fullscreen", 18);
  const closeBtn = makeButton("ppx-iconbtn", "", "close", 18);
  const nameButton = (b, name) => { b.title = name; b.setAttribute("aria-label", name); };
  nameButton(fullBtn, "Full screen");
  nameButton(closeBtn, "Close");
  header.append(appIcon, makeEl("h1", "ppx-title", layout.appName), makeEl("span", "ppx-chip", `Node #${node.id}`),
    makeEl("span", "ppx-category", layout.category), makeEl("span", "ppx-spacer"), fullBtn, closeBtn);

  const body = makeEl("div", "ppx-body");
  const sidebar = makeEl("aside", "ppx-sidebar");
  const main = makeEl("main", "ppx-main");

  const toolbar = makeEl("div", "ppx-toolbar");
  const group = (name, className, buttons) => {
    const wrap = makeEl("div", className);
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", name);
    wrap.append(...buttons);
    return wrap;
  };
  const toolButtons = { pan: makeButton("ppx-segment", "Pan", "pan", 15), zoom: makeButton("ppx-segment", "Zoom", "zoom", 15) };
  toolButtons.pan.title = "Temporary shortcut: hold Space";
  toolButtons.zoom.title = "Click = zoom in; hold Alt = zoom out";
  const fitBtn = makeButton("ppx-ghost", "Fit");
  const actualBtn = makeButton("ppx-ghost", "100%");
  const zoomReadout = makeEl("span", "ppx-zoom", "—");
  const viewButtons = Object.fromEntries([["before", "Before"], ["after", "After"], ["split", "Split"], ["side", "Side by side"]]
    .map(([id, text]) => [id, makeButton("ppx-segment ppx-view", text)]));
  viewButtons.split.title = "Drag the vertical divider to move the comparison split";
  toolbar.append(group("Tool", "ppx-segmented", Object.values(toolButtons)), group("Zoom level", "ppx-zoombuttons", [fitBtn, actualBtn]),
    zoomReadout, makeEl("span", "ppx-spacer"), group("View", "ppx-segmented", Object.values(viewButtons)));

  const stage = makeEl("div", "ppx-stage");
  const canvas = document.createElement("canvas");
  const card = makeEl("div", "ppx-empty");
  const cardIcon = icon("video", 24);
  cardIcon.classList.add("ppx-empty-icon");
  const cardTitle = makeEl("h2");
  const cardText = makeEl("p", "ppx-empty-text");
  const cardNote = makeEl("p", "ppx-empty-note");
  card.append(cardIcon, cardTitle, cardText, cardNote);
  card.hidden = true;
  stage.append(canvas, card);

  const status = makeEl("div", "ppx-status");
  const sourceRow = makeEl("div", "ppx-source");
  const sourceLabel = makeEl("span", "ppx-source-label");
  const sourceBadge = makeEl("span", "ppx-source-badge");
  sourceRow.append(makeEl("span", "ppx-source-dot"), sourceLabel, sourceBadge);
  sourceRow.hidden = true;
  const resolution = makeEl("span", "ppx-resolution");
  const message = makeEl("span", "ppx-message", "Loading…");
  // No preview parity is proven yet, so every preview is labelled.
  const parity = makeEl("span", "ppx-parity", "Approximate");
  parity.setAttribute("role", "note");
  parity.setAttribute("aria-label", "Approximate: the browser preview approximates the render");
  parity.title = "The browser preview approximates the render";
  parity.hidden = true;
  status.append(sourceRow, resolution, makeEl("span", "ppx-spacer"), message, parity);
  main.append(toolbar, stage, status);

  body.append(sidebar, main);
  panel.append(header, body);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  let state = normalizeSettings({}, nodeType);
  let presetName = getWidgetValue(node, "preset", "Soft Portrait");
  let presets = [];
  let sources = null;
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
  let keyboardFocus = false;
  const controls = [];
  const notices = createNoticeBoard();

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
    setPresetModified(node, isDirty);
    presetBlock.classList.toggle("dirty", isDirty);
    presetState.textContent = isDirty ? "Modified" : "Saved";
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
  }

  function markSettingsChanged() {
    notices.clear();
    writeEmbeddedSettings(node, nodeType, presetName, state);
    setPresetDirty(true);
    schedulePreview();
  }

  function setStatus(text) {
    message.textContent = text;
    message.title = text;
  }

  // Where the previewed frame comes from. It stays while the message beside it changes.
  function setSource({ tone, label, badge }) {
    sourceRow.hidden = false;
    sourceRow.dataset.tone = tone;
    sourceLabel.textContent = label;
    sourceLabel.title = label;
    sourceBadge.textContent = badge;
  }

  function showEmpty(state) {
    card.hidden = !state;
    if (!state) return;
    cardTitle.textContent = state.title;
    cardText.replaceChildren(state.lead, ...(state.strong ? [makeEl("strong", null, state.strong), state.tail] : []));
    cardNote.textContent = state.note;
  }

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    draw();
  }

  function syncToolbar() {
    for (const [id, button] of Object.entries(toolButtons)) button.setAttribute("aria-pressed", String(tool === id));
    for (const [id, button] of Object.entries(viewButtons)) button.setAttribute("aria-pressed", String(mode === id));
  }

  for (const [id, button] of Object.entries(toolButtons)) button.addEventListener("click", () => { tool = id; syncToolbar(); draw(); });
  for (const [id, button] of Object.entries(viewButtons)) button.addEventListener("click", () => { mode = id; syncToolbar(); draw(); });
  fitBtn.addEventListener("click", () => { zoom = 1; panX = 0; panY = 0; draw(); });
  actualBtn.addEventListener("click", () => {
    if (!sourceData) return;
    const r = fitRect(sourceData.width, sourceData.height, canvas.width, canvas.height, 1, 0, 0);
    zoom = 1 / r.scale;
    panX = 0;
    panY = 0;
    draw();
  });

  // An image on the dotted ground, with rounded corners and a faint outline.
  function drawFramed(ctx, rect, dpr, paint) {
    ctx.save();
    roundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, 4 * dpr);
    ctx.clip();
    paint();
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,.1)";
    ctx.lineWidth = dpr;
    roundedRectPath(ctx, rect.x + dpr / 2, rect.y + dpr / 2, rect.w - dpr, rect.h - dpr, 4 * dpr);
    ctx.stroke();
    ctx.restore();
  }

  function drawChip(ctx, text, rect, side, dpr) {
    ctx.save();
    ctx.font = `600 ${11 * dpr}px Inter, system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 16 * dpr;
    const h = 21 * dpr;
    const x = side === "right" ? rect.x + rect.w - 12 * dpr - w : rect.x + 12 * dpr;
    const y = rect.y + 12 * dpr;
    ctx.fillStyle = "rgba(12,13,16,.72)";
    roundedRectPath(ctx, x, y, w, h, 6 * dpr);
    ctx.fill();
    ctx.fillStyle = APP_TOKENS.text;
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 8 * dpr, y + h / 2);
    ctx.restore();
  }

  function drawSplitHandle(ctx, rect, dpr) {
    const x = rect.x + rect.w * split;
    const y = clamp(rect.y + rect.h / 2, 16 * dpr, Math.max(16 * dpr, canvas.height - 16 * dpr));
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.4)";
    ctx.shadowBlur = 4 * dpr;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x - dpr, rect.y, 2 * dpr, rect.h);
    ctx.beginPath();
    ctx.arc(x, y, 16 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = APP_TOKENS.panel;
    ctx.lineWidth = 1.5 * dpr;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const direction of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x + direction * 3 * dpr, y - 3.5 * dpr);
      ctx.lineTo(x + direction * 6.5 * dpr, y);
      ctx.lineTo(x + direction * 3 * dpr, y + 3.5 * dpr);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawSideBySide(ctx, dpr) {
    const gap = 18;
    const half = (canvas.width - gap) / 2;
    const r1 = fitRect(originalCanvas.width, originalCanvas.height, half, canvas.height, zoom, panX, panY);
    const r2 = fitRect(processedCanvas.width, processedCanvas.height, half, canvas.height, zoom, panX, panY);
    const right = { ...r2, x: half + gap + r2.x };
    drawFramed(ctx, r1, dpr, () => ctx.drawImage(originalCanvas, r1.x, r1.y, r1.w, r1.h));
    drawFramed(ctx, right, dpr, () => ctx.drawImage(processedCanvas, right.x, right.y, right.w, right.h));
    drawChip(ctx, "BEFORE", r1, "left", dpr);
    drawChip(ctx, "AFTER", right, "left", dpr);
    return r1.scale;
  }

  function draw() {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height); // the dotted ground is the stage behind
    displayRect = null;

    if (!originalCanvas || !processedCanvas) {
      zoomReadout.textContent = "—";
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    let scale;
    if (mode === "side") {
      scale = drawSideBySide(ctx, dpr);
    } else {
      const rect = fitRect(originalCanvas.width, originalCanvas.height, canvas.width, canvas.height, zoom, panX, panY);
      displayRect = rect;
      scale = rect.scale;
      drawFramed(ctx, rect, dpr, () => {
        ctx.drawImage(mode === "before" ? originalCanvas : processedCanvas, rect.x, rect.y, rect.w, rect.h);
        if (mode !== "split") return;
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, rect.w * split, rect.h);
        ctx.clip();
        ctx.drawImage(originalCanvas, rect.x, rect.y, rect.w, rect.h);
      });
      if (mode !== "after") drawChip(ctx, "BEFORE", rect, "left", dpr);
      if (mode !== "before") drawChip(ctx, "AFTER", rect, "right", dpr);
      if (mode === "split") drawSplitHandle(ctx, rect, dpr);
    }
    zoomReadout.textContent = `${Math.round(scale * 100)}%`;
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
          setStatus("Local preview updated");
          parity.hidden = false;
          refreshControlsValues({ keepEdits: true });
          draw();
        } catch (err) {
          setStatus(String(err.message || err));
        }
      }, 15);
    }, wait);
  }

  function refreshControlsValues({ keepEdits = false } = {}) {
    for (const c of controls) {
      if (c.kind === "number") {
        if (!keepEdits || !c.isEditing()) c.show(state[c.key]);
      } else if (c.kind === "select") {
        c.select.value = String(state[c.key]);
      } else if (c.kind === "switch") {
        c.set(state[c.key]);
      } else if (c.kind === "color") {
        c.input.value = state[c.key] ?? "";
        if (/^#?[0-9a-fA-F]{6}$/.test(String(state[c.key] ?? ""))) {
          c.colorInput.value = ("#" + String(state[c.key]).replace("#", "")).toUpperCase();
        }
      } else if (c.kind === "curves") {
        c.editor?.setFromJson?.(state[c.key] || DEFAULT_CURVES_JSON);
      }
    }
  }

  // One control of the layout; `sectionId` is where its notices appear.
  function buildControl(sectionId, item) {
    const { kind, key, label, name = label } = item;
    const ariaLabel = accessibleName(item);
    const set = (value) => { state[key] = value; markSettingsChanged(); };
    let built;
    if (kind === "number") {
      built = createNumberField(label, key, numericSpec(nodeType, key), state[key], {
        name,
        ariaLabel,
        onCommit: (value, note) => {
          set(value);
          if (note) notices.show(sectionId, note, "info");
        },
        onNotice: (note, tone) => notices.show(sectionId, note, tone),
      });
    } else if (kind === "select") {
      built = createSelect(label, item.options, state[key], set, ariaLabel);
    } else if (kind === "switch") {
      built = createSwitch(label, state[key], set, ariaLabel);
    } else if (kind === "color") {
      built = createColorField(label, state[key], set, ariaLabel);
    } else {
      const editor = createCurvesEditor(state[key] || DEFAULT_CURVES_JSON, () => state.curve_mode || "Smooth", set);
      const wrap = makeEl("div", "ppx-curves-block");
      wrap.append(makeEl("span", "ppx-row-label", label), editor.wrap);
      built = { wrap, editor };
    }
    controls.push({ kind, key, ...built });
    return built.wrap;
  }

  // Sections open or closed as the user leaves them, while the APP is open.
  function buildSection({ id, title, open, controls: items }) {
    const box = makeEl("section", "ppx-section");
    const head = makeButton("ppx-section-head", "", "chevronRight", 14);
    const meta = makeEl("span", "ppx-section-meta", `${items.length} setting${items.length === 1 ? "" : "s"}`);
    head.append(makeEl("span", "ppx-section-title", title), makeEl("span", "ppx-spacer"), meta);
    const content = makeEl("div", "ppx-section-body");
    content.id = `ppx-section-${id}`;
    head.setAttribute("aria-controls", content.id);
    const notice = makeEl("p", "ppx-notice");
    notices.add(id, notice);
    content.append(...items.map((item) => buildControl(id, item)), notice);
    const setOpen = (next) => {
      head.setAttribute("aria-expanded", String(next));
      content.hidden = !next;
      meta.hidden = next;
    };
    head.addEventListener("click", () => setOpen(content.hidden));
    setOpen(open);
    box.append(head, content);
    return box;
  }

  async function loadPresetIntoUI(name) {
    try {
      const payload = await getPreset(nodeType, name);
      // A substitute goes under its own name, and the APP says which preset was missing.
      presetName = payload.fallback ? payload.substituted : payload.name || name;
      state = normalizeSettings(payload.settings || {}, nodeType);
      presetSelect.value = presetName;
      syncDeleteButton();
      node.__o4dFxMaxAppIsWritingPreset = true;
      setWidgetValue(node, "preset", presetName);
      node.__o4dFxMaxAppIsWritingPreset = false;
      writeEmbeddedSettings(node, nodeType, presetName, state);
      notices.clear();
      refreshControlsValues();
      setPresetDirty(false);
      schedulePreview();
      setStatus(`Preset loaded: ${presetName}`);
      if (payload.fallback) showPresetFallback(name);
    } catch (err) {
      setStatus(`Unable to load preset: ${String(err.message || err)}`);
    }
  }

  // In the notice row, not the status line: the preview that follows a load rewrites the status.
  function showPresetFallback(missing) {
    const note = presetFallbackNotice(missing, presetName);
    if (note) notices.show(layout.sections[0].id, note, "error");
  }

  async function refreshPresetList(selected = null) {
    const payload = await listPresets(nodeType);
    presets = payload.presets || [];
    sources = payload.sources || null;
    if (!presets.length) presets = ["Soft Portrait"];
    updatePresetWidgetOptions(node, presets, selected);
    presetSelect.innerHTML = "";
    for (const p of presets) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = presetLabel(p, sources?.[p]);
      presetSelect.appendChild(opt);
    }
    presetName = selected && presets.includes(selected) ? selected : (presets.includes(presetName) ? presetName : presets[0]);
    presetSelect.value = presetName;
    syncDeleteButton();
  }

  // Only a preset of the user's can be deleted. A server that reports no sources decides by itself.
  function syncDeleteButton() {
    deleteBtn.disabled = Boolean(sources) && sources[presetName]?.source !== "user";
    deleteBtn.title = deleteBtn.disabled ? "Built-in presets cannot be deleted" : "";
  }

  const presetBlock = makeEl("div", "ppx-preset");
  const presetHead = makeEl("div", "ppx-preset-head");
  const presetTitle = makeEl("label", "ppx-preset-title", "Preset");
  presetTitle.htmlFor = "ppx-preset-select";
  const presetState = makeEl("span", "ppx-preset-state", "Saved");
  presetHead.append(presetTitle, presetState);
  const presetBox = makeEl("span", "ppx-selectbox");
  const presetSelect = document.createElement("select");
  presetSelect.id = "ppx-preset-select";
  presetSelect.addEventListener("change", () => loadPresetIntoUI(presetSelect.value));
  presetBox.append(presetSelect, icon("chevronDown", 16));

  const manage = makeEl("div", "ppx-manage");
  const newBtn = makeButton("ppx-secondary", "New", "plus", 14);
  const saveBtn = makeButton("ppx-secondary", "Save", "save", 14);
  const deleteBtn = makeButton("ppx-secondary", "Delete", "trash", 14);
  manage.append(newBtn, saveBtn, deleteBtn);
  presetBlock.append(presetHead, presetBox, manage);

  const scrollArea = makeEl("div", "ppx-scrollarea");
  const scroll = makeEl("div", "ppx-scroll");
  scroll.append(...layout.sections.map(buildSection));
  scrollArea.appendChild(scroll);

  const footer = makeEl("div", "ppx-footer");
  const saveClose = makeButton("ppx-primary", "Save & close");
  footer.append(saveClose, makeEl("p", null, "Saves the JSON preset and syncs the node"));
  sidebar.append(presetBlock, scrollArea, footer);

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
    const name = promptPresetName("New Preset");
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
      // Without the user's override, the built-in preset of the same name is what remains.
      const next = payload.presets?.includes(presetName) ? presetName : payload.presets?.[0] || "Soft Portrait";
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
    nameButton(fullBtn, panel.classList.contains("fullscreen") ? "Window" : "Full screen");
    try {
      if (panel.classList.contains("fullscreen") && document.fullscreenElement !== panel) await panel.requestFullscreen?.();
      else if (!panel.classList.contains("fullscreen") && document.fullscreenElement === panel) await document.exitFullscreen?.();
    } catch (_) {}
    setTimeout(resizeCanvas, 60);
  });

  // A mouse click never focuses a toolbar button, so holding Space afterwards still pans; it does
  // commit a field being edited, as clicking the preview does.
  toolbar.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (panel.contains(document.activeElement)) document.activeElement.blur();
  });
  overlay.addEventListener("pointerdown", () => { keyboardFocus = false; }, true);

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
    if (panel.contains(document.activeElement)) document.activeElement.blur();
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
    if (e.key === "Tab") keyboardFocus = true;
    if (isEditableTarget(e.target)) return;
    // Space activates a button the keyboard reached; elsewhere it is the temporary pan key.
    if (e.code === "Space" && keyboardFocus && e.target?.tagName === "BUTTON") return;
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
  resizeObs.observe(stage);

  const cleanup = () => {
    window.removeEventListener("keydown", keydown);
    window.removeEventListener("keyup", keyup);
    resizeObs.disconnect();
  };
  const oldRemove = overlay.remove.bind(overlay);
  overlay.remove = () => { cleanup(); oldRemove(); };

  async function loadPreview() {
    const stamp = Date.now();
    const source = resolvePreviewSource(node, previewGraph, "image");
    const maskSource = resolvePreviewSource(node, previewGraph, "mask");
    // One root for the frame and its mask, so the two never come from different runs.
    const isStored = (url) => fetchJSON(`${url}?t=${stamp}`).then(() => true, () => false);
    let root = null;
    const cacheUrl = async (kind) => {
      const inRootGraph = !node.graph || node.graph === app.graph;
      root ??= previewCacheRoot(BACKEND_BASE, node.id, node.__o4dPreviewToken, isStored, inRootGraph);
      const base = await root;
      if (!base) throw new Error("no stored run of this node");
      return serverUrl(`${base}?kind=${kind}&t=${stamp}`, api);
    };
    const fresh = (url) => `${url}${url.includes("?") ? "&" : "?"}t=${stamp}`;
    const still = async (url) => {
      const img = await loadImage(url);
      return { data: imageDataFromImage(img), width: img.naturalWidth, height: img.naturalHeight };
    };

    if (source?.kind === "video") setStatus(`Reading the first frame of ${source.name}…`);
    const { frame, row } = await loadPreviewFrame(source, {
      loadImage: (url) => still(fresh(url)),
      loadVideo: (url, startTime) => extractFirstVideoFrame(
        fresh(url),
        (video) => ({ data: imageDataFromImage(video), width: video.videoWidth, height: video.videoHeight }),
        { document, startTime },
      ),
      loadCache: async () => still(await cacheUrl("original")),
    });
    setSource(row);
    resolution.textContent = resolutionLabel(row.tone, frame, frame?.data);
    showEmpty(frame ? null : emptyState(source));

    if (!frame) {
      setStatus(source ? "Waiting for a run" : "Waiting for an input");
      draw();
      return;
    }

    let mask = null;
    if (maskSource?.kind === "image") {
      try { mask = await loadImage(fresh(maskSource.url)); } catch (_) { mask = null; }
    }
    if (!mask) {
      try { mask = await loadImage(await cacheUrl("mask")); } catch (_) { mask = null; }
    }

    sourceData = frame.data;
    maskData = maskDataFromImage(mask, sourceData.width, sourceData.height);
    schedulePreview();
  }

  try {
    const requested = presetName;
    await refreshPresetList(presetName);
    const missing = presets.includes(requested) ? "" : requested;
    const embedded = readEmbeddedSettings(node, nodeType);
    if (embedded) {
      presetName = embedded.preset || presetName;
      state = normalizeSettings(embedded.settings || {}, nodeType);

      if (presetName && !presets.includes(presetName)) presets.push(presetName);
      ensureSelectOption(presetSelect, presetName);
      presetSelect.value = presetName;
      syncDeleteButton();
      ensurePresetOption(node, presetName);

      node.__o4dFxMaxAppIsWritingPreset = true;
      setWidgetValue(node, "preset", presetName);
      node.__o4dFxMaxAppIsWritingPreset = false;

      refreshControlsValues();

      let localMatchesEmbedded = false;
      let localMissing = false;
      try {
        const localPayload = await getPreset(nodeType, presetName);
        localMissing = Boolean(localPayload.fallback);
        localMatchesEmbedded = !localMissing && settingsAreEqual(localPayload.settings || {}, state, nodeType);
      } catch (_) {
        localMatchesEmbedded = false;
      }

      setPresetDirty(!localMatchesEmbedded);
      schedulePreview();
      setStatus(localMatchesEmbedded
        ? `Embedded workflow settings loaded from preset: ${presetName}.`
        : localMissing
          ? `Embedded workflow settings loaded. There is no “${presetName}” preset here.`
          : `Embedded workflow settings loaded. They differ from the local “${presetName}” preset.`);
      showPresetFallback(missing);
    } else {
      await loadPresetIntoUI(presetName);
      showPresetFallback(missing);
    }
  } catch (err) {
    setStatus(`Preset error: ${String(err.message || err)}`);
  }

  syncToolbar();
  resizeCanvas();
  await loadPreview();
}

// Every rule is scoped under the overlay; colors come from APP_TOKENS through --ppx-* properties.
const APP_STYLES = `
.ppx-overlay{position:fixed;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.62);font-family:Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;color:var(--ppx-text)}
.ppx-overlay *{box-sizing:border-box}
.ppx-overlay [hidden]{display:none!important}
.ppx-overlay :where(button,input,select){font-family:inherit;margin:0}
.ppx-overlay :where(button){cursor:pointer}
.ppx-overlay :where(h1,h2,p){margin:0}
.ppx-overlay :focus-visible{outline:2px solid var(--ppx-accent);outline-offset:2px}
.ppx-overlay .ppx-icon{display:inline-flex;flex:none}
.ppx-overlay .ppx-spacer{flex:1}
.ppx-overlay .ppx-panel{width:min(1480px,96vw);height:min(900px,92vh);display:flex;flex-direction:column;overflow:hidden;background:var(--ppx-panel);border:1px solid var(--ppx-panel-border);border-radius:16px;box-shadow:0 22px 80px rgba(0,0,0,.55)}
.ppx-overlay .ppx-panel.fullscreen{width:100vw;height:100vh;border:0;border-radius:0}
.ppx-overlay .ppx-header{height:56px;flex:none;display:flex;align-items:center;gap:14px;padding:0 12px 0 20px;border-bottom:1px solid var(--ppx-divider-strong)}
.ppx-overlay .ppx-app-icon{color:var(--ppx-accent)}
.ppx-overlay .ppx-title{font-size:16px;font-weight:600;letter-spacing:-.01em;white-space:nowrap;line-height:1.4;color:var(--ppx-text)}
.ppx-overlay .ppx-chip{font-size:12px;color:var(--ppx-chip-text);border:1px solid var(--ppx-button-border);border-radius:6px;padding:2px 7px;white-space:nowrap}
.ppx-overlay .ppx-category{font-size:12px;color:var(--ppx-muted);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ppx-overlay .ppx-iconbtn{width:36px;height:36px;flex:none;display:grid;place-items:center;padding:0;background:transparent;border:1px solid transparent;border-radius:8px;color:var(--ppx-icon-text)}
.ppx-overlay .ppx-body{flex:1;min-height:0;display:flex}
.ppx-overlay .ppx-sidebar{width:344px;flex:none;min-height:0;display:flex;flex-direction:column;background:var(--ppx-sidebar);border-right:1px solid var(--ppx-divider-strong)}
.ppx-overlay .ppx-preset{display:flex;flex-direction:column;gap:10px;padding:16px 16px 14px;border-bottom:1px solid var(--ppx-divider)}
.ppx-overlay .ppx-preset-head{display:flex;align-items:center;justify-content:space-between}
.ppx-overlay .ppx-preset-title{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--ppx-title)}
.ppx-overlay .ppx-preset-state{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--ppx-range)}
.ppx-overlay .ppx-preset.dirty .ppx-preset-state{color:var(--ppx-modified);font-weight:500}
.ppx-overlay .ppx-preset.dirty .ppx-preset-state::before{content:"";width:6px;height:6px;border-radius:3px;background:var(--ppx-modified)}
.ppx-overlay .ppx-selectbox{position:relative;display:block;width:168px;flex:none}
.ppx-overlay .ppx-selectbox select{width:100%;height:32px;appearance:none;background:var(--ppx-field);color:var(--ppx-bright);border:1px solid var(--ppx-field-border);border-radius:7px;padding:0 30px 0 10px;font-size:13px}
.ppx-overlay .ppx-selectbox .ppx-icon{position:absolute;right:10px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--ppx-chip-text)}
.ppx-overlay .ppx-preset .ppx-selectbox{width:100%}
.ppx-overlay .ppx-preset select{height:36px;border-radius:8px;padding:0 36px 0 12px;font-weight:500}
.ppx-overlay .ppx-preset.dirty select{border-color:var(--ppx-modified-border)}
.ppx-overlay .ppx-manage{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.ppx-overlay .ppx-secondary{height:32px;display:flex;align-items:center;justify-content:center;gap:6px;background:var(--ppx-field);border:1px solid var(--ppx-button-border);border-radius:8px;color:var(--ppx-button-text);font-size:12px;font-weight:500}
.ppx-overlay .ppx-scrollarea{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.ppx-overlay .ppx-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:6px 0 28px}
.ppx-overlay .ppx-scrollarea::after{content:"";position:absolute;left:0;right:8px;bottom:0;height:28px;background:linear-gradient(transparent,var(--ppx-sidebar));pointer-events:none}
.ppx-overlay .ppx-section{border-bottom:1px solid var(--ppx-section-line);padding:0 16px 4px}
.ppx-overlay .ppx-section-head{width:100%;height:36px;display:flex;align-items:center;gap:8px;padding:0;background:transparent;border:0;color:var(--ppx-title)}
.ppx-overlay .ppx-section-head[aria-expanded="true"] .ppx-icon{transform:rotate(90deg)}
.ppx-overlay .ppx-section-head .ppx-icon{transition:transform .12s ease-out}
.ppx-overlay .ppx-section-title{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase}
.ppx-overlay .ppx-section-meta{font-size:11px;color:var(--ppx-range)}
.ppx-overlay .ppx-section-body{display:flex;flex-direction:column;gap:6px;padding:0 0 8px}
.ppx-overlay .ppx-row{display:flex;align-items:center;gap:10px;min-height:32px;margin:0}
.ppx-overlay .ppx-row-label{flex:1;min-width:0;font-size:13px;color:var(--ppx-label);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ppx-overlay .ppx-range{font-size:12px;color:var(--ppx-range);white-space:nowrap}
.ppx-overlay .ppx-num,.ppx-overlay .ppx-hex{height:32px;flex:none;background:var(--ppx-field);color:var(--ppx-bright);border:1px solid var(--ppx-field-border);border-radius:7px;padding:0 10px;font-size:13px;font-weight:500}
.ppx-overlay .ppx-num{width:84px;text-align:right;font-variant-numeric:tabular-nums}
.ppx-overlay .ppx-hex{width:126px;letter-spacing:.02em}
.ppx-overlay .ppx-num:focus,.ppx-overlay .ppx-hex:focus,.ppx-overlay .ppx-selectbox select:focus-visible{outline:2px solid transparent;border-color:var(--ppx-accent);box-shadow:0 0 0 3px var(--ppx-ring)}
.ppx-overlay .ppx-num[aria-invalid="true"]{border-color:var(--ppx-invalid);box-shadow:0 0 0 3px var(--ppx-invalid-ring)}
.ppx-overlay .ppx-swatch{width:32px;height:32px;flex:none;padding:0;background:transparent;border:1px solid rgba(255,255,255,.14);border-radius:7px;overflow:hidden;cursor:pointer}
.ppx-overlay .ppx-swatch::-webkit-color-swatch-wrapper{padding:0}
.ppx-overlay .ppx-swatch::-webkit-color-swatch{border:0}
.ppx-overlay .ppx-swatch::-moz-color-swatch{border:0}
.ppx-overlay .ppx-switch{width:168px;flex:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));padding:2px;background:var(--ppx-field);border:1px solid var(--ppx-button-border);border-radius:8px}
.ppx-overlay .ppx-switch-option{height:26px;padding:0;background:transparent;border:0;border-radius:6px;color:var(--ppx-soft);font-size:12px}
.ppx-overlay .ppx-switch-option[aria-pressed="true"]{background:var(--ppx-raised);color:var(--ppx-bright);font-weight:600}
.ppx-overlay .ppx-notice{font-size:12px;line-height:1.45;color:var(--ppx-info)}
.ppx-overlay .ppx-notice[data-tone="error"]{color:var(--ppx-invalid-text)}
.ppx-overlay .ppx-curves-block{display:flex;flex-direction:column;gap:6px}
.ppx-overlay .ppx-curves{display:flex;flex-direction:column;gap:8px}
.ppx-overlay .ppx-curves-head{display:flex;gap:6px}
.ppx-overlay .ppx-curves-head select{flex:1;min-width:0;height:30px;background:var(--ppx-field);color:var(--ppx-bright);border:1px solid var(--ppx-field-border);border-radius:7px;padding:0 8px;font-size:12px}
.ppx-overlay .ppx-curves-canvas{width:100%;height:auto;border:1px solid var(--ppx-field-border);border-radius:8px;cursor:crosshair}
.ppx-overlay .ppx-curves-hint{font-size:11px;color:var(--ppx-range)}
.ppx-overlay .ppx-footer{display:flex;flex-direction:column;gap:8px;padding:12px 16px 16px;border-top:1px solid var(--ppx-divider)}
.ppx-overlay .ppx-footer p{font-size:11px;color:var(--ppx-range);text-align:center}
.ppx-overlay .ppx-primary{height:40px;background:var(--ppx-primary);color:var(--ppx-primary-text);border:0;border-radius:9px;font-size:14px;font-weight:600}
.ppx-overlay .ppx-main{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--ppx-canvas)}
.ppx-overlay .ppx-toolbar{min-height:48px;flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:6px 12px;background:var(--ppx-bar);border-bottom:1px solid var(--ppx-divider)}
.ppx-overlay .ppx-segmented{display:flex;padding:2px;background:var(--ppx-field);border-radius:9px}
.ppx-overlay .ppx-segment{height:30px;display:flex;align-items:center;gap:6px;padding:0 10px;background:transparent;border:0;border-radius:7px;color:var(--ppx-soft);font-size:12px;font-weight:500}
.ppx-overlay .ppx-segment[aria-pressed="true"]{background:var(--ppx-raised);color:var(--ppx-bright)}
.ppx-overlay .ppx-view{padding:0 12px}
.ppx-overlay .ppx-view[aria-pressed="true"]{background:var(--ppx-accent);color:var(--ppx-accent-text);font-weight:600}
.ppx-overlay .ppx-zoombuttons{display:flex;gap:4px}
.ppx-overlay .ppx-ghost{height:30px;padding:0 10px;background:transparent;border:1px solid var(--ppx-button-border);border-radius:7px;color:var(--ppx-ghost-text);font-size:12px}
.ppx-overlay .ppx-zoom{font-size:12px;color:var(--ppx-muted)}
.ppx-overlay .ppx-stage{position:relative;flex:1;min-height:0;background-color:var(--ppx-canvas);background-image:radial-gradient(var(--ppx-dot) 1px,transparent 1px);background-size:16px 16px}
.ppx-overlay .ppx-stage canvas{position:absolute;inset:0;display:block;width:100%;height:100%;cursor:grab}
.ppx-overlay .ppx-stage canvas:active,.ppx-overlay .ppx-stage canvas.space-pan{cursor:grabbing}
.ppx-overlay .ppx-stage canvas.zoom-tool{cursor:zoom-in}
.ppx-overlay .ppx-stage canvas.zoom-out-tool{cursor:zoom-out}
.ppx-overlay .ppx-stage canvas.split-hover{cursor:ew-resize}
.ppx-overlay .ppx-empty{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(440px,calc(100% - 32px));display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center;padding:36px 32px;background:var(--ppx-bar);border:1px solid var(--ppx-divider-strong);border-radius:14px;pointer-events:none}
.ppx-overlay .ppx-empty-icon{width:48px;height:48px;border-radius:12px;background:#1b2333;align-items:center;justify-content:center;color:var(--ppx-accent)}
.ppx-overlay .ppx-empty h2{font-size:16px;font-weight:600;line-height:1.4;color:var(--ppx-bright)}
.ppx-overlay .ppx-empty-text{font-size:13px;line-height:1.55;color:var(--ppx-soft)}
.ppx-overlay .ppx-empty-text strong{color:var(--ppx-text);font-weight:600}
.ppx-overlay .ppx-empty-note{font-size:12px;color:var(--ppx-range)}
.ppx-overlay .ppx-status{min-height:36px;flex:none;display:flex;align-items:center;gap:12px;padding:0 12px;background:var(--ppx-bar);border-top:1px solid var(--ppx-divider);font-size:12px;white-space:nowrap}
.ppx-overlay .ppx-source{display:flex;align-items:center;gap:8px;min-width:0}
.ppx-overlay .ppx-source-dot{width:8px;height:8px;border-radius:4px;flex:none;background:var(--ppx-ok)}
.ppx-overlay .ppx-source-label{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--ppx-label)}
.ppx-overlay .ppx-source-badge,.ppx-overlay .ppx-parity{flex:none;font-size:11px;font-weight:600;border:1px solid;border-radius:6px;padding:2px 7px}
.ppx-overlay .ppx-source-badge:empty{display:none}
.ppx-overlay .ppx-source[data-tone="approximate"] .ppx-source-dot{background:var(--ppx-modified)}
.ppx-overlay .ppx-source[data-tone="approximate"] .ppx-source-badge{color:var(--ppx-modified);border-color:var(--ppx-approximate-border)}
.ppx-overlay .ppx-source[data-tone="cached"] .ppx-source-dot,.ppx-overlay .ppx-source[data-tone="fallback"] .ppx-source-dot{background:var(--ppx-accent)}
.ppx-overlay .ppx-source[data-tone="cached"] .ppx-source-badge,.ppx-overlay .ppx-source[data-tone="fallback"] .ppx-source-badge{color:var(--ppx-info);border-color:var(--ppx-info-border)}
.ppx-overlay .ppx-source[data-tone="none"] .ppx-source-dot{background:var(--ppx-range)}
.ppx-overlay .ppx-source[data-tone="none"] .ppx-source-badge{color:var(--ppx-soft);border-color:var(--ppx-button-border)}
.ppx-overlay .ppx-resolution{color:var(--ppx-range);overflow:hidden;text-overflow:ellipsis}
.ppx-overlay .ppx-message{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--ppx-muted)}
.ppx-overlay .ppx-parity{color:var(--ppx-modified);border-color:var(--ppx-approximate-border)}
@media (hover:hover){
.ppx-overlay .ppx-iconbtn:hover,.ppx-overlay .ppx-secondary:hover,.ppx-overlay .ppx-ghost:hover{background:var(--ppx-raised);color:var(--ppx-bright)}
.ppx-overlay .ppx-secondary:disabled,.ppx-overlay .ppx-secondary:disabled:hover{background:var(--ppx-field);color:var(--ppx-button-text);opacity:.45;cursor:not-allowed}
.ppx-overlay .ppx-segment:not([aria-pressed="true"]):hover,.ppx-overlay .ppx-switch-option:not([aria-pressed="true"]):hover,.ppx-overlay .ppx-section-head:hover{color:var(--ppx-bright)}
.ppx-overlay .ppx-num:hover,.ppx-overlay .ppx-hex:hover,.ppx-overlay .ppx-selectbox select:hover{border-color:var(--ppx-field-border-hover);background:var(--ppx-field-hover)}
.ppx-overlay .ppx-primary:hover{filter:brightness(1.08)}
}
@media (prefers-reduced-motion:reduce){
.ppx-overlay *{transition:none!important}
}
`;

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement("style");
  style.id = "ppx-app-styles";
  style.textContent = APP_STYLES;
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

    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      onExecuted?.apply(this, arguments);
      const token = previewToken(output);
      if (token) this.__o4dPreviewToken = token;
    };
  },
});
