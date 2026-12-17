// M3-01: web/filmhouse_preview_core.js, the preview math on plain {data, width, height} objects. Node has
// no DOM and no ImageData, so these also show that neither module needs one.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadModules, SCHEMA } from "./app_stand_in.mjs";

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
  assert.deepEqual(await specifiers("filmhouse_ui_core.js"), []);
  assert.deepEqual(await specifiers("filmhouse_preview_core.js"), ["./filmhouse_ui_core.js"]);
});

test("a preview is new pixels of the same size; the input stays and alpha passes through", () => {
  for (const type of Object.keys(SCHEMA.types)) {
    const input = image();
    const got = preview.applyPreviewEffect(input, null, {}, type, { schema: SCHEMA });
    assert.deepEqual([got.width, got.height, got.data.length], [4, 2, 32], type);
    assert.notEqual(got.data, input.data);
    assert.deepEqual(input.data, image().data, `${type} changed its input`);
    assert.deepEqual(got.data.filter((_, i) => i % 4 === 3), input.data.filter((_, i) => i % 4 === 3), type);
  }
});

// One row of gray pixels through a node type, as its red channel.
const through = (values, settings, nodeType, mask = null) => {
  const data = Uint8ClampedArray.from(values.flatMap((v) => [v, v, v, 255]));
  const got = preview.applyPreviewEffect({ data, width: values.length, height: 1 }, mask, settings, nodeType, { schema: SCHEMA }).data;
  return values.map((_, i) => got[i * 4]);
};
const curve = (points, mode) => ({ all_curves_json: JSON.stringify({ rgb: points }), curve_mode: mode });

test("curves: the identity keeps a value, a falling curve inverts it", () => {
  assert.deepEqual(through([0, 128, 255], {}, "color_fx_curves"), [0, 128, 255]);
  assert.deepEqual(through([0, 128, 255], curve([[0, 1], [1, 0]], "Linear"), "color_fx_curves"), [255, 127, 0]);
});

test("a linear curve follows every point and holds its ends", () => {
  const points = [[0.2, 0.1], [0.4, 0.8], [0.8, 0.3]];
  const at = (x) => Math.round((through([Math.round(x * 255)], curve(points, "Linear"), "color_fx_curves")[0] / 255) * 100) / 100;
  assert.deepEqual([at(0), at(0.2), at(0.4), at(0.6), at(0.8), at(1)], [0.1, 0.1, 0.8, 0.55, 0.3, 0.3]);
});

test("a mask mixes effect and base; invert and opacity apply", () => {
  // Inversion turns 0 into 255, so the mask's share of the effect is visible.
  const mix = (settings) => through([0, 0], { all_curves_json: JSON.stringify({ rgb: [[0, 1], [1, 0]] }), curve_mode: "Linear", ...settings }, "color_fx_curves", Float32Array.of(0, 1));
  assert.deepEqual(mix({ invert_mask: "No", mask_opacity: 1 }), [0, 255]);
  assert.deepEqual(mix({ invert_mask: "Yes", mask_opacity: 1 }), [255, 0]);
  assert.deepEqual(mix({ invert_mask: "No", mask_opacity: 0.5 }), [0, 128]);
});

test("reflect padding mirrors without repeating the edge, for any pad size", () => {
  const at = (n) => [-5, -2, -1, 0, n - 1, n, n + 1].map((i) => preview.reflectIndex(i, n));
  assert.deepEqual(at(4), [1, 2, 1, 0, 3, 2, 1]);
  assert.deepEqual(at(2), [1, 0, 1, 0, 1, 0, 1]);
  assert.deepEqual(at(1), [0, 0, 0, 0, 0, 0, 0]);
});

test("a box mean of an odd size, and a Gaussian blur, on hand-computed rows", () => {
  const row = Float32Array.of(3, 0, 0, 6);
  // Reflected: 0 | 3 0 0 6 | 0
  assert.deepEqual(Array.from(preview.boxMean(row, 4, 1, 3)), [1, 1, 2, 2]);
  const flat = new Float32Array(20).fill(9);
  for (const radius of [0, 1, 40]) {
    assert.ok(preview.gaussianBlur(flat, 5, 4, radius).every((v) => Math.abs(v - 9) < 1e-5), `radius ${radius}`);
  }
  assert.equal(preview.gaussianBlur(flat, 5, 4, 0), flat);
});

test("half size averages each block, and the mask with it", () => {
  const data = Uint8ClampedArray.from([0, 10, 20, 30].flatMap((v) => [v, v, v, 255]));
  const { image, mask } = preview.halvePreview({ data, width: 2, height: 2 }, Float32Array.of(0, 1, 1, 0));
  assert.deepEqual([image.width, image.height, Array.from(image.data), Array.from(mask)], [1, 1, [15, 15, 15, 255], [0.5]]);
  const odd = preview.halvePreview({ data: data.subarray(0, 12), width: 3, height: 1 }, null);
  assert.deepEqual([odd.image.width, odd.image.height, odd.image.data[0], odd.image.data[4], odd.mask], [2, 1, 0, 15, null]);
});
