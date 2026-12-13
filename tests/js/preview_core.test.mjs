// M3-01: web/fxmax_preview_core.js, the preview math on plain {data, width, height} objects. Node has
// no DOM and no ImageData, so these also show that neither module needs one.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadModules } from "./app_stand_in.mjs";

const NEEDS_NOTHING = ["app", "api", "document", "window", "ImageData"];
const before = NEEDS_NOTHING.filter((name) => name in globalThis);
const names = new Set(Object.keys(globalThis));
const { core, preview, read } = await loadModules();

// 4 x 2 pixels: a ramp with an alpha that varies.
const image = () => ({
  data: Uint8ClampedArray.from({ length: 32 }, (_, i) => (i % 4 === 3 ? 200 + i : (i * 37) % 256)),
  width: 4,
  height: 2,
});

test("the backend also loads each module on its own: no ComfyUI import, no DOM, no side effect", async () => {
  assert.deepEqual(before, []);
  assert.deepEqual(Object.keys(globalThis).filter((name) => !names.has(name)), []);
  const specifiers = async (file) => [...(await read(file)).matchAll(/^import\s[\s\S]*?from\s+"([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(await specifiers("fxmax_ui_core.js"), []);
  assert.deepEqual(await specifiers("fxmax_preview_core.js"), ["./fxmax_ui_core.js"]);
});

test("a preview is new pixels of the same size; the input stays and alpha passes through", () => {
  for (const type of Object.keys(core.DEFAULT_SETTINGS_BY_TYPE)) {
    const input = image();
    const got = preview.applyPreviewEffect(input, null, {}, type);
    assert.deepEqual([got.width, got.height, got.data.length], [4, 2, 32], type);
    assert.notEqual(got.data, input.data);
    assert.deepEqual(input.data, image().data, `${type} changed its input`);
    assert.deepEqual(got.data.filter((_, i) => i % 4 === 3), input.data.filter((_, i) => i % 4 === 3), type);
  }
});

test("curves: the identity keeps a value, a falling curve inverts it", () => {
  const identity = preview.buildCurvesApplier("");
  assert.deepEqual(identity(0, 128, 255).map(Math.round), [0, 128, 255]);
  const inverted = preview.buildCurvesApplier(JSON.stringify({ rgb: [[0, 1], [1, 0]] }), "Linear");
  assert.deepEqual(inverted(0, 128, 255).map(Math.round), [255, 127, 0]);
});

test("a mask mixes effect and base; invert and opacity apply", () => {
  const base = Float32Array.of(0, 0, 0, 0, 0, 0);
  const effect = Float32Array.of(100, 100, 100, 100, 100, 100);
  const mask = Float32Array.of(0, 1);
  const mix = (settings) => Array.from(preview.applyMask(base, effect, mask, settings, 2, 1));
  assert.deepEqual(mix({ invert_mask: "No", mask_opacity: 1 }), [0, 0, 0, 100, 100, 100]);
  assert.deepEqual(mix({ invert_mask: "Yes", mask_opacity: 1 }), [100, 100, 100, 0, 0, 0]);
  assert.deepEqual(mix({ invert_mask: "No", mask_opacity: 0.5 }), [0, 0, 0, 50, 50, 50]);
  assert.equal(preview.applyMask(base, effect, null, {}, 2, 1), effect);
});

test("a box blur keeps a flat image, and radius 0 copies", () => {
  const flat = new Float32Array(27).fill(9);
  assert.deepEqual(preview.boxBlurRGB(flat, 3, 3, 2), flat);
  const ramp = Float32Array.from({ length: 27 }, (_, i) => i);
  const copy = preview.boxBlurRGB(ramp, 3, 3, 0);
  assert.deepEqual(copy, ramp);
  assert.notEqual(copy, ramp);
});
