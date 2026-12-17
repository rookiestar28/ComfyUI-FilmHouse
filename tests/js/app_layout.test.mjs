// The APP's declarative layout, its design tokens and static checks of the web files. Look, focus
// order and the browser's own events are the host checklist's.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";

import { SCHEMA } from "./app_stand_in.mjs";

const web = new URL("../../web/", import.meta.url);
const read = (name) => readFile(new URL(name, web), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(await read("filmhouse_ui_core.js"))}`);
const app = (await read("filmhouse.js")).replace(/\r\n/g, "\n");
// The upstream names are not spelled in a tracked file: the local, git-ignored pattern file holds them. Without it the check below is skipped.
const NAMES_FILE = new URL("../../.planning/release_names_pattern.txt", import.meta.url);
const UPSTREAM = existsSync(NAMES_FILE) ? new RegExp(readFileSync(NAMES_FILE, "utf8").trim(), "i") : null;
const APP_LAYOUTS = Object.fromEntries(Object.keys(SCHEMA.types).map((type) => [type, core.appLayout(SCHEMA, type)]));
const layouts = Object.entries(APP_LAYOUTS);
const controlsOf = (layout) => layout.sections.flatMap((section) => section.controls);
const between = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

// "kind key|full name" of every control, in order, as the APP built them at fd0bd27f (before the
// layout became data). Sections only group them; on/off selects became switches.
const BASE_CONTROLS = {
  sharpness: [
    "select pipeline|Pipeline",
    "select mode_color|Color mode",
    "number texture_strength|Texture",
    "number texture_radius|Texture radius",
    "number clarity_strength|Clarity",
    "number clarity_radius|Clarity radius",
    "number midtone_softness|Midtone softness",
    "number sharpen_amount|Sharpen",
    "number sharpen_radius|Sharpen radius",
    "number threshold|Threshold",
    "number smart_amount|Smart amount",
    "number smart_radius|Smart radius",
    "number reduce_noise|Reduce noise",
    "number fade_shadows|Fade shadows",
    "number fade_highlights|Fade highlights",
    "number highpass_amount|High pass",
    "number highpass_radius|High pass radius",
    "select highpass_blend|High pass blend",
    "number highpass_opacity|High pass opacity",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  clarity: [
    "select mode_color|Color mode",
    "number clarity_strength|Clarity",
    "number clarity_radius|Clarity radius",
    "number midtone_softness|Midtone softness",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  texture: [
    "select mode_color|Color mode",
    "number texture_strength|Texture",
    "number texture_radius|Texture radius",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  smart_sharpen: [
    "number smart_amount|Smart amount",
    "number smart_radius|Smart radius",
    "number reduce_noise|Reduce noise",
    "number fade_shadows|Fade shadows",
    "number fade_highlights|Fade highlights",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  unsharp_mask: [
    "select mode_color|Color mode",
    "number sharpen_amount|Sharpen",
    "number sharpen_radius|Sharpen radius",
    "number threshold|Threshold",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  high_pass: [
    "select mode_color|Color mode",
    "number highpass_amount|High pass",
    "number highpass_radius|High pass radius",
    "select highpass_blend|High pass blend",
    "number highpass_opacity|High pass opacity",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_channel_mixer: [
    "select output_channel|Output channel",
    "number red_source|Red source",
    "number green_source|Green source",
    "number blue_source|Blue source",
    "number constant|Constant",
    "switch monochrome|Monochrome",
    "switch preserve_luminosity|Preserve luminosity",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_color_balance: [
    "select adjust_type|Tone range",
    "number cyan_red|Cyan / Red",
    "number magenta_green|Magenta / Green",
    "number yellow_blue|Yellow / Blue",
    "switch preserve_luminosity|Preserve luminosity",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_css_filters: [
    "number blur|Blur",
    "number brightness|Brightness",
    "number contrast|Contrast",
    "number saturate|Saturate",
    "number grayscale|Grayscale",
    "number sepia|Sepia",
    "number hue_rotate|Hue rotate",
    "number invert|Invert",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_dctl_tone_mapper: [
    "select mode|Mode",
    "number exposure|Exposure",
    "number contrast|Contrast",
    "number pivot|Pivot",
    "number highlight_rolloff|Highlight rolloff",
    "number shadow_lift|Shadow lift",
    "number black_floor|Black floor",
    "number saturation|Saturation",
    "number strength|Strength",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_hsl: [
    "select target|Target",
    "number hue|Hue",
    "number saturation|Saturation",
    "number lightness|Lightness",
    "switch colorize|Colorize",
    "number colorize_hue|Colorize hue",
    "number colorize_saturation|Colorize saturation",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_matrix_3x3: [
    "number m00|m00",
    "number m01|m01",
    "number m02|m02",
    "number m10|m10",
    "number m11|m11",
    "number m12|m12",
    "number m20|m20",
    "number m21|m21",
    "number m22|m22",
    "number offset_r|Offset R",
    "number offset_g|Offset G",
    "number offset_b|Offset B",
    "number strength|Strength",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_photo_filter: [
    "color color_hex|Filter color",
    "number density|Density",
    "switch preserve_luminosity|Preserve luminosity",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_vibrance: [
    "number vibrance|Vibrance",
    "number saturation|Saturation",
    "switch protect_skin_tones|Protect skin tones",
    "number strength|Strength",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_curves: [
    "select curve_mode|Curve mode",
    "curves all_curves_json|Curve editor",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
  color_fx_film_grain: [
    "select grain_type|Grain type",
    "select grain_motion|Motion",
    "select grain_noise|Noise",
    "number grain_amount|Grain amount",
    "number grain_size|Grain size",
    "number grain_softness|Grain softness",
    "switch grain_monochrome|Monochrome grain",
    "number saturation_mix|Saturation mix",
    "number adaptive_grain|Adaptive grain",
    "number grain_shadow_boost|Shadow boost",
    "number grain_highlight_protect|Highlight protect",
    "number halation_strength|Halation",
    "number vignette_strength|Vignette",
    "number chromatic_aberration|Chromatic aberration",
    "number lens_distortion|Lens distortion",
    "number grain_seed|Seed",
    "select invert_mask|Mask",
    "number mask_blur|Mask blur",
    "number mask_opacity|Mask opacity",
  ],
};

test("the layouts hold the base's controls, names and order for all 16 node types", () => {
  assert.deepEqual(Object.keys(APP_LAYOUTS), Object.keys(BASE_CONTROLS));
  for (const [type, layout] of layouts) {
    assert.deepEqual(controlsOf(layout).map((c) => `${c.kind} ${c.key}|${c.name ?? c.label}`), BASE_CONTROLS[type], type);
  }
});

test("select options are the base's", () => {
  const pairs = (values) => values.map((value) => [value, value]);
  const expected = {
    pipeline: pairs(["Balanced", "USM Only", "Smart Only", "HighPass Only", "Texture + Clarity", "Maximum Stack"]),
    mode_color: [["Luma", "Luma / luminance"], ["RGB", "RGB / color"]],
    highpass_blend: pairs(["Overlay", "SoftLight"]),
    output_channel: pairs(["Red", "Green", "Blue"]),
    adjust_type: pairs(["shadows", "midtones", "highlights"]),
    mode: pairs(["Filmic Soft", "Filmic Strong", "ACES Approx", "Reinhard", "Cineon-ish"]),
    target: pairs(["Master", "Reds", "Yellows", "Greens", "Cyans", "Blues", "Magentas"]),
    curve_mode: pairs(["Linear", "Smooth"]),
    grain_type: pairs(["gaussian", "poisson", "perlin", "uniform", "laplacian"]),
    grain_motion: pairs(["Per frame", "Static"]),
    grain_noise: pairs(["Legacy", "Fast"]),
    invert_mask: [["No", "Normal"], ["Yes", "Inverted"]],
  };
  for (const [type, layout] of layouts) {
    for (const c of controlsOf(layout).filter((item) => item.kind === "select")) {
      assert.deepEqual(c.options, expected[c.key], `${type} ${c.key}`);
    }
  }
});

test("every node spec has a layout with a header and unique sections, all open but Mask", () => {
  const specs = [...between("const NODE_SPECS = {", "\n};").matchAll(/nodeType: "(\w+)"/g)].map((found) => found[1]);
  assert.deepEqual(specs, Object.keys(APP_LAYOUTS));
  const icons = between("const ICONS = {", "\n};");
  for (const [type, layout] of layouts) {
    assert.ok(layout.appName && layout.category, type);
    assert.ok(icons.includes(`  ${layout.icon}: [`), type);
    const ids = layout.sections.map((section) => section.id);
    assert.equal(new Set(ids).size, ids.length, type);
    assert.equal(ids.at(-1), "mask", type);
    for (const section of layout.sections) assert.equal(section.open, section.id !== "mask", `${type} ${section.id}`);
    const keys = controlsOf(layout).map((c) => c.key);
    assert.equal(new Set(keys).size, keys.length, type);
    for (const c of controlsOf(layout).filter((item) => item.kind === "number")) assert.ok(core.numericSpec(SCHEMA, type, c.key));
  }
});

test("each accessible name contains the visible label", () => {
  for (const [type, layout] of layouts) {
    for (const c of controlsOf(layout)) {
      assert.ok(core.accessibleName(c).toLowerCase().includes(c.label.toLowerCase()), `${type} ${c.key}`);
    }
  }
  assert.equal(core.accessibleName({ label: "Radius", name: "Sharpen radius" }), "Sharpen radius");
  assert.equal(core.accessibleName({ label: "Amount", name: "Sharpen" }), "Sharpen amount");
});

test("a switch is a toggle with its state in words, and reports booleans", () => {
  class Element {
    children = [];
    attributes = {};
    listeners = {};
    textContent = "";
    constructor(text) { this.textContent = text ?? ""; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.children.push(node); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
  }
  const createSwitch = new Function("makeEl", "makeButton",
    `${between("function createSwitch(", "// A hex color as text")}\nreturn createSwitch;`,
  )((tag, className, text) => new Element(text), () => new Element());
  const values = [];
  const { wrap, set } = createSwitch("Monochrome", false, (value) => values.push(value), "Monochrome grain");
  const [meta, toggle] = wrap.children[1].children;
  const shown = () => [toggle.attributes["aria-checked"], meta.textContent];
  assert.equal(toggle.attributes.role, "switch");
  assert.equal(toggle.attributes["aria-label"], "Monochrome grain");
  assert.deepEqual(shown(), ["false", "Off"]);
  toggle.listeners.click();
  assert.deepEqual(shown(), ["true", "On"]);
  toggle.listeners.click();
  set(true);
  assert.deepEqual(shown(), ["true", "On"]);
  assert.deepEqual(values, [true, false]);
});

test("one notice at a time, announced inside its own section", () => {
  const element = () => ({ textContent: "", dataset: {}, attributes: {}, setAttribute(n, v) { this.attributes[n] = v; } });
  const board = core.createNoticeBoard();
  const [grain, mask] = [element(), element()];
  board.add("grain", grain);
  board.add("mask", mask);
  assert.deepEqual(grain.attributes, { role: "status", "aria-live": "polite" });
  board.show("grain", "Seed: whole numbers only, kept 12", "error");
  assert.deepEqual([grain.textContent, grain.dataset.tone, mask.textContent], ["Seed: whole numbers only, kept 12", "error", ""]);
  board.show("mask", "Mask blur clamped to 100");
  assert.deepEqual([grain.textContent, mask.textContent, mask.dataset.tone], ["", "Mask blur clamped to 100", "info"]);
  board.clear();
  assert.equal(mask.textContent, "");
  // The status bar no longer carries notices.
  for (const call of app.matchAll(/setStatus\(([^\n]*)/g)) assert.ok(!/notice|clamp|reject/i.test(call[1]), call[1]);
});

test("resolution and empty-state texts", () => {
  const size = (width, height) => ({ width, height });
  assert.equal(core.resolutionLabel("exact", size(1920, 1080), size(1024, 576)), "1920 × 1080 → preview 1024 × 576");
  assert.equal(core.resolutionLabel("cached", size(512, 512), size(512, 512)), "preview 512 × 512");
  assert.equal(core.resolutionLabel("fallback", size(512, 512), size(512, 512)), "preview 512 × 512");
  assert.equal(core.resolutionLabel("none", null, undefined), "No cached frame yet");
  assert.equal(core.emptyState(null).title, "No input connected");
  assert.equal(core.emptyState({ kind: "video", name: "clip.mov" }).title, "Preview not available");
  assert.match(core.emptyState({ kind: "video", name: "clip.mov" }).lead, /^clip\.mov could not be shown/);
  const decoder = core.emptyState({ kind: "cache", origin: { id: 12, title: "Decoder" } });
  assert.deepEqual([decoder.title, decoder.strong], ["Video decoder output", "Decoder (#12)"]);
});

test("text and boundary colors of the design meet WCAG contrast", (context) => {
  const channel = (hex, at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
  const ratio = (a, b) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };
  // [minimum, foreground, backgrounds it is drawn on]
  // The H3 surfaces (M2-07): the window, the cards, the wells, the troughs and the button and key faces. Disabled
  // text is outside the audit (R21). The chips draw on 14% tints of their color; their pairs are in m2_07_conformance.
  const pairs = [
    [4.5, "text", ["base", "group", "well", "trough", "hover", "buttonTop", "buttonBottom", "segmentTop", "segmentBottom",
      "segmentOnBottom", "glassSolid"]],
    [4.5, "label", ["base", "group", "segmentTop", "segmentBottom", "glassSolid"]],
    [4.5, "meta", ["base", "group", "well", "trough"]],
    [4.5, "accentText", ["base", "group", "well", "iconTileBottom"]],
    [4.5, "ok", ["group", "well"]], [4.5, "info", ["group", "well"]], [4.5, "warn", ["group", "well"]],
    [4.5, "invalid", ["group", "well"]],
    [4.5, "primaryText", ["primaryTop", "primaryBottom"]], [4.5, "destructiveText", ["destructiveTop", "destructiveBottom"]],
    [3, "fieldLine", ["group", "well"]], [3, "focusLine", ["well"]],
    [3, "knobBottom", ["switchOff", "primaryTop"]], [3, "knobTop", ["primaryTop"]],
  ];
  for (const [minimum, foreground, backgrounds] of pairs) {
    for (const background of backgrounds) {
      const found = ratio(core.APP_TOKENS[foreground], core.APP_TOKENS[background]);
      context.diagnostic(`${foreground} on ${background}: ${found.toFixed(2)} (>= ${minimum})`);
      assert.ok(found >= minimum, `${foreground} on ${background}: ${found.toFixed(2)}`);
    }
  }
});

test("styles are scoped, use declared tokens and hover only on hover-capable pointers", () => {
  const styles = between("const APP_STYLES = `", "\n`;").split("\n").slice(1);
  const names = Object.keys(core.APP_TOKENS).map((name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
  let hover = false;
  for (const line of styles) {
    if (line.startsWith("@media")) { hover = line.includes("(hover:hover)"); continue; }
    if (line === "}") { hover = false; continue; }
    assert.ok(line.startsWith(".ppx-overlay"), line);
    if (line.includes(":hover")) assert.ok(hover, line);
    for (const [, name] of line.matchAll(/var\(--ppx-([\w-]+)\)/g)) assert.ok(names.includes(name), name);
  }
  assert.ok(app.includes("overscroll-behavior:contain") && app.includes("prefers-reduced-motion:reduce"));
});

test("the APP shows no upstream name, old class prefix or external URL", async () => {
  assert.match(app, /parity\.setAttribute\("aria-label", `\$\{parity\.textContent\}: \$\{BADGE_TITLES\[kind\]\}`\)/);
  const files = (await readdir(web, { recursive: true })).filter((name) => /\.(js|css|html)$/.test(name));
  for (const name of files) {
    const text = await read(name.replaceAll("\\", "/"));
    if (UPSTREAM) assert.ok(!UPSTREAM.test(text), `${name}: an upstream name, or an old class prefix`);
    assert.ok(!/https?:\/\/|url\(|@import\s+["']/.test(text), `${name}: external asset`);
  }
});
