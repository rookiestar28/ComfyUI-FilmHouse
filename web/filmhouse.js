import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
  APP_TOKENS, CURVE_CHANNELS, accessibleName, appLayout, clamp, clampNotice, createNoticeBoard, editedCurvesJson,
  editorCurves, emptyState, extractFirstVideoFrame, formatNumeric, loadPreviewFrame, maskFromPixels,
  normalizeCurvePoints, normalizeSettings, numericSpec, previewCacheRoot, previewScale, previewStatusUrl,
  previewToken, rangeLabel, rejectNotice, storedPreviewToken, typeSchema,
  createExactQueue, exactRefusal, previewRenderUrl, scaleLabel, sourceIdentity,
  detailView, pictureRect, tilePlacement, visibleRegion, actualZoom, zoomLimits, zoomPercent,
  resolutionLabel, resolveEdit, presetFallbackNotice, presetLabel, resolvePreviewSource, serverUrl, stepValue,
  changedKeys, chipTone, controlKind, presetOrigin, sectionMeta, sectionRuns,
} from "./filmhouse_ui_core.js";
import { applyPreviewEffect, halvePreview } from "./filmhouse_preview_core.js";

const EXTENSION_NAME = "FilmHouse";
const BACKEND_BASE = "/filmhouse";
const CURVE_LABELS = { rgb: "RGB", r: "Red", g: "Green", b: "Blue" };
const CURVE_COLORS = { rgb: "rgba(255,220,0,1)", r: "rgba(255,80,80,1)", g: "rgba(80,230,80,1)", b: "rgba(80,130,255,1)" };

// The sidebar, header name and icon of each node type come with the settings schema (filmhouse_schema.py).
const NODE_SPECS = {
  FilmHouse_Sharpness: { nodeType: "sharpness" },
  FilmHouse_Clarity: { nodeType: "clarity" },
  FilmHouse_Texture: { nodeType: "texture" },
  FilmHouse_SmartSharpen: { nodeType: "smart_sharpen" },
  FilmHouse_UnsharpMask: { nodeType: "unsharp_mask" },
  FilmHouse_HighPass: { nodeType: "high_pass" },
  FilmHouse_ChannelMixer: { nodeType: "color_fx_channel_mixer" },
  FilmHouse_ColorBalance: { nodeType: "color_fx_color_balance" },
  FilmHouse_CSSFilters: { nodeType: "color_fx_css_filters" },
  FilmHouse_DCTLToneMapper: { nodeType: "color_fx_dctl_tone_mapper" },
  FilmHouse_HSL: { nodeType: "color_fx_hsl" },
  FilmHouse_Matrix3x3: { nodeType: "color_fx_matrix_3x3" },
  FilmHouse_PhotoFilter: { nodeType: "color_fx_photo_filter" },
  FilmHouse_Vibrance: { nodeType: "color_fx_vibrance" },
  FilmHouse_Curves: { nodeType: "color_fx_curves" },
  FilmHouse_FilmGrain: { nodeType: "color_fx_film_grain" },
};

function getSpecForNode(node) {
  return NODE_SPECS[node?.comfyClass || node?.type] || NODE_SPECS.FilmHouse_Sharpness;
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
  node.__filmhouseSharpnessPresetDirty = modified;
  const w = widget(node, "preset");
  if (!w) return;
  if (w.__filmhouseLabel === undefined) w.__filmhouseLabel = w.label ?? null;
  w.label = modified ? `${w.__filmhouseLabel || w.name} • modified` : w.__filmhouseLabel ?? undefined;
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

// `settings` are normalized already: by the APP, or by the server for a preset it sent.
function makeEmbeddedSettingsPayload(nodeType, presetName, settings) {
  return {
    version: 6,
    node_type: nodeType,
    preset: presetName || "",
    settings: settings || {},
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
      settings,
    };
  } catch (err) {
    console.warn("[FilmHouse] Invalid raw_settings JSON ignored:", err);
    return null;
  }
}

function stableSettingsString(settings, nodeType, schema) {
  const normalized = normalizeSettings(settings, nodeType, schema);
  return JSON.stringify(normalized, Object.keys(normalized).sort());
}

function settingsAreEqual(a, b, nodeType, schema) {
  return stableSettingsString(a, nodeType, schema) === stableSettingsString(b, nodeType, schema);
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
  const nodeType = spec?.nodeType || "sharpness";
  const name = String(presetName || getWidgetValue(node, "preset", "") || "");
  if (!name || node.__filmhouseAppIsWritingPreset) return;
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
    console.warn(`[FilmHouse] Unable to sync raw_settings from preset ${name}:`, err);
  }
}

function bindPresetWidgetToEmbeddedSettings(node, spec) {
  const w = widget(node, "preset");
  if (!w || w.__filmhousePresetSyncBound) return;
  const oldCallback = w.callback;
  w.callback = function(value, ...args) {
    const result = oldCallback?.call(this, value, ...args);
    const selected = value ?? this.value;
    setTimeout(() => syncEmbeddedSettingsFromSelectedPreset(node, spec, selected), 0);
    return result;
  };
  w.__filmhousePresetSyncBound = true;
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
  pan: [1.8, '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'],
  zoom: [1.75, '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M11 8.5v5M8.5 11h5"/>'],
  video: [1.75, '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 9.5v5l4-2.5z"/>'],
  image: [1.75, '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-9 9"/>'],
  split: [2, '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'],
  spinner: [2.25, '<path d="M12 3a9 9 0 019 9"/>'],
};

function icon(name, size, strokeWidth) {
  const [stroke, shapes] = ICONS[name];
  const span = makeEl("span", "ppx-icon");
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth ?? stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
  return span;
}

function makeButton(className, text, iconName, size) {
  const b = makeEl("button", className);
  b.type = "button";
  if (iconName) b.appendChild(icon(iconName, size));
  if (text) b.appendChild(makeEl("span", null, text));
  return b;
}

function encodePresetName(name) {
  return encodeURIComponent(name || "");
}

// The one place a request is sent. `route` is a server route: the API client adds the path prefix.
async function fetchResponse(route, options = {}) {
  const res = await (typeof api?.fetchApi === "function" ? api.fetchApi(route, options) : fetch(route, options));
  if (!res.ok) {
    const text = await res.text();
    let reason = "";
    try { reason = JSON.parse(text).error; } catch (_) {}
    throw Object.assign(new Error(reason || text), { status: res.status });
  }
  return res;
}

async function fetchJSON(route, options) {
  return await (await fetchResponse(route, options)).json();
}

// The status-bar badge: what each preview is, and why an exact one is not shown.
const BADGE_TITLES = {
  Fast: "Computed in the browser",
  Approximate: "The browser preview approximates the render",
  Exact: "Rendered by the server at preview size",
  Full: "Rendered by the server at source resolution",
};
const FULL_BADGE = "Exact · full resolution";
const WAITING = ["Waiting for a run", "Waiting for an input"]; // the chip while there is no frame (R10)
// Guard: a queue that changes nothing is served from ComfyUI's cache and does not execute the node, so a frame
// the server released is not stored again by queueing. Do not word these as "Run again".
const FRAME_GONE = "No longer stored";
const FRAME_GONE_STATUS = "The server no longer holds this run's frame (released to save memory, or the server "
  + "restarted). It is stored again the next time this node executes. A queue that changes nothing reuses the "
  + "cache and does not execute it.";
// A 404 about the stored frame itself, not about the node type or a frame that was too large to keep.
const frameGone = (error) => error.status === 404 && !/^(Unknown node type|Too large)/.test(error.message);

// The settings schema, asked for once per page load. A failed request is not kept: the next open asks again.
let schemaRequest = null;
function loadSchema() {
  schemaRequest ??= fetchJSON(`${BACKEND_BASE}/schema?t=${Date.now()}`).then((schema) => {
    if (!schema?.types?.sharpness) throw new Error("the reply is not a settings schema");
    return schema;
  }).catch((error) => {
    schemaRequest = null;
    throw error;
  });
  return schemaRequest;
}

async function listPresets(nodeType = "sharpness") {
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
function linkInto(node, inputName) {
  const graph = node.graph ?? app.graph;
  const input = node.inputs?.find((i) => i.name === inputName) || (inputName === "image" ? node.inputs?.[0] : null);
  const linkId = input?.link;
  const link = linkId ? graph?.links?.[linkId] ?? graph?.links?.get?.(linkId) ?? null : null;
  // A link from the subgraph's own input boundary has no node as its origin (litegraph SUBGRAPH_INPUT_ID).
  return { graph, link, outside: String(link?.origin_id) === "-10" };
}

const previewGraph = {
  toUrl: (route) => serverUrl(route, api),
  originOf(node, inputName) {
    const { graph, link, outside } = linkInto(node, inputName);
    return link && !outside ? graph.getNodeById?.(link.origin_id) ?? null : null;
  },
  fromOutside: (node, inputName) => linkInto(node, inputName).outside,
};

const SIDE_GAP = 18; // canvas pixels between the panes of Side by side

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

function maskDataFromImage(img, w, h, rule) {
  if (!img) return null;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return maskFromPixels(ctx.getImageData(0, 0, w, h).data, rule);
}

function putImageDataOnCanvas(imageData) {
  const c = document.createElement("canvas");
  c.width = imageData.width;
  c.height = imageData.height;
  c.getContext("2d").putImageData(new ImageData(imageData.data, imageData.width, imageData.height), 0, 0);
  return c;
}

function createNumberField(label, key, spec, value, { onCommit, onNotice, onAdjust = () => {}, name = label, ariaLabel = name }) {
  const wrap = makeEl("label", "ppx-row ppx-numrow");
  const text = makeEl("span", "ppx-row-label", label);
  const cell = makeEl("span", "ppx-ctl");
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
  cell.append(hint, input);
  wrap.append(text, cell);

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
    // The amber line stays until the next edit; a preview refresh redraws the value but not the state.
    if (clamped) input.setAttribute("data-clamped", "true");
    else input.removeAttribute("data-clamped");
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

  input.addEventListener("input", () => { editing = true; input.removeAttribute("aria-invalid"); input.removeAttribute("data-clamped"); });
  input.addEventListener("blur", () => { onAdjust(false); if (editing) confirmEdit(true); });
  input.addEventListener("keyup", (e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") onAdjust(false); });
  input.addEventListener("keydown", (e) => {
    if (!["Enter", "Escape", "ArrowUp", "ArrowDown"].includes(e.key) || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Enter") confirmEdit(false);
    else if (e.key === "Escape") show(current);
    else {
      if (e.repeat) onAdjust(true);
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
  return { wrap, select, setValue: (next) => { select.value = next; } };
}

// R7: a choice of three or fewer options as a trough of keys. The value stays the option's own string.
function createSegmented(label, options, value, onChange, ariaLabel = label) {
  const wrap = makeEl("div", "ppx-row");
  const group = makeEl("div", "ppx-segmented");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", ariaLabel);
  const keys = options.map(([optionValue, text]) => {
    const b = makeButton("ppx-key", text);
    b.addEventListener("click", () => {
      setValue(optionValue);
      onChange(optionValue);
    });
    group.appendChild(b);
    return [String(optionValue), b];
  });
  function setValue(next) {
    for (const [optionValue, b] of keys) b.setAttribute("aria-pressed", String(optionValue === String(next)));
  }
  setValue(value);
  wrap.append(makeEl("span", "ppx-row-label", label), group);
  return { wrap, setValue };
}

// R7: an on/off setting as a toggle switch, with its state in words at the left. The value stays a boolean.
function createSwitch(label, value, onChange, ariaLabel = label) {
  const wrap = makeEl("div", "ppx-row");
  const cell = makeEl("span", "ppx-ctl");
  const meta = makeEl("span", "ppx-range");
  const toggle = makeButton("ppx-toggle");
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", ariaLabel);
  toggle.appendChild(makeEl("i"));
  let on = Boolean(value);
  function set(next) {
    on = Boolean(next);
    toggle.setAttribute("aria-checked", String(on));
    meta.textContent = on ? "On" : "Off";
  }
  toggle.addEventListener("click", () => {
    set(!on);
    onChange(on);
  });
  set(value);
  cell.append(meta, toggle);
  wrap.append(makeEl("span", "ppx-row-label", label), cell);
  return { wrap, set };
}

// A hex color as text, with the native color input as its swatch.
function createColorField(label, value, onInput, onAdjust, ariaLabel = label) {
  const wrap = makeEl("div", "ppx-row");
  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.className = "ppx-swatch";
  colorInput.setAttribute("aria-label", `${ariaLabel} picker`);
  colorInput.value = value; // normalized: always #RRGGBB
  const input = document.createElement("input");
  input.type = "text";
  input.className = "ppx-hex";
  input.value = value ?? "";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", ariaLabel);
  colorInput.addEventListener("input", () => {
    onAdjust(true);
    input.value = colorInput.value.toUpperCase();
    onInput(input.value);
  });
  colorInput.addEventListener("change", () => onAdjust(false));
  colorInput.addEventListener("blur", () => onAdjust(false));
  input.addEventListener("input", () => {
    let v = input.value.trim();
    if (v && !v.startsWith("#")) v = "#" + v;
    input.value = v.toUpperCase();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) colorInput.value = v;
    onInput(input.value);
  });
  const cell = makeEl("span", "ppx-ctl");
  cell.append(colorInput, input);
  wrap.append(makeEl("span", "ppx-row-label", label), cell);
  return { wrap, input, colorInput };
}


function createCurvesEditor(value, identity, getMode, onChange, onAdjust) {
  let active = "rgb";
  let stored = value;
  let curves = editorCurves(value);
  const edited = new Set(); // the channels the user changed
  let dragging = -1;
  const wrap = makeEl("div", "ppx-curves");
  // Board 05: a `Channel` row with the list, then the two resets in one row of equal widths, then the editor.
  const channelRow = makeEl("label", "ppx-row");
  const channelBox = makeEl("span", "ppx-selectbox");
  const channel = document.createElement("select");
  channel.setAttribute("aria-label", "Curve channel");
  for (const ch of CURVE_CHANNELS) {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = CURVE_LABELS[ch];
    channel.appendChild(opt);
  }
  channelBox.append(channel, icon("chevronDown", 14));
  channelRow.append(makeEl("span", "ppx-row-label", "Channel"), channelBox);
  const resetChannel = makeButton("ppx-secondary", "Reset channel");
  const resetAll = makeButton("ppx-secondary", "Reset all");
  const resetRow = makeEl("div", "ppx-curves-reset");
  resetRow.append(resetChannel, resetAll);

  const canvas = document.createElement("canvas");
  canvas.width = 296; // the board's editor is 296 x 296 px (the drawing scales with the canvas, none of it is fixed)
  canvas.height = 296;
  canvas.className = "ppx-curves-canvas";
  const hint = makeEl("div", "ppx-curves-hint", "Click to add • drag points • double-click a point to delete");
  wrap.append(channelRow, resetRow, canvas, hint);

  let commitTimer = null;
  function emit(immediate = false) {
    draw();
    const value = editedCurvesJson(stored, curves, edited);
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
    const pts = curves[active];
    for (let i = 0; i < pts.length; i++) {
      const p = pointToCanvas(pts[i]);
      if (Math.hypot(pos.x - p.x, pos.y - p.y) <= 12) return i;
    }
    return -1;
  }
  function drawGrid(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = APP_TOKENS.well;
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
    const mode = getMode();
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
    stored = value;
    curves = editorCurves(value);
    edited.clear();
    draw();
  }

  channel.addEventListener("change", () => { active = channel.value; dragging = -1; draw(); });
  resetChannel.addEventListener("click", (e) => {
    e.preventDefault();
    curves[active] = editorCurves(identity)[active];
    edited.add(active);
    emit(true);
  });
  resetAll.addEventListener("click", (e) => {
    e.preventDefault();
    curves = editorCurves(identity);
    for (const name of CURVE_CHANNELS) edited.add(name);
    emit(true);
  });
  canvas.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const pos = local(e);
    const hit = hitTest(pos);
    const pts = curves[active];
    onAdjust(true);
    if (hit >= 0) {
      dragging = hit;
      return;
    }
    const [x, y] = canvasToPoint(pos.x, pos.y);
    pts.push([x, y]);
    pts.sort((a, b) => a[0] - b[0]);
    dragging = pts.findIndex(p => p[0] === x && p[1] === y);
    edited.add(active);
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
    edited.add(active);
    emit(false);
  });
  window.addEventListener("mouseup", () => {
    onAdjust(false);
    if (dragging >= 0) emit(true);
    dragging = -1;
  });
  canvas.addEventListener("dblclick", (e) => {
    e.preventDefault();
    const hit = hitTest(local(e));
    const pts = curves[active];
    if (hit > 0 && hit < pts.length - 1) {
      pts.splice(hit, 1);
      edited.add(active);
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

function makeOverlay() {
  const overlay = makeEl("div", "ppx-overlay");
  // R11: a browser without backdrop blur gets the solid glass fill.
  if (!globalThis.CSS?.supports?.("backdrop-filter", "blur(1px)") && !globalThis.CSS?.supports?.("-webkit-backdrop-filter", "blur(1px)")) {
    overlay.classList.add("ppx-solid-glass");
  }
  for (const [name, value] of Object.entries(APP_TOKENS)) {
    overlay.style.setProperty(`--ppx-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value);
  }
  return overlay;
}

// Without the schema the APP knows no setting, range or default, so it says why and shows no controls.
function showSchemaError(error) {
  document.querySelector(".ppx-overlay")?.remove();
  injectStyles();
  const overlay = makeOverlay();
  const panel = makeEl("div", "ppx-panel");
  const stage = makeEl("div", "ppx-stage");
  const card = makeEl("div", "ppx-empty");
  card.setAttribute("role", "alert");
  const closeBtn = makeButton("ppx-secondary", "Close");
  closeBtn.addEventListener("click", () => overlay.remove());
  card.append(makeEl("h2", null, "Settings unavailable"),
    makeEl("p", "ppx-empty-text", `The server did not send the settings definitions: ${String(error?.message || error)}`),
    makeEl("p", "ppx-empty-note", "Check that ComfyUI is running, then open the APP again."), closeBtn);
  stage.append(card);
  panel.append(stage);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  closeBtn.focus?.();
}

async function openSharpnessApp(node, spec = getSpecForNode(node)) {
  let schema;
  try {
    schema = await loadSchema();
  } catch (error) {
    showSchemaError(error);
    return;
  }
  const existing = document.querySelector(".ppx-overlay");
  if (existing) existing.remove();

  injectStyles();

  const nodeType = spec.nodeType || "sharpness";
  const layout = appLayout(schema, nodeType);
  hideRawSettingsWidget(node);
  const overlay = makeOverlay();
  const panel = makeEl("div", "ppx-panel");
  const header = makeEl("header", "ppx-header ppx-glass");
  const tile = makeEl("span", "ppx-tile");
  tile.appendChild(icon(layout.icon, 18, 1.8));
  const fullBtn = makeButton("ppx-iconbtn", "", "fullscreen", 16);
  const closeBtn = makeButton("ppx-iconbtn", "", "close", 16);
  const nameButton = (b, name) => { b.title = name; b.setAttribute("aria-label", name); };
  nameButton(fullBtn, "Full screen");
  nameButton(closeBtn, "Close");
  const titles = makeEl("div", "ppx-titles");
  titles.append(makeEl("h1", "ppx-title", layout.appName), makeEl("span", "ppx-category", `Node #${node.id} · ${layout.category}`));
  header.append(tile, titles, makeEl("span", "ppx-spacer"), fullBtn, closeBtn);

  const sidebar = makeEl("aside", "ppx-sidebar");
  const main = makeEl("main", "ppx-main");

  const toolbar = makeEl("div", "ppx-toolbar ppx-glass");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Preview");
  const group = (name, className, buttons) => {
    const wrap = makeEl("div", className);
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", name);
    wrap.append(...buttons);
    return wrap;
  };
  // The tool keys are icons; their words stay in the page for screen readers and for the title.
  const toolButtons = { pan: makeButton("ppx-segment ppx-tool", "", "pan", 16), zoom: makeButton("ppx-segment ppx-tool", "", "zoom", 16) };
  toolButtons.pan.append(makeEl("span", "ppx-sr", "Pan"));
  toolButtons.zoom.append(makeEl("span", "ppx-sr", "Zoom"));
  toolButtons.pan.title = "Pan. Temporary shortcut: hold Space";
  toolButtons.zoom.title = "Zoom. Click = zoom in; hold Alt = zoom out";
  const fitBtn = makeButton("ppx-ghost", "Fit");
  const actualBtn = makeButton("ppx-ghost", "100%");
  const zoomReadout = makeEl("span", "ppx-zoom", "—");
  const setZoomText = (text) => {
    zoomReadout.textContent = text;
    zoomReadout.dataset.empty = String(text === "—");
  };
  setZoomText("—");
  const viewButtons = Object.fromEntries([["before", "Before"], ["after", "After"], ["split", "Split"], ["side", "Side by side"]]
    .map(([id, text]) => [id, makeButton("ppx-segment ppx-view", text)]));
  viewButtons.split.title = "Drag the vertical divider to move the comparison split";
  toolbar.append(group("Tool", "ppx-segmented", Object.values(toolButtons)), group("Zoom level", "ppx-zoombuttons", [fitBtn, actualBtn]),
    zoomReadout, makeEl("span", "ppx-divider"), group("View", "ppx-segmented", Object.values(viewButtons)));

  const stage = makeEl("div", "ppx-stage");
  const canvas = document.createElement("canvas");
  // The comparison marks are page elements over the canvas, so they can be glass; the canvas still takes every
  // pointer event and finds the split by position.
  const labelBefore = makeEl("span", "ppx-compare ppx-glass", "Before");
  const labelAfter = makeEl("span", "ppx-compare ppx-glass", "After");
  const splitLine = makeEl("span", "ppx-split-line");
  const splitHandle = makeEl("span", "ppx-split-handle ppx-glass");
  splitHandle.appendChild(icon("split", 14));
  const marks = [labelBefore, labelAfter, splitLine, splitHandle];
  for (const mark of marks) {
    mark.hidden = true;
    mark.setAttribute("aria-hidden", "true");
  }
  const card = makeEl("div", "ppx-empty");
  const cardIcon = makeEl("span", "ppx-empty-icon");
  cardIcon.appendChild(icon("video", 22));
  const cardTitle = makeEl("h2");
  const cardText = makeEl("p", "ppx-empty-text");
  const cardNote = makeEl("p", "ppx-empty-note");
  card.append(cardIcon, cardTitle, cardText, cardNote);
  card.hidden = true;
  stage.append(canvas, ...marks, card, toolbar);

  const status = makeEl("div", "ppx-status");
  const sourceRow = makeEl("div", "ppx-source");
  const sourceIcon = makeEl("span", "ppx-source-icon");
  const sourceLabel = makeEl("span", "ppx-source-label");
  const sourceBadge = makeEl("span", "ppx-source-badge ppx-chip");
  sourceRow.append(sourceIcon, sourceLabel, sourceBadge);
  sourceRow.hidden = true;
  const resolution = makeEl("span", "ppx-resolution");
  const spinner = makeEl("span", "ppx-spinner");
  const spinnerIcon = icon("spinner", 14);
  spinner.appendChild(spinnerIcon);
  spinner.hidden = true;
  const message = makeEl("span", "ppx-message", "Loading…");
  const parity = makeEl("span", "ppx-parity ppx-chip");
  parity.setAttribute("role", "note");
  parity.hidden = true;
  status.append(sourceRow, resolution, makeEl("span", "ppx-spacer"), spinner, message, parity);
  main.append(stage, status);

  panel.append(header, sidebar, main);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  let state = normalizeSettings({}, nodeType, schema);
  let presetName = getWidgetValue(node, "preset", "Soft Portrait");
  let presets = [];
  let sources = null;
  let sourceData = null;
  let maskData = null;
  let sourceScale = 1; // preview pixels per render pixel
  let halfSize = null; // the source and mask at half size, made at the first drag
  let adjusting = false; // a control is being dragged
  // The exact preview: the route that renders the stored frame, or why there is none.
  let exactUrl = null;
  let refusal = "";
  let sourceSize = null; // of the stored frame, before the server downscaled it
  let exactTimer = null;
  let previewBadge = null; // {label, reason} of the picture under the tiles
  // The full-resolution view: tiles of the stored frame at source size, drawn over the enlarged preview.
  let storedUrl = null; // the token's preview route
  let tiles = {}; // original and processed: {at, region, picture}; processed also {key, settings}
  let detail = null; // {at, region, key} of the view on screen, when it takes tiles
  let detailWanted = ""; // the key the last request was made or scheduled for
  let detailTimer = null;
  let detailBusy = false;
  let detailFailure = "";
  // Film Grain's browser preview draws other noise, so it says so and asks sooner.
  const grain = nodeType === "color_fx_film_grain";
  const fastLabel = grain ? "Approximate" : "Fast";
  const exactWait = grain ? 200 : 400;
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
  let spinning = null; // the spinner's animation while a full-resolution view renders
  let stored = null; // the selected preset's saved settings, normalized: what a closed section's Changed chip compares to
  const sectionViews = []; // {section, head, changed, items, setOpen} of each section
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
    if (presetWidget) presetWidget.__filmhouseSharpnessDirty = isDirty;
    setPresetModified(node, isDirty);
    presetBlock.classList.toggle("dirty", isDirty);
    presetState.textContent = isDirty ? "Modified" : "Saved";
    presetState.dataset.tone = isDirty ? "warn" : "ok";
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
  }

  const embedState = (name) => writeEmbeddedSettings(node, nodeType, name, normalizeSettings(state, nodeType, schema));

  function markSettingsChanged() {
    notices.clear();
    embedState(presetName);
    setPresetDirty(true);
    refreshChanged();
    schedulePreview();
  }

  function setStatus(text) {
    message.textContent = text;
    message.title = text;
    const busy = text === "Rendering full resolution…";
    spinner.hidden = !busy;
    if (busy && !spinning && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      spinning = spinnerIcon.animate?.([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
        { duration: 900, iterations: Infinity }) ?? null;
    } else if (!busy && spinning) {
      spinning.cancel();
      spinning = null;
    }
  }

  // Where the previewed frame comes from. It stays while the message beside it changes.
  function setSource({ tone, label, badge, video = false }) {
    sourceRow.hidden = false;
    sourceRow.dataset.tone = tone;
    sourceIcon.replaceChildren(icon(video ? "video" : "image", 16));
    sourceLabel.textContent = label;
    sourceLabel.title = label;
    sourceBadge.textContent = badge;
    sourceBadge.dataset.tone = { approximate: "warn", cached: "info", fallback: "warn", none: "none" }[tone] || "ok";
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
  // The canvas scale of the preview at fit: Side by side fits each picture in its pane.
  function fitScale() {
    const width = mode === "side" ? (canvas.width - SIDE_GAP) / 2 : canvas.width;
    return pictureRect(sourceData.width, sourceData.height, width, canvas.height).scale;
  }

  function zoomedBy(factor) {
    const { min, max } = sourceData ? zoomLimits(fitScale(), sourceScale) : { min: 0.25, max: 16 };
    return clamp(zoom * factor, min, max);
  }

  actualBtn.addEventListener("click", () => {
    if (!sourceData) return;
    zoom = actualZoom(fitScale(), sourceScale);
    panX = 0;
    panY = 0;
    draw();
  });

  // An image on the dotted ground, with rounded corners and a faint outline.
  // Guard: `rect` is the picture's one snapped rectangle (pictureRect), and the picture, the tile, the clip, the ring, the
  // labels and the split line all use it, as the board's CSS outline sits on whole pixels. A fractional rectangle makes
  // a 1 px ring spread over two rows (blurred, brighter on one side), and an image painted into it under a snapped clip
  // leaves its outermost row partly covered, so the outline reads dark on bright pictures.
  // Drawing at `rect.x + dpr / 2` unsnapped looks the same on screen but fails the pixel check of the frame.
  function drawFramed(ctx, rect, dpr, paint) {
    const { x: x0, y: y0, w, h } = rect;
    ctx.save();
    roundedRectPath(ctx, x0, y0, w, h, 4 * dpr);
    ctx.clip();
    paint();
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = APP_TOKENS.ringWell;
    ctx.lineWidth = dpr;
    roundedRectPath(ctx, x0 + dpr / 2, y0 + dpr / 2, w - dpr, h - dpr, 4 * dpr);
    ctx.stroke();
    ctx.restore();
  }

  // The comparison marks sit over the picture as page elements; `rect` is the picture's rectangle in canvas pixels.
  function putLabel(element, rect, side) {
    const dpr = window.devicePixelRatio || 1;
    element.hidden = false;
    element.style.top = `${rect.y / dpr + 12}px`;
    if (side === "right") {
      element.style.left = "auto";
      element.style.right = `${(canvas.width - rect.x - rect.w) / dpr + 12}px`;
    } else {
      element.style.right = "auto";
      element.style.left = `${rect.x / dpr + 12}px`;
    }
  }

  function putSplit(rect) {
    const dpr = window.devicePixelRatio || 1;
    const x = (rect.x + rect.w * split) / dpr;
    const y = clamp(rect.y + rect.h / 2, 16 * dpr, Math.max(16 * dpr, canvas.height - 16 * dpr)) / dpr;
    splitLine.hidden = false;
    splitLine.style.left = `${x - 1}px`;
    splitLine.style.top = `${rect.y / dpr}px`;
    splitLine.style.height = `${rect.h / dpr}px`;
    splitHandle.hidden = false;
    splitHandle.style.left = `${x - 16}px`;
    splitHandle.style.top = `${y - 16}px`;
  }

  function hideMarks() {
    for (const mark of marks) mark.hidden = true;
  }

  function drawSideBySide(ctx, dpr) {
    const half = (canvas.width - SIDE_GAP) / 2;
    const r1 = pictureRect(originalCanvas.width, originalCanvas.height, half, canvas.height, zoom, panX, panY);
    const r2 = pictureRect(processedCanvas.width, processedCanvas.height, half, canvas.height, zoom, panX, panY);
    const right = { ...r2, x: Math.round(half + SIDE_GAP + r2.x) }; // the pane's offset can be half a pixel: keep the one-snapped-rectangle rule
    detail = detailOf(r1, { width: half, height: canvas.height }); // both panes show the same part
    // Each side keeps to its pane: enlarged, one picture would cover the other.
    for (const [side, rect, left] of [["original", r1, 0], ["processed", right, half + SIDE_GAP]]) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, 0, half, canvas.height);
      ctx.clip();
      drawFramed(ctx, rect, dpr, () => paintSide(ctx, side, rect));
      putLabel(side === "original" ? labelBefore : labelAfter, rect, "left");
      ctx.restore();
    }
    return r1.scale;
  }

  // ---- full-resolution view

  function detailOf(rect, size) {
    if (!exactUrl || !sourceSize?.width) return null;
    const region = visibleRegion(rect, size, sourceSize);
    if (!detailView(rect, originalCanvas.width, sourceSize, region, zoom)) return null;
    const at = [region.x, region.y, region.w, region.h].join(",");
    return { at, region, key: `${at} ${JSON.stringify(state)}` };
  }

  // The picture of one side, with its full-resolution tile over it. A tile rendered with other settings
  // is not drawn.
  function paintSide(ctx, side, rect) {
    ctx.drawImage(side === "original" ? originalCanvas : processedCanvas, rect.x, rect.y, rect.w, rect.h);
    const tile = detail && tiles[side];
    if (!tile || (side === "processed" && tile.settings !== JSON.stringify(state))) return;
    const at = tilePlacement(tile.region, rect, sourceSize);
    ctx.drawImage(tile.picture, at.x, at.y, at.w, at.h);
  }

  function setPreviewBadge(label, reason = "") {
    previewBadge = { label, reason };
    paintBadge();
  }

  function paintBadge() {
    if (!previewBadge) return;
    if (detail && tiles.processed?.key === detail.key) showBadge(FULL_BADGE);
    else showBadge(previewBadge.label, (detail && detailFailure) || previewBadge.reason);
  }

  function dropDetailRequest() {
    clearTimeout(detailTimer);
    detailQueue.cancel();
    detailWanted = "";
    detailFailure = "";
  }

  // Asks for the tiles of the view on screen once it has stayed for a quarter of a second.
  function syncDetail() {
    const wanted = detail && !adjusting ? detail.key : "";
    if (wanted === detailWanted) return;
    dropDetailRequest();
    detailWanted = wanted;
    if (!wanted || tiles.processed?.key === wanted) {
      if (detailBusy) setStatus("Preview updated");
      detailBusy = false;
      return;
    }
    const { at, region, key } = detail;
    const settings = JSON.stringify(state);
    const body = JSON.stringify({ node_type: nodeType, settings: state, region });
    detailTimer = setTimeout(() => {
      detailBusy = true;
      setStatus("Rendering full resolution…");
      detailQueue.request({ at, region, key, settings, body });
    }, 250);
  }

  function draw() {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height); // the dotted ground is the stage behind
    displayRect = null;
    detail = null;
    hideMarks();

    if (!originalCanvas || !processedCanvas) {
      setZoomText("—");
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    let scale;
    if (mode === "side") {
      scale = drawSideBySide(ctx, dpr);
    } else {
      const rect = pictureRect(originalCanvas.width, originalCanvas.height, canvas.width, canvas.height, zoom, panX, panY);
      displayRect = rect;
      scale = rect.scale;
      detail = detailOf(rect, canvas);
      drawFramed(ctx, rect, dpr, () => {
        paintSide(ctx, mode === "before" ? "original" : "processed", rect);
        if (mode !== "split") return;
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, rect.w * split, rect.h);
        ctx.clip();
        paintSide(ctx, "original", rect);
      });
      if (mode !== "after") putLabel(labelBefore, rect, "left");
      if (mode !== "before") putLabel(labelAfter, rect, "right");
      if (mode === "split") putSplit(rect);
    }
    setZoomText(`${zoomPercent(scale, sourceScale)}%`); // of render pixels
    syncDetail();
    paintBadge();
  }

  // While a control is dragged the preview is computed at half size; letting go computes it in full.
  function setAdjusting(next) {
    if (adjusting === next) return;
    adjusting = next;
    if (!next) schedulePreview();
  }

  function renderPreview() {
    if (adjusting) halfSize ??= halvePreview(sourceData, maskData);
    const input = adjusting ? halfSize : { image: sourceData, mask: maskData };
    const scale = sourceScale * (input.image.width / sourceData.width);
    const canvasOf = putImageDataOnCanvas(applyPreviewEffect(input.image, input.mask, state, nodeType, { schema, scale }));
    if (input.image === sourceData) return canvasOf;
    return stretched(canvasOf);
  }

  // Every view draws the two canvases alike, so a picture of another size is drawn at the source's.
  function stretched(picture) {
    const full = document.createElement("canvas");
    full.width = sourceData.width;
    full.height = sourceData.height;
    full.getContext("2d").drawImage(picture, 0, 0, full.width, full.height);
    return full;
  }

  function showBadge(label, reason = "") {
    const kind = label === FULL_BADGE ? "Full" : label.split(" ")[0];
    parity.textContent = reason ? `${label} · ${reason}` : label;
    parity.dataset.tone = WAITING.includes(label) ? "info" : chipTone(label, reason);
    parity.hidden = false;
    if (!BADGE_TITLES[kind]) {
      parity.removeAttribute("title");
      parity.removeAttribute("aria-label");
      return;
    }
    parity.title = BADGE_TITLES[kind];
    parity.setAttribute("aria-label", `${parity.textContent}: ${BADGE_TITLES[kind]}`);
  }

  async function pictureOf(response) {
    const url = URL.createObjectURL(await response.blob());
    try { return await loadImage(url); } finally { URL.revokeObjectURL(url); }
  }

  const postJson = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body });

  const exact = createExactQueue({
    render: async (body) => pictureOf(await fetchResponse(exactUrl, postJson(body))),
    apply: (picture) => {
      processedCanvas = stretched(picture);
      setPreviewBadge(sourceSize?.width ? `Exact ${scaleLabel(picture.naturalWidth, sourceSize.width)}` : "Exact");
      setStatus("Exact preview updated");
      draw();
    },
    fail: (error) => {
      const gone = frameGone(error);
      const other = error.status === 429 ? "Server busy" : "Exact preview failed";
      setPreviewBadge(fastLabel, gone ? FRAME_GONE : other);
      if (gone) setStatus(FRAME_GONE_STATUS);
    },
  });

  // The two tiles of a view. The original's does not depend on the settings, so it is asked for once.
  const detailQueue = createExactQueue({
    render: async ({ at, region, key, settings, body }) => {
      const kept = tiles.original?.at === at ? tiles.original : null;
      const [original, processed] = await Promise.all([
        kept ? kept.picture : fetchResponse(`${storedUrl}?kind=original&region=${at}`).then(pictureOf),
        fetchResponse(exactUrl, postJson(body)).then(pictureOf),
      ]);
      return { original: { at, region, picture: original }, processed: { at, region, key, settings, picture: processed } };
    },
    apply: (answer) => {
      tiles = answer;
      detailBusy = false;
      detailFailure = "";
      setStatus("Full-resolution view updated");
      draw();
    },
    fail: (error) => {
      // A 404 says why: the frame was dropped, or was too large to keep.
      if (error.status === 404) detailFailure = error.message;
      else detailFailure = error.status === 429 ? "Server busy" : "Full-resolution view failed";
      detailBusy = false;
      setStatus(frameGone(error) ? FRAME_GONE_STATUS : detailFailure);
      paintBadge();
    },
  });

  function schedulePreview() {
    clearTimeout(recomputeTimer);
    clearTimeout(exactTimer);
    exact.cancel(); // an answer for older settings must not replace the preview of these
    dropDetailRequest();
    const wait = nodeType === "color_fx_curves" ? 260 : 70;
    recomputeTimer = setTimeout(() => {
      if (!sourceData) return;
      setStatus("Computing canvas preview…");
      setTimeout(() => {
        try {
          processedCanvas = renderPreview();
          originalCanvas = putImageDataOnCanvas(sourceData);
          setStatus(refusal === FRAME_GONE ? FRAME_GONE_STATUS : "Local preview updated");
          setPreviewBadge(fastLabel, refusal);
          refreshControlsValues({ keepEdits: true });
          draw();
          clearTimeout(exactTimer);
          // Not while a control is dragged: letting it go schedules the preview again.
          if (exactUrl && !adjusting) {
            const request = () => exact.request(JSON.stringify({ node_type: nodeType, settings: state }));
            exactTimer = setTimeout(request, exactWait - wait);
          }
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
        c.setValue(String(state[c.key]));
      } else if (c.kind === "switch") {
        c.set(state[c.key]);
      } else if (c.kind === "color") {
        c.input.value = state[c.key] ?? "";
        if (/^#?[0-9a-fA-F]{6}$/.test(String(state[c.key] ?? ""))) {
          c.colorInput.value = ("#" + String(state[c.key]).replace("#", "")).toUpperCase();
        }
      } else if (c.kind === "curves") {
        c.editor?.setFromJson?.(state[c.key]);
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
      built = createNumberField(label, key, numericSpec(schema, nodeType, key), state[key], {
        name,
        ariaLabel,
        onCommit: (value, note) => {
          set(value);
          if (note) notices.show(sectionId, note, "info");
        },
        onNotice: (note, tone) => notices.show(sectionId, note, tone),
        onAdjust: setAdjusting,
      });
    } else if (kind === "select") {
      const create = controlKind(item) === "segmented" ? createSegmented : createSelect;
      built = create(label, item.options, state[key], set, ariaLabel);
    } else if (kind === "switch") {
      built = createSwitch(label, state[key], set, ariaLabel);
    } else if (kind === "color") {
      built = createColorField(label, state[key], set, setAdjusting, ariaLabel);
    } else {
      const mode = () => state.curve_mode;
      const identity = typeSchema(schema, nodeType).fields.find((f) => f.key === key).default;
      const editor = createCurvesEditor(state[key], identity, mode, set, setAdjusting);
      const wrap = makeEl("div", "ppx-curves-block");
      // Board 05 draws no label above the editor: the group is named for assistive technology only.
      wrap.setAttribute("role", "group");
      wrap.setAttribute("aria-label", ariaLabel);
      wrap.append(editor.wrap);
      built = { wrap, editor };
    }
    controls.push({ kind, key, ...built });
    return built.wrap;
  }

  // R5: a closed section says when one of its settings differs from the selected preset's saved value.
  function refreshChanged() {
    for (const view of sectionViews) {
      const differs = changedKeys(state, stored, view.items.map(({ key }) => key)).length > 0;
      view.changed.hidden = view.isOpen() || !differs;
    }
  }

  // R6: an open section is a card; consecutive closed sections share one. Moving the nodes keeps their listeners; a
  // header that had the keyboard focus gets it back.
  function regroup(focus = null) {
    const runs = sectionRuns(sectionViews.map((view) => view.isOpen()));
    const nodes = [presetBlock];
    let run = null;
    sectionViews.forEach((view, i) => {
      view.box.dataset.run = runs[i];
      if (runs[i] === "open") {
        nodes.push(view.box);
        return;
      }
      if (runs[i] === "first" || runs[i] === "only") {
        run = makeEl("div", "ppx-card ppx-run");
        nodes.push(run);
      }
      run.appendChild(view.box);
    });
    scroll.replaceChildren(...nodes);
    focus?.focus?.();
  }

  // Sections open or closed as the user leaves them, while the APP is open.
  function buildSection(section) {
    const { id, title, open, controls: items } = section;
    const box = makeEl("section", "ppx-section");
    // R28: board 01 draws `general` as a group card with its title only. It never collapses: no chevron, no meta, no
    // disclosure button, and no stored open or closed state applies to it. Every other section is a disclosure (R6).
    if (id === "general") {
      const heading = makeEl("h2", "ppx-section-title ppx-group-title", title);
      const body = makeEl("div", "ppx-section-body");
      body.id = `ppx-section-${id}`;
      const note = makeEl("p", "ppx-notice");
      notices.add(id, note);
      body.append(...items.map((item) => buildControl(id, item)), note);
      box.append(heading, body);
      sectionViews.push({ box, items, changed: makeEl("span", "ppx-chip ppx-changed"), isOpen: () => true });
      return box;
    }
    const head = makeButton("ppx-section-head", "", "chevronRight", 14);
    const meta = makeEl("span", "ppx-section-meta");
    const changed = makeEl("span", "ppx-chip ppx-changed", "Changed");
    changed.dataset.tone = "warn";
    changed.hidden = true;
    head.append(makeEl("span", "ppx-section-title", title), changed, makeEl("span", "ppx-spacer"), meta);
    const content = makeEl("div", "ppx-section-body");
    content.id = `ppx-section-${id}`;
    head.setAttribute("aria-controls", content.id);
    const notice = makeEl("p", "ppx-notice");
    notices.add(id, notice);
    content.append(...items.map((item) => buildControl(id, item)), notice);
    const setOpen = (next) => {
      head.setAttribute("aria-expanded", String(next));
      content.hidden = !next;
      meta.textContent = sectionMeta(section, next);
    };
    head.addEventListener("click", () => {
      setOpen(content.hidden);
      refreshChanged();
      regroup(head);
    });
    setOpen(open);
    box.append(head, content);
    sectionViews.push({ box, items, changed, isOpen: () => !content.hidden });
    return box;
  }

  async function loadPresetIntoUI(name) {
    try {
      const payload = await getPreset(nodeType, name);
      // A substitute goes under its own name, and the APP says which preset was missing.
      presetName = payload.fallback ? payload.substituted : payload.name || name;
      state = normalizeSettings(payload.settings, nodeType, schema);
      stored = { ...state };
      presetSelect.value = presetName;
      syncDeleteButton();
      node.__filmhouseAppIsWritingPreset = true;
      setWidgetValue(node, "preset", presetName);
      node.__filmhouseAppIsWritingPreset = false;
      embedState(presetName);
      notices.clear();
      refreshControlsValues();
      setPresetDirty(false);
      refreshChanged();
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
    presetMeta.textContent = presetOrigin(sources, presets, presetName);
  }

  // Only a preset of the user's can be deleted. A server that reports no sources decides by itself.
  function syncDeleteButton() {
    deleteBtn.disabled = Boolean(sources) && sources[presetName]?.source !== "user";
    deleteBtn.title = deleteBtn.disabled ? "Built-in presets cannot be deleted" : "";
  }

  const presetBlock = makeEl("div", "ppx-preset ppx-card");
  const presetHead = makeEl("div", "ppx-preset-head");
  const presetTitle = makeEl("label", "ppx-preset-title", "Preset");
  presetTitle.htmlFor = "ppx-preset-select";
  const presetState = makeEl("span", "ppx-preset-state ppx-chip", "Saved");
  presetState.dataset.tone = "ok";
  const presetMeta = makeEl("span", "ppx-preset-meta");
  presetHead.append(presetTitle, presetState, makeEl("span", "ppx-spacer"), presetMeta);
  const presetBox = makeEl("span", "ppx-selectbox");
  const presetSelect = document.createElement("select");
  presetSelect.id = "ppx-preset-select";
  presetSelect.addEventListener("change", () => loadPresetIntoUI(presetSelect.value));
  presetBox.append(presetSelect, icon("chevronDown", 14));

  const manage = makeEl("div", "ppx-manage");
  const newBtn = makeButton("ppx-secondary", "New");
  const saveBtn = makeButton("ppx-secondary", "Save");
  const deleteBtn = makeButton("ppx-secondary ppx-destructive", "Delete");
  manage.append(newBtn, saveBtn, deleteBtn);
  presetBlock.append(presetHead, presetBox, manage);

  const scrollArea = makeEl("div", "ppx-scrollarea");
  const scroll = makeEl("div", "ppx-scroll");
  layout.sections.forEach(buildSection);
  regroup();
  scrollArea.appendChild(scroll);

  const footer = makeEl("div", "ppx-footer");
  const saveClose = makeButton("ppx-primary", "Save & close");
  footer.append(makeEl("p", null, "Saves the JSON preset and syncs the node"), saveClose);
  sidebar.append(scrollArea, footer);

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
    stored = normalizeSettings(state, nodeType, schema);
    await refreshPresetList(payload.name);
    setWidgetValue(node, "preset", payload.name);
    embedState(payload.name);
    forceComfyRefreshAfterPresetSave(node);
    setPresetDirty(false);
    refreshChanged();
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
      zoom = zoomedBy(t === "zoom_out" || e.shiftKey || e.button === 2 ? 0.67 : 1.5);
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
    zoom = zoomedBy(e.deltaY < 0 ? 1.1 : 0.9);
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
    clearTimeout(exactTimer);
    exact.cancel();
    dropDetailRequest();
    resizeObs.disconnect();
  };
  const oldRemove = overlay.remove.bind(overlay);
  overlay.remove = () => { cleanup(); oldRemove(); };

  async function loadPreview() {
    const stamp = Date.now();
    const source = resolvePreviewSource(node, previewGraph, "image");
    const maskSource = resolvePreviewSource(node, previewGraph, "mask");
    const inRootGraph = !node.graph || node.graph === app.graph;
    // Guard (M2-08): the APP reads a node's cache only by a token it got from a run (its own onExecuted, or the
    // frontend's output store, which is per workflow). The frontend rebuilds a workflow's nodes when its tab is opened
    // again, so a token kept only on the node is lost, and this read gets it back. A missing token means "not run yet"
    // and never a reason to look the node id up: the server's node-id routes answer with the latest run of that id,
    // which can be another workflow's frame under this node's label. Do not add a fallback to them here.
    if (!node.__filmhousePreviewToken) {
      const stored = storedPreviewToken(app.nodeOutputs, node.id, inRootGraph ? null : node.graph.id);
      if (stored) node.__filmhousePreviewToken = stored;
    }
    // One root for the frame and its mask, so the two never come from different runs.
    const isStored = (url) => fetchJSON(`${url}?t=${stamp}`).then(() => true, () => false);
    let root = null;
    const cacheRoot = () => {
      return (root ??= previewCacheRoot(BACKEND_BASE, node.__filmhousePreviewToken, isStored));
    };
    const cacheUrl = async (kind) => {
      const base = await cacheRoot();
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
      loadCache: async () => {
        const cached = await still(await cacheUrl("original"));
        // The stored frame is downscaled already: the server says what size it was.
        const size = await fetchJSON(`${previewStatusUrl(await root)}?t=${stamp}`).catch(() => null);
        return size?.width > 0 ? { ...cached, width: size.width, height: size.height } : cached;
      },
    });
    setSource({ ...row, video: source?.kind === "video" || source?.kind === "cache" });
    resolution.textContent = resolutionLabel(row.tone, frame, frame?.data);
    showEmpty(frame ? null : emptyState(source));

    if (!frame) {
      setStatus("");
      showBadge(source ? "Waiting for a run" : "Waiting for an input");
      draw();
      return;
    }

    let mask = null;
    let rule; // of a loader's file; the cached mask has none
    if (maskSource?.kind === "image") {
      try { mask = await loadImage(fresh(maskSource.url)); rule = maskSource.maskRule; } catch (_) { mask = null; }
    }
    const maskFromFile = Boolean(mask);
    if (!mask) {
      try { mask = await loadImage(await cacheUrl("mask")); } catch (_) { mask = null; }
    }

    sourceData = frame.data;
    maskData = maskDataFromImage(mask, sourceData.width, sourceData.height, rule);
    sourceScale = previewScale(sourceData.width, frame);
    halfSize = null;

    const token = node.__filmhousePreviewToken;
    const recorded = node.__filmhousePreviewSources;
    refusal = exactRefusal({ token, recorded, tone: row.tone, image: source, mask: maskSource, maskFromFile });
    const storedRoot = refusal ? null : await cacheRoot();
    exactUrl = previewRenderUrl(storedRoot);
    storedUrl = exactUrl ? storedRoot : null;
    tiles = {};
    dropDetailRequest();
    if (!refusal && !exactUrl) refusal = FRAME_GONE;
    sourceSize = exactUrl ? await fetchJSON(`${previewStatusUrl(storedRoot)}?t=${stamp}`).catch(() => null) : null;
    schedulePreview();
  }

  try {
    const requested = presetName;
    await refreshPresetList(presetName);
    const missing = presets.includes(requested) ? "" : requested;
    const embedded = readEmbeddedSettings(node, nodeType);
    if (embedded) {
      presetName = embedded.preset || presetName;
      state = normalizeSettings(embedded.settings, nodeType, schema);

      if (presetName && !presets.includes(presetName)) presets.push(presetName);
      ensureSelectOption(presetSelect, presetName);
      presetSelect.value = presetName;
      syncDeleteButton();
      ensurePresetOption(node, presetName);

      node.__filmhouseAppIsWritingPreset = true;
      setWidgetValue(node, "preset", presetName);
      node.__filmhouseAppIsWritingPreset = false;

      refreshControlsValues();

      let localMatchesEmbedded = false;
      let localMissing = false;
      try {
        const localPayload = await getPreset(nodeType, presetName);
        localMissing = Boolean(localPayload.fallback);
        stored = localMissing ? null : normalizeSettings(localPayload.settings, nodeType, schema);
        localMatchesEmbedded = !localMissing && settingsAreEqual(localPayload.settings, state, nodeType, schema);
      } catch (_) {
        localMatchesEmbedded = false;
      }

      setPresetDirty(!localMatchesEmbedded);
      refreshChanged();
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
.ppx-overlay{position:fixed;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.62);font-family:-apple-system,'SF Pro Text','Segoe UI Variable Text','Segoe UI','PingFang TC','Microsoft JhengHei UI',system-ui,sans-serif;font-variant-numeric:tabular-nums;color:var(--ppx-text)}
.ppx-overlay *{box-sizing:border-box}
.ppx-overlay [hidden]{display:none!important}
.ppx-overlay :where(button,input,select){font-family:inherit;margin:0}
.ppx-overlay :where(button){cursor:pointer}
.ppx-overlay :where(h1,h2,p){margin:0}
.ppx-overlay :focus-visible{outline:2px solid var(--ppx-accent-text);outline-offset:2px}
.ppx-overlay .ppx-icon{display:inline-flex;flex:none}
.ppx-overlay .ppx-spacer{flex:1}
.ppx-overlay .ppx-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ppx-overlay .ppx-panel{position:relative;width:min(1480px,96vw);height:min(900px,92vh);overflow:hidden;background:var(--ppx-base);border-radius:16px;box-shadow:0 22px 80px rgba(0,0,0,.55);font-size:13px;line-height:18px;color:var(--ppx-text)}
.ppx-overlay .ppx-panel.fullscreen{width:100vw;height:100vh;border-radius:0}
.ppx-overlay .ppx-glass{background:var(--ppx-glass-fill);-webkit-backdrop-filter:blur(24px) saturate(180%);backdrop-filter:blur(24px) saturate(180%);box-shadow:var(--ppx-shadow-glass)}
.ppx-overlay.ppx-solid-glass .ppx-glass{background:var(--ppx-glass-solid);-webkit-backdrop-filter:none;backdrop-filter:none}
.ppx-overlay .ppx-header{position:absolute;z-index:2;top:8px;left:8px;right:8px;height:48px;display:flex;align-items:center;column-gap:10px;padding:0 8px 0 10px;border-radius:16px}
.ppx-overlay .ppx-tile{width:30px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:8px;background-image:linear-gradient(var(--ppx-icon-tile-top),var(--ppx-icon-tile-bottom));box-shadow:var(--ppx-shadow-tile);color:var(--ppx-accent-text)}
.ppx-overlay .ppx-titles{min-width:0;display:flex;flex-direction:column}
.ppx-overlay .ppx-title{font-size:17px;line-height:22px;font-weight:600;white-space:nowrap;color:var(--ppx-text)}
.ppx-overlay .ppx-category{font-size:11px;line-height:14px;font-weight:400;color:var(--ppx-label);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ppx-overlay .ppx-secondary,.ppx-overlay .ppx-iconbtn,.ppx-overlay .ppx-ghost{display:inline-flex;align-items:center;justify-content:center;column-gap:6px;height:32px;padding:0 12px;border:0;border-radius:7px;background-image:linear-gradient(var(--ppx-button-top),var(--ppx-button-bottom));color:var(--ppx-text);font-size:12px;line-height:16px;font-weight:500;white-space:nowrap;box-shadow:var(--ppx-shadow-button)}
.ppx-overlay .ppx-iconbtn{width:32px;padding:0}
.ppx-overlay .ppx-ghost{height:28px}
.ppx-overlay .ppx-destructive{background-image:linear-gradient(var(--ppx-destructive-top),var(--ppx-destructive-bottom));color:var(--ppx-destructive-text);box-shadow:var(--ppx-shadow-destructive)}
.ppx-overlay .ppx-primary{height:36px;flex:none;padding:0 16px;border:0;border-radius:7px;background-image:linear-gradient(var(--ppx-primary-top),var(--ppx-primary-bottom));color:var(--ppx-primary-text);font-size:12px;line-height:16px;font-weight:600;white-space:nowrap;box-shadow:var(--ppx-shadow-primary)}
.ppx-overlay :where(.ppx-secondary,.ppx-iconbtn,.ppx-ghost,.ppx-primary):active:not(:disabled){transform:translateY(1px);background-image:none;background-color:var(--ppx-button-pressed);box-shadow:var(--ppx-shadow-pressed)}
.ppx-overlay .ppx-secondary:disabled,.ppx-overlay .ppx-ghost:disabled{background-image:none;background-color:var(--ppx-face-disabled);color:var(--ppx-text-disabled);box-shadow:var(--ppx-disabled-shadow);cursor:not-allowed}
.ppx-overlay .ppx-sidebar{position:absolute;left:0;top:64px;bottom:0;width:400px;display:flex;flex-direction:column;padding:8px 16px 0}
.ppx-overlay .ppx-scrollarea{flex:1;min-height:0;display:flex;flex-direction:column}
.ppx-overlay .ppx-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column;row-gap:16px;padding-bottom:16px;-webkit-mask-image:linear-gradient(#000 calc(100% - 28px),transparent);mask-image:linear-gradient(#000 calc(100% - 28px),transparent)}
.ppx-overlay .ppx-card{flex:none;display:flex;flex-direction:column;row-gap:12px;padding:16px;border:1px solid transparent;border-radius:12px;background:var(--ppx-group);box-shadow:0 0 0 1px var(--ppx-ring-group)}
.ppx-overlay .ppx-run{row-gap:0;padding:4px 8px}
.ppx-overlay .ppx-run>.ppx-section{display:block;padding:0}
.ppx-overlay .ppx-scroll>.ppx-section{flex:none;display:flex;flex-direction:column;row-gap:12px;padding:16px;border:1px solid transparent;border-radius:12px;background:var(--ppx-group);box-shadow:0 0 0 1px var(--ppx-ring-group)}
.ppx-overlay .ppx-preset-head{display:flex;align-items:center;column-gap:8px}
.ppx-overlay .ppx-preset-title{font-size:14px;line-height:20px;font-weight:600;color:var(--ppx-text)}
.ppx-overlay .ppx-preset-meta,.ppx-overlay .ppx-section-meta,.ppx-overlay .ppx-range,.ppx-overlay .ppx-curves-hint,.ppx-overlay .ppx-resolution,.ppx-overlay .ppx-message{font-size:11px;line-height:14px;font-weight:400;color:var(--ppx-meta)}
.ppx-overlay .ppx-chip{display:inline-flex;align-items:center;column-gap:5px;height:20px;padding:0 8px;border-radius:10px;font-size:11px;line-height:20px;font-weight:500;white-space:nowrap;background:var(--ppx-none-fill);color:var(--ppx-meta)}
.ppx-overlay .ppx-chip::before{content:"";width:6px;height:6px;flex:none;border-radius:3px;background:currentColor}
.ppx-overlay .ppx-chip[data-tone="ok"]{background:var(--ppx-ok-fill);color:var(--ppx-ok)}
.ppx-overlay .ppx-chip[data-tone="info"]{background:var(--ppx-info-fill);color:var(--ppx-info)}
.ppx-overlay .ppx-chip[data-tone="warn"]{background:var(--ppx-warn-fill);color:var(--ppx-warn)}
.ppx-overlay .ppx-chip[data-tone="invalid"]{background:var(--ppx-invalid-fill);color:var(--ppx-invalid)}
.ppx-overlay .ppx-chip[data-tone="none"]{background:var(--ppx-none-fill);color:var(--ppx-meta)}
.ppx-overlay .ppx-changed{height:18px;line-height:18px}
.ppx-overlay .ppx-selectbox{position:relative;display:block;width:100%;min-width:0}
.ppx-overlay .ppx-selectbox select{width:100%;height:32px;appearance:none;border:0;border-radius:7px;background:var(--ppx-well);color:var(--ppx-text);padding:0 32px 0 10px;text-align:left;font-size:12px;line-height:16px;box-shadow:inset 0 0 0 1px var(--ppx-field-line)}
.ppx-overlay .ppx-selectbox .ppx-icon{position:absolute;right:10px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--ppx-meta)}
.ppx-overlay .ppx-manage{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));column-gap:8px}
.ppx-overlay .ppx-section-head{width:100%;display:flex;align-items:center;column-gap:8px;padding:0;border:0;background:transparent;color:var(--ppx-text);text-align:left}
.ppx-overlay .ppx-section-head[aria-expanded="true"] .ppx-icon{transform:rotate(90deg)}
.ppx-overlay .ppx-section-head .ppx-icon{color:var(--ppx-meta);transition:transform .12s ease-out}
.ppx-overlay .ppx-section-title{font-size:14px;line-height:20px;font-weight:600}
.ppx-overlay .ppx-group-title{margin:0;color:var(--ppx-text)}
.ppx-overlay .ppx-run .ppx-section-head{height:44px;padding:0 4px 0 8px;column-gap:10px;border-radius:8px}
.ppx-overlay .ppx-run>.ppx-section+.ppx-section .ppx-section-head{box-shadow:0 -1px 0 var(--ppx-ring-group)}
.ppx-overlay .ppx-section-body{display:flex;flex-direction:column;row-gap:8px}
.ppx-overlay .ppx-row{display:grid;grid-template-columns:104px minmax(0,1fr);column-gap:12px;align-items:center;margin:0}
.ppx-overlay .ppx-row-label{font-size:12px;line-height:16px;font-weight:500;color:var(--ppx-label)}
.ppx-overlay .ppx-ctl{display:flex;align-items:center;column-gap:8px;min-width:0}
.ppx-overlay .ppx-ctl .ppx-range{flex:1;min-width:0;white-space:nowrap}
.ppx-overlay .ppx-num,.ppx-overlay .ppx-hex{height:32px;padding:0 10px;border:0;border-radius:7px;background:var(--ppx-well);color:var(--ppx-text);font-size:12px;line-height:16px;font-weight:500;font-variant-numeric:tabular-nums;box-shadow:inset 0 0 0 1px var(--ppx-field-line)}
.ppx-overlay .ppx-num{width:84px;flex:none;text-align:right}
.ppx-overlay .ppx-hex{flex:1;min-width:0;width:100%}
.ppx-overlay .ppx-num[data-clamped="true"]{box-shadow:inset 0 0 0 1px var(--ppx-clamp-line)}
.ppx-overlay .ppx-num:focus,.ppx-overlay .ppx-hex:focus,.ppx-overlay .ppx-selectbox select:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--ppx-focus-line),0 0 0 3px var(--ppx-focus-glow)}
.ppx-overlay .ppx-num[aria-invalid="true"]{box-shadow:inset 0 0 0 1px var(--ppx-invalid),0 0 0 3px var(--ppx-invalid-glow)}
.ppx-overlay .ppx-swatch{width:32px;height:32px;flex:none;padding:4px;border:0;border-radius:7px;background:var(--ppx-well);box-shadow:inset 0 0 0 1px var(--ppx-field-line);cursor:pointer}
.ppx-overlay .ppx-swatch::-webkit-color-swatch-wrapper{padding:0}
.ppx-overlay .ppx-swatch::-webkit-color-swatch{border:0;border-radius:4px;box-shadow:var(--ppx-shadow-swatch)}
.ppx-overlay .ppx-swatch::-moz-color-swatch{border:0;border-radius:4px}
.ppx-overlay .ppx-segmented{display:inline-flex;column-gap:3px;padding:3px;border-radius:10px;background:var(--ppx-trough);box-shadow:var(--ppx-shadow-trough)}
.ppx-overlay .ppx-row .ppx-segmented{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}
.ppx-overlay .ppx-segment,.ppx-overlay .ppx-key{height:28px;display:flex;align-items:center;justify-content:center;padding:0 12px;border:0;border-radius:7px;background-image:linear-gradient(var(--ppx-segment-top),var(--ppx-segment-bottom));color:var(--ppx-label);font-size:12px;line-height:16px;font-weight:500;white-space:nowrap;box-shadow:var(--ppx-shadow-key)}
.ppx-overlay .ppx-segment[aria-pressed="true"],.ppx-overlay .ppx-key[aria-pressed="true"]{background-image:linear-gradient(var(--ppx-segment-on-top),var(--ppx-segment-on-bottom));color:var(--ppx-text);font-weight:600;box-shadow:var(--ppx-shadow-key-on)}
.ppx-overlay .ppx-tool{width:32px;padding:0}
.ppx-overlay .ppx-toggle{flex:none;width:38px;height:22px;display:flex;align-items:flex-start;padding:2px;border:0;border-radius:11px;background:var(--ppx-switch-off);box-shadow:var(--ppx-shadow-switch)}
.ppx-overlay .ppx-toggle[aria-checked="true"]{background-image:linear-gradient(var(--ppx-primary-bottom),var(--ppx-primary-top))}
.ppx-overlay .ppx-toggle i{width:18px;height:18px;border-radius:9px;background-image:linear-gradient(var(--ppx-knob-top),var(--ppx-knob-bottom));box-shadow:var(--ppx-shadow-knob);transition:transform .12s ease-out}
.ppx-overlay .ppx-toggle[aria-checked="true"] i{transform:translateX(16px)}
.ppx-overlay .ppx-notice{display:flex;align-items:center;column-gap:6px;padding-left:116px;font-size:11px;line-height:14px;color:var(--ppx-warn)}
.ppx-overlay .ppx-notice:empty{margin-top:-8px}
.ppx-overlay .ppx-notice:not(:empty)::before{content:"";width:14px;height:14px;flex:none;clip-path:polygon(50% 0,100% 100%,0 100%);background:linear-gradient(var(--ppx-group),var(--ppx-group)) 50% 5px/2px 5px no-repeat,linear-gradient(var(--ppx-group),var(--ppx-group)) 50% 11px/2px 2px no-repeat,currentColor}
.ppx-overlay .ppx-notice[data-tone="error"]{color:var(--ppx-invalid)}
.ppx-overlay .ppx-notice[data-tone="error"]:not(:empty)::before{clip-path:circle(50%);background:linear-gradient(var(--ppx-group),var(--ppx-group)) 50% 3px/2px 5px no-repeat,linear-gradient(var(--ppx-group),var(--ppx-group)) 50% 9px/2px 2px no-repeat,currentColor}
.ppx-overlay .ppx-curves-block{display:flex;flex-direction:column;row-gap:8px}
.ppx-overlay .ppx-curves{display:flex;flex-direction:column;row-gap:8px}
.ppx-overlay .ppx-curves-reset{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:8px}
.ppx-overlay .ppx-curves-hint{text-align:center}
.ppx-overlay .ppx-curves-canvas{display:block;width:296px;height:296px;margin:0 auto;border:0;border-radius:9px;box-shadow:inset 0 0 0 1px var(--ppx-field-line);cursor:crosshair}
.ppx-overlay .ppx-footer{flex:none;display:flex;align-items:center;column-gap:12px;padding:12px 0 16px;box-shadow:0 -1px 0 var(--ppx-footer-line)}
.ppx-overlay .ppx-footer p{flex:1;min-width:0;font-size:11px;line-height:14px;color:var(--ppx-meta)}
.ppx-overlay .ppx-main{position:absolute;left:400px;right:16px;top:72px;bottom:16px;display:flex;flex-direction:column;overflow:hidden;border-radius:12px;background:var(--ppx-well);box-shadow:inset 0 0 0 1px var(--ppx-ring-well)}
.ppx-overlay .ppx-toolbar{position:absolute;z-index:1;top:12px;left:50%;transform:translateX(-50%);height:44px;display:flex;align-items:center;column-gap:6px;padding:6px;border-radius:14px}
.ppx-overlay .ppx-zoombuttons{display:flex;column-gap:6px}
.ppx-overlay .ppx-zoom{height:28px;min-width:48px;display:inline-flex;align-items:center;justify-content:center;padding:0 10px;border-radius:7px;background:var(--ppx-trough);color:var(--ppx-text);font-size:12px;line-height:16px;font-weight:500;font-variant-numeric:tabular-nums}
.ppx-overlay .ppx-zoom[data-empty="true"]{color:var(--ppx-meta)}
.ppx-overlay .ppx-divider{width:1px;height:20px;flex:none;background:var(--ppx-toolbar-divider)}
.ppx-overlay .ppx-stage{position:relative;flex:1;min-height:0;background:var(--ppx-well);overflow:hidden}
.ppx-overlay .ppx-stage canvas{position:absolute;inset:0;display:block;width:100%;height:100%;cursor:grab}
.ppx-overlay .ppx-stage canvas:active,.ppx-overlay .ppx-stage canvas.space-pan{cursor:grabbing}
.ppx-overlay .ppx-stage canvas.zoom-tool{cursor:zoom-in}
.ppx-overlay .ppx-stage canvas.zoom-out-tool{cursor:zoom-out}
.ppx-overlay .ppx-stage canvas.split-hover{cursor:ew-resize}
.ppx-overlay .ppx-compare{position:absolute;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:10px;font-size:11px;line-height:20px;font-weight:500;color:var(--ppx-text);pointer-events:none}
.ppx-overlay .ppx-split-line{position:absolute;width:2px;background:var(--ppx-split-line);pointer-events:none}
.ppx-overlay .ppx-split-handle{position:absolute;width:32px;height:32px;display:flex;align-items:center;justify-content:center;border-radius:16px;color:var(--ppx-text);pointer-events:none}
.ppx-overlay .ppx-empty{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(440px,calc(100% - 32px));display:flex;flex-direction:column;align-items:flex-start;row-gap:12px;padding:24px;border:1px solid transparent;border-radius:12px;background:var(--ppx-group);box-shadow:0 0 0 1px var(--ppx-ring-group);pointer-events:none}
.ppx-overlay .ppx-empty-icon{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:12px;background:var(--ppx-info-fill);color:var(--ppx-info)}
.ppx-overlay .ppx-empty h2{font-size:17px;line-height:22px;font-weight:600;color:var(--ppx-text)}
.ppx-overlay .ppx-empty-text{font-size:13px;line-height:18px;color:var(--ppx-label)}
.ppx-overlay .ppx-empty-text strong{color:var(--ppx-text);font-weight:600}
.ppx-overlay .ppx-empty-note{font-size:11px;line-height:14px;color:var(--ppx-meta)}
.ppx-overlay .ppx-status{height:44px;flex:none;display:flex;align-items:center;column-gap:10px;padding:0 14px;background:var(--ppx-group);box-shadow:0 -1px 0 var(--ppx-ring-group);white-space:nowrap}
.ppx-overlay .ppx-source{display:flex;align-items:center;column-gap:8px;min-width:0}
.ppx-overlay .ppx-source-icon{display:inline-flex;flex:none;color:var(--ppx-meta)}
.ppx-overlay .ppx-source-label{min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:12px;line-height:16px;font-weight:500;color:var(--ppx-text)}
.ppx-overlay .ppx-source-badge{flex:none}
.ppx-overlay .ppx-source-badge:empty{display:none}
.ppx-overlay .ppx-resolution{min-width:0;overflow:hidden;text-overflow:ellipsis}
.ppx-overlay .ppx-spinner{display:inline-flex;flex:none;color:var(--ppx-info)}
.ppx-overlay .ppx-message{min-width:0;overflow:hidden;text-overflow:ellipsis}
.ppx-overlay .ppx-parity{flex:none}
.ppx-overlay.ppx-solid-glass .ppx-empty{background:var(--ppx-group)}
@media (hover:hover){
.ppx-overlay .ppx-secondary:not(:disabled):hover,.ppx-overlay .ppx-ghost:not(:disabled):hover,.ppx-overlay .ppx-iconbtn:hover{filter:brightness(1.12)}
.ppx-overlay .ppx-primary:hover{filter:brightness(1.08)}
.ppx-overlay .ppx-segment:not([aria-pressed="true"]):hover,.ppx-overlay .ppx-key:not([aria-pressed="true"]):hover{background-image:none;background-color:var(--ppx-hover);color:var(--ppx-text)}
.ppx-overlay .ppx-run .ppx-section-head:hover{background:var(--ppx-hover)}
}
@media (prefers-reduced-transparency:reduce){
.ppx-overlay .ppx-glass{background:var(--ppx-glass-solid);-webkit-backdrop-filter:none;backdrop-filter:none}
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
      // The same token again is a cached run: what that run read was recorded then. A token taken back from the
      // frontend's store has no record yet, and a cached run reads what that run read, so it records it.
      if (!token || (token === this.__filmhousePreviewToken && this.__filmhousePreviewSources?.token === token)) return;
      this.__filmhousePreviewToken = token;
      const identity = (name) => sourceIdentity(resolvePreviewSource(this, previewGraph, name));
      this.__filmhousePreviewSources = { token, image: identity("image"), mask: identity("mask") };
    };
  },
});
