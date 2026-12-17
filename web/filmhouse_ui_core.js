// Settings normalization, numeric-field helpers and preview-source resolution for the APP.
//
// ComfyUI imports every web/**/*.js file as an extension, and the node:test suite loads this file
// from a data: URL, so it must keep having no imports and no side effects at load.

// ---------------------------------------------------------------- settings schema
// The server's filmhouse_schema.py is the only definition of settings: every default, range, choice and
// control comes from the schema its route sends, which the functions below take as an argument.

export function typeSchema(schema, nodeType) {
  return schema.types[Object.hasOwn(schema.types, nodeType) ? nodeType : "sharpness"];
}

export function numericSpec(schema, nodeType, key) {
  const field = typeSchema(schema, nodeType).fields.find((f) => f.key === key);
  if (!field || (field.kind !== "float" && field.kind !== "int")) throw new Error(`No numeric spec for ${nodeType}.${key}`);
  return { min: field.min, max: field.max, step: field.step, integer: field.kind === "int" };
}

const CONTROL_KINDS = { float: "number", int: "number", bool: "switch", choice: "select", color_hex: "color", curves_json: "curves" };

// The APP sidebar of one node type, in the order it is shown. Each control's `label` is the visible
// text; `name`, when the label is shortened by its section title, is the full one the notices use.
export function appLayout(schema, nodeType) {
  const type = typeSchema(schema, nodeType);
  const fields = new Map(type.fields.map((f) => [f.key, f]));
  const control = (key) => {
    const { kind, label, name, choices, option_labels: labels } = fields.get(key);
    const options = choices?.map((value, i) => [value, labels?.[i] ?? value]);
    return { kind: CONTROL_KINDS[kind], key, label, ...(name ? { name } : {}), ...(options ? { options } : {}) };
  };
  return {
    appName: type.title, category: type.category, icon: type.icon,
    sections: type.sections.map(({ id, title, open, keys }) => ({ id, title, open, controls: keys.map(control) })),
  };
}

// ---------------------------------------------------------------- settings normalization
// The same conversions as filmhouse_schema.py, so the APP shows and writes what the render reads. They copy
// Python's rules, the odd ones included: "nan" reads as the maximum, [] and {} as false.

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// What Python removes around text; String.trim() differs from both. float() keeps the four separators
// \x1c to \x1f, which str.strip() removes.
const SPACES = "\\t-\\r\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const edges = (spaces) => new RegExp(`^[${spaces}]+|[${spaces}]+$`, "g");
const FLOAT_EDGES = edges(SPACES);
const STRIP_EDGES = edges(`${SPACES}\\x1c-\\x1f`);
const pyStrip = (text) => text.replace(STRIP_EDGES, "");

// What Python's float() reads from text: digits may be grouped by single underscores.
const DIGITS = "\\d(?:_?\\d)*";
const PY_FLOAT = new RegExp(
  `^[+-]?(?:(?:${DIGITS}(?:\\.(?:${DIGITS})?)?|\\.${DIGITS})(?:e[+-]?${DIGITS})?|inf(?:inity)?|nan)$`, "i");

// float() reads the decimal digits of every script. Unicode lays them out in runs of ten from zero.
function asciiDigit(char) {
  const point = char.codePointAt(0);
  let start = point;
  while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
  return String((point - start) % 10);
}

// float(value), or undefined where Python raises.
function pyFloat(value) {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return Number(value);
  if (typeof value !== "string") return undefined;
  const text = value.replace(FLOAT_EDGES, "").replace(/\p{Nd}/gu, asciiDigit);
  if (!PY_FLOAT.test(text)) return undefined;
  const plain = text.replace(/_/g, "").toLowerCase();
  if (plain.endsWith("nan")) return NaN;
  if (plain.includes("inf")) return plain.startsWith("-") ? -Infinity : Infinity;
  return Number(plain);
}

// Python's max(low, min(high, value)), which gives the maximum for NaN.
const pyClamp = (value, low, high) => (Number.isNaN(value) ? high : clamp(value, low, high));

function pyBool(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return ["1", "true", "yes", "on"].includes(pyStrip(value).toLowerCase());
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number") return value !== 0;
  return Object.keys(value).length > 0;
}

function pyColorHex(value, fallback) {
  const given = typeof value === "string" ? value : Number.isInteger(value) && value !== 0 ? String(value) : "";
  let text = pyStrip(given || fallback).toUpperCase();
  if (!text.startsWith("#")) text = `#${text}`;
  return /^#[0-9A-F]{6}$/.test(text) ? text : fallback;
}

// The curves the render reads (_to_curves_json). No end points are added: that is the editor's doing.
export function renderCurves(value) {
  const line = () => [[0, 0], [1, 1]];
  let data = value;
  if (typeof value === "string") {
    try { data = JSON.parse(value); } catch (_) { data = null; }
  }
  if (!isObject(data)) data = {};
  return Object.fromEntries(["rgb", "r", "g", "b"].map((key) => {
    const points = [];
    for (const p of Array.isArray(data[key]) ? data[key] : []) {
      let x, y;
      if (isObject(p)) [x, y] = [pyFloat(Object.hasOwn(p, "x") ? p.x : 0), pyFloat(Object.hasOwn(p, "y") ? p.y : 0)];
      else if (Array.isArray(p) || typeof p === "string") [x, y] = [pyFloat(p[0]), pyFloat(p[1])];
      if (x !== undefined && y !== undefined) points.push([pyClamp(x, 0, 1), pyClamp(y, 0, 1)]);
    }
    return [key, points.length < 2 ? line() : points.sort((a, b) => a[0] - b[0])];
  }));
}

function convert(field, value, fallback) {
  if (field.kind === "choice") return typeof value === "string" && field.choices.includes(value) ? value : fallback;
  if (field.kind === "bool") return pyBool(value, fallback);
  if (field.kind === "color_hex") return pyColorHex(value, fallback);
  if (field.kind === "curves_json") return JSON.stringify(renderCurves(value));
  return pyClamp(pyFloat(value) ?? fallback, field.min, field.max);
}

/** Every key of the node type and no other, as filmhouse_schema.normalize gives them. */
export function normalizeSettings(raw, nodeType, schema) {
  const source = raw || {};
  const has = (key) => Object.hasOwn(source, key) && source[key] !== undefined;
  const { fields } = typeSchema(schema, nodeType);
  const out = {};
  for (const field of fields) {
    const { key, alias } = field;
    let value = field.default;
    if (has(key)) value = source[key];
    else if (alias && has(alias.key)) value = source[alias.key] === alias.equals ? alias.then : alias.otherwise;
    out[key] = convert(field, value, field.fallback ?? field.default);
  }
  for (const field of fields) if (field.copy_of) out[field.key] = out[field.copy_of];
  return out;
}

// ---------------------------------------------------------------- curve editor

export const CURVE_CHANNELS = ["rgb", "r", "g", "b"];

// A channel as the editor draws and drags it: sorted, one point per x, and reaching both edges.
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

export function editorCurves(value) {
  const stored = renderCurves(value);
  return Object.fromEntries(CURVE_CHANNELS.map((key) => [key, normalizeCurvePoints(stored[key])]));
}

// What the editor writes: a channel the user never changed keeps its stored points, so editing one
// channel does not add end points to the others.
export function editedCurvesJson(stored, curves, edited) {
  const original = renderCurves(stored);
  return JSON.stringify(Object.fromEntries(CURVE_CHANNELS.map(
    (key) => [key, edited.has(key) ? normalizeCurvePoints(curves[key]) : original[key]])));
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
  return output?.filmhouse_preview?.[0]?.token || null;
}

// The token the frontend's output store (`app.nodeOutputs`) still holds for a node. The store is keyed by node
// locator id: the node id in the root graph, `<subgraph id>:<node id>` inside a subgraph (ComfyUI_frontend 1.60.3,
// nodeIdentification.ts createNodeLocatorId).
export function storedPreviewToken(outputs, nodeId, subgraphId = null) {
  return previewToken(outputs?.[subgraphId ? `${subgraphId}:${nodeId}` : String(nodeId)]);
}

// Where the APP reads a node's server cache: the run that gave this node its token, while the server still stores it,
// else null ("not run yet"). INVARIANT (M2-08): never the latest run of the node id. A node id is not unique across
// workflows, and the server's node-id routes (deprecated, kept for scripts) answer with whichever workflow ran that id last,
// so an unrun node of workflow B would show workflow A's frame under B's label. That is why this takes no node id: a caller
// cannot ask for it. Inside a subgraph node.id is only a local number, which makes the same rule right there as well.
export async function previewCacheRoot(backend, token, isStored) {
  if (!token) return null;
  const own = `${backend}/preview/${encodeURIComponent(token)}`;
  return (await isStored(`${own}/status`)) ? own : null;
}

// Where the server says what it stores under a cache root, the source size of the frame included.
export function previewStatusUrl(root) {
  return `${root}/status`;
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

// The render route of a cache root; no root (no stored run) has none.
export function previewRenderUrl(root) {
  return root ? root.replace("/preview/", "/render/") : null;
}

// How much smaller than the source the previewed frame is, such as 1:4.
export function scaleLabel(previewWidth, sourceWidth) {
  const ratio = sourceWidth > previewWidth ? sourceWidth / previewWidth : 1;
  const near = Math.round(ratio);
  return `1:${Math.abs(ratio - near) < 0.05 ? near : ratio.toFixed(1)}`;
}

// ---------------------------------------------------------------- full-resolution view

// As the server (PREVIEW_CACHE_MAX_LONG_EDGE and PREVIEW_REGION_MAX_AREA): a source with a long edge up to
// this is previewed at full size already, and one region holds at most this many source pixels.
export const PREVIEW_LONG_EDGE = 1024;
export const REGION_MAX_AREA = 3840 * 2160;

// Where the whole picture is drawn on the canvas, in canvas pixels: the fit rectangle (scaled by `zoom`, moved by the pan),
// snapped to whole pixels. `scale` stays the exact fit scale.
// Guard: this is the ONE rectangle of a picture. The image draw, the full-resolution tile, the clip, the ring, the
// comparison labels, the split line and the pointer mapping all take it from here. A fractional rectangle painted under
// a whole-pixel clip leaves the outermost row of the picture partly covered, blended with the stage, so the 1 px outline
// reads dark on bright pictures (found on a 96 x 64 picture at fit: height 709.333, a row at 0.67). Do not paint into the
// unsnapped rectangle, or map pointer positions with a different one: the two then disagree by up to half a pixel.
export function pictureRect(srcW, srcH, dstW, dstH, zoom = 1, panX = 0, panY = 0) {
  const scale = Math.min(dstW / srcW, dstH / srcH) * zoom;
  const w = srcW * scale;
  const h = srcH * scale;
  const left = (dstW - w) / 2 + panX;
  const top = (dstH - h) / 2 + panY;
  const x = Math.round(left);
  const y = Math.round(top);
  return { x, y, w: Math.round(left + w) - x, h: Math.round(top + h) - y, scale };
}

// The whole source pixels on the canvas, or null. `rect` is where the whole picture is drawn, in canvas pixels.
export function visibleRegion(rect, canvas, source) {
  const scaleX = source.width / rect.w;
  const scaleY = source.height / rect.h;
  const x = Math.max(0, Math.floor(-rect.x * scaleX));
  const y = Math.max(0, Math.floor(-rect.y * scaleY));
  const right = Math.min(source.width, Math.ceil((canvas.width - rect.x) * scaleX));
  const bottom = Math.min(source.height, Math.ceil((canvas.height - rect.y) * scaleY));
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

// Whether to ask for source pixels: the user zoomed past fit (`zoom` is 1 there), the preview is shown
// enlarged and what shows fits one region. A large canvas enlarges at fit, unasked, and stays on the
// preview: a whole-frame render takes seconds and about 1 GB.
export function detailView(rect, previewWidth, source, region, zoom) {
  if (!(zoom > 1) || !region || !(Math.max(source.width, source.height) > PREVIEW_LONG_EDGE)) return false;
  return rect.w > previewWidth && region.w * region.h <= REGION_MAX_AREA;
}

// Where the tile of a source region is drawn. At one source pixel per canvas pixel it goes on whole pixels:
// off them the canvas resamples it, and the picture is soft where sharpness is judged.
export function tilePlacement(region, rect, source) {
  const scaleX = rect.w / source.width;
  const scaleY = rect.h / source.height;
  if (Math.abs(scaleX - 1) < 0.005 && Math.abs(scaleY - 1) < 0.005) {
    return { x: Math.round(rect.x) + region.x, y: Math.round(rect.y) + region.y, w: region.w, h: region.h };
  }
  return { x: rect.x + region.x * scaleX, y: rect.y + region.y * scaleY, w: region.w * scaleX, h: region.h * scaleY };
}

// ---------------------------------------------------------------- zoom

// `zoom` is relative to fit; `fitScale` is the canvas scale of the preview at fit; `sourceScale` is preview
// pixels per render pixel. The percentage counts render pixels, not preview pixels: the preview of a large
// source is downscaled, and counted in its pixels "100%" showed a 4K frame at about a quarter of its size.
export function zoomPercent(canvasScale, sourceScale) {
  return Math.round(canvasScale * sourceScale * 100);
}

// The zoom that shows one render pixel per canvas pixel.
export function actualZoom(fitScale, sourceScale) {
  return 1 / (fitScale * sourceScale);
}

// From a quarter of fit to 16 times fit, widened where that would not reach source 100% or source 400%.
export function zoomLimits(fitScale, sourceScale) {
  const actual = actualZoom(fitScale, sourceScale);
  return { min: Math.min(0.25, actual), max: Math.max(16, 4 * actual) };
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

// Colors and materials of the H3 APP design (M2-07). The one token table: tests/m2_07_design_spec.json lists the same
// names and values, and node:test checks that the two are equal. The APP sets each as a --ppx-* custom property on its
// root; no rule outside this table carries a color. fieldLine is owner decision D2 (3:1 against the cards).
export const APP_TOKENS = Object.freeze({
  base: "#17181b",
  well: "#101114",
  group: "#1f2024",
  trough: "#0c0d0f",
  fieldLine: "#6b6e76",
  hover: "#34363c",
  text: "#f5f5f7",
  label: "#c3c6cf",
  meta: "#9a9ea9",
  accentFill: "#2468e8",
  accentText: "#6ea8ff",
  focusLine: "#2c6ceb",
  focusGlow: "rgba(44,108,235,.35)",
  primaryTop: "#2c6ceb",
  primaryBottom: "#1b52c9",
  primaryEdge: "#133f9e",
  primaryText: "#ffffff",
  buttonTop: "#3c3e45",
  buttonBottom: "#2c2d32",
  buttonPressed: "#2a2b30",
  destructiveTop: "#5c2f31",
  destructiveBottom: "#45262a",
  destructiveText: "#ffa39e",
  segmentTop: "#26272b",
  segmentBottom: "#1e1f22",
  segmentOnTop: "#52545d",
  segmentOnBottom: "#3c3e45",
  switchOff: "#131417",
  knobTop: "#f5f5f7",
  knobBottom: "#d9dadf",
  iconTileTop: "#393b42",
  iconTileBottom: "#2a2b30",
  ok: "#3ecf8e",
  info: "#58b0f0",
  warn: "#e8b13a",
  invalid: "#ff6961",
  okFill: "rgba(62,207,142,.14)",
  infoFill: "rgba(88,176,240,.14)",
  warnFill: "rgba(232,177,58,.14)",
  invalidFill: "rgba(255,105,97,.14)",
  noneFill: "rgba(154,158,169,.14)",
  clampLine: "rgba(232,177,58,.6)",
  invalidGlow: "rgba(255,105,97,.22)",
  ringGroup: "rgba(255,255,255,.06)",
  ringWell: "rgba(255,255,255,.1)",
  footerLine: "rgba(255,255,255,.08)",
  toolbarDivider: "rgba(255,255,255,.12)",
  splitLine: "rgba(255,255,255,.85)",
  curveDiagonal: "rgba(255,255,255,.16)",
  faceDisabled: "#232428",
  textDisabled: "#6f737d",
  disabledShadow: "0 0 0 1px rgba(0,0,0,.35)",
  glassFill: "rgba(34,35,40,.62)",
  glassSolid: "#222328",
  shadowGlass: "inset 0 1px 0 rgba(255,255,255,.22), inset 0 0 0 1px rgba(255,255,255,.07), 0 10px 24px rgba(0,0,0,.35)",
  shadowTile: "inset 0 1px 0 rgba(255,255,255,.16), 0 0 0 1px rgba(0,0,0,.5)",
  shadowButton: "inset 0 1px 0 rgba(255,255,255,.16), inset 0 -1px 0 rgba(0,0,0,.28), 0 0 0 1px rgba(0,0,0,.5), 0 2px 4px rgba(0,0,0,.4)",
  shadowPrimary: "inset 0 1px 0 rgba(255,255,255,.3), inset 0 -1px 0 rgba(0,0,0,.25), 0 0 0 1px #133f9e, 0 2px 5px rgba(16,60,160,.45)",
  shadowDestructive: "inset 0 1px 0 rgba(255,160,150,.2), inset 0 -1px 0 rgba(0,0,0,.28), 0 0 0 1px rgba(0,0,0,.5), 0 2px 4px rgba(0,0,0,.4)",
  shadowPressed: "inset 0 1px 3px rgba(0,0,0,.65), 0 0 0 1px rgba(0,0,0,.5)",
  shadowTrough: "inset 0 1px 3px rgba(0,0,0,.7), 0 1px 0 rgba(255,255,255,.06)",
  shadowKey: "inset 0 1px 0 rgba(255,255,255,.07), 0 0 0 1px rgba(0,0,0,.4)",
  shadowKeyOn: "inset 0 1px 0 rgba(255,255,255,.22), 0 0 0 1px rgba(0,0,0,.5), 0 2px 4px rgba(0,0,0,.5)",
  shadowSwitch: "inset 0 1px 2px rgba(0,0,0,.6), inset 0 0 0 1px rgba(255,255,255,.08)",
  shadowKnob: "0 1px 2px rgba(0,0,0,.5)",
  shadowSwatch: "inset 0 0 0 1px rgba(0,0,0,.25)",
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

// ---------------------------------------------------------------- APP layout rules (M2-07)

// R7: a choice of three or fewer options is a segmented control, more stay a list; a boolean is a switch.
export const SEGMENTED_MAX = 3;
export function controlKind(item) {
  if (item.kind === "select") return item.options.length <= SEGMENTED_MAX ? "segmented" : "list";
  return item.kind;
}

// R4: where the selected preset comes from and how many there are. `sources` is the preset list route's
// `sources` map; a server that sends none gives the count alone.
export function presetOrigin(sources, presets, name) {
  const count = `${presets.length} preset${presets.length === 1 ? "" : "s"}`;
  const source = sources?.[name]?.source;
  if (!source) return count;
  return `${source === "bundled" ? "Bundled" : "User"} · ${count}`;
}

// R5: the keys of `keys` whose value differs from the stored preset's. Both objects are normalized settings.
export function changedKeys(state, stored, keys) {
  if (!stored) return [];
  return keys.filter((key) => JSON.stringify(state[key]) !== JSON.stringify(stored[key]));
}

// R6: where each section sits among its neighbours. An open section is a card of its own; consecutive closed
// sections share one card, so the first of a run has the card's top and the last its bottom.
export function sectionRuns(openFlags) {
  return openFlags.map((open, i) => {
    if (open) return "open";
    const before = i > 0 && !openFlags[i - 1];
    const after = i < openFlags.length - 1 && !openFlags[i + 1];
    if (before && after) return "mid";
    if (before) return "last";
    return after ? "first" : "only";
  });
}

// R6: the meta of a section header. A closed Mask row lists its labels, as board 01 draws it.
export function sectionMeta({ id, controls }, open) {
  if (id === "mask" && !open) return controls.map(({ label }, i) => (i ? label.toLowerCase() : label)).join(", ");
  return `${controls.length} setting${controls.length === 1 ? "" : "s"}`;
}

const INFO_REASONS = new Set([
  "Run once for exact preview", "Run again for exact preview", "The loader changes this frame", "No longer stored",
  "Server busy", "Too large for full-resolution view", "Full resolution no longer stored",
]);

// R24: one color for a whole preview chip. A failure turns it red, whatever its label; otherwise the label decides.
// A reason this list does not know is the server's own error text, which is a failure.
export function chipTone(label, reason = "") {
  if (reason && !INFO_REASONS.has(reason)) return "invalid";
  if (label.startsWith("Exact")) return "ok";
  return label === "Approximate" ? "warn" : "info";
}
