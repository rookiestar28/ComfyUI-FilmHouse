// Helpers of web/filmhouse_ui_core.js. The module is loaded from a data: URL, so the run does not depend
// on Node detecting an ES module in a `.js` file, and no package.json is needed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { SCHEMA } from "./app_stand_in.mjs";

const source = await readFile(new URL("../../web/filmhouse_ui_core.js", import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);

const radius = core.numericSpec(SCHEMA, "sharpness", "sharpen_radius"); // 0 - 50, step 0.1
const seed = core.numericSpec(SCHEMA, "color_fx_film_grain", "grain_seed"); // 0 - 999999, integer
const exposure = core.numericSpec(SCHEMA, "color_fx_dctl_tone_mapper", "exposure"); // -5 - 5

test("the module has no imports", () => {
  assert.doesNotMatch(source, /^\s*import[\s({]/m);
});

test("parse accepts decimals with . or , and a sign", () => {
  for (const [text, value] of [["1,5", 1.5], ["-0.25", -0.25], [" 3 ", 3], ["+2", 2], [".5", 0.5], ["4.", 4]]) {
    assert.deepEqual(core.parseNumericInput(text, exposure), { ok: true, value, clamped: false }, text);
  }
  assert.equal(core.parseNumericInput("−2", exposure).value, -2); // the range label's minus sign
});

test("parse rejects what is not a plain decimal", () => {
  for (const text of ["", "  ", "abc", "1e3", "Infinity", "NaN", "0x10", "1,234.5", "1 2", "--1", ".", "9".repeat(400)]) {
    assert.deepEqual(core.parseNumericInput(text, exposure), { ok: false, reason: "invalid" }, text);
  }
});

test("parse clamps and says so", () => {
  assert.deepEqual(core.parseNumericInput("80", radius), { ok: true, value: 50, clamped: true });
  assert.deepEqual(core.parseNumericInput("-9", exposure), { ok: true, value: -5, clamped: true });
  assert.deepEqual(core.parseNumericInput("50", radius), { ok: true, value: 50, clamped: false });
  assert.ok(Object.is(core.parseNumericInput("-0", radius).value, 0));
});

test("an integer field accepts whole numbers only", () => {
  assert.deepEqual(core.parseNumericInput("3.7", seed), { ok: false, reason: "integer" });
  assert.deepEqual(core.parseNumericInput("3.0", seed), { ok: true, value: 3, clamped: false });
  assert.equal(core.parseNumericInput("1000000", seed).value, 999999);
});

test("values are not snapped to the step", () => {
  assert.equal(core.parseNumericInput("1.234567", radius).value, 1.234567);
});

test("leaving a field that still shows its value changes nothing", () => {
  // A stored non-integer seed stays as stored, without an error.
  assert.deepEqual(core.resolveEdit("3.7", seed, 3.7), { action: "unchanged", value: 3.7, clamped: false });
  assert.deepEqual(core.resolveEdit("1,50", radius, 1.5), { action: "unchanged", value: 1.5, clamped: false });
  assert.deepEqual(core.resolveEdit("2", radius, 1.5), { action: "commit", value: 2, clamped: false });
  assert.deepEqual(core.resolveEdit("80", radius, 50), { action: "unchanged", value: 50, clamped: true });
  assert.deepEqual(core.resolveEdit("abc", radius, 1.5), { action: "invalid", value: 1.5, clamped: false });
  assert.deepEqual(core.resolveEdit("1.5", seed, 12), { action: "integer", value: 12, clamped: false });
});

test("arrows step by step, Shift by ten, clamped, without float residue", () => {
  assert.equal(core.stepValue(1.4, radius, 1), 1.5);
  assert.equal(core.stepValue(1.4, radius, -1, 10), 0.4);
  assert.equal(core.stepValue(0.4, radius, -1, 10), 0);
  assert.equal(core.stepValue(49.95, radius, 1), 50);
  assert.equal(core.stepValue(1.234, radius, 1), 1.334);
  let value = 0.3;
  for (let i = 0; i < 3; i++) value = core.stepValue(value, radius, -1);
  assert.equal(value, 0);
  assert.equal(core.stepValue(3.7, seed, 1), 4); // the render uses trunc(3.7) = 3
  assert.equal(core.stepValue(3.7, seed, -1), 2);
});

test("display is the shortest exact decimal form, never an exponent", () => {
  assert.equal(core.formatNumeric(0.1 + 0.2), "0.30000000000000004");
  assert.equal(core.formatNumeric(0.3), "0.3");
  assert.equal(core.formatNumeric(50), "50");
  assert.equal(core.formatNumeric(1e-7), "0.0000001");
  assert.equal(core.formatNumeric(-2.5e-8), "-0.000000025");
  assert.equal(core.formatNumeric(1e21), "1000000000000000000000");
});

test("range labels", () => {
  assert.equal(core.rangeLabel(radius), "0 – 50");
  assert.equal(core.rangeLabel(exposure), "−5 – 5");
  assert.equal(core.rangeLabel(seed), "0 – 999999 · int");
});

test("clamp and reject notices name the field and the value", () => {
  assert.equal(core.clampNotice("Sharpen radius", 50), "Sharpen radius clamped to 50");
  assert.equal(core.rejectNotice("Seed", "integer", 12), "Seed: whole numbers only, kept 12");
  assert.equal(core.rejectNotice("Blur", "invalid", 1.5), "Blur: not a number, kept 1.5");
});

test("keys shared between node types keep their own range", () => {
  assert.equal(core.numericSpec(SCHEMA, "color_fx_css_filters", "contrast").max, 300);
  assert.equal(core.numericSpec(SCHEMA, "color_fx_dctl_tone_mapper", "contrast").max, 3);
  assert.equal(core.numericSpec(SCHEMA, "color_fx_hsl", "saturation").min, -100);
  assert.equal(core.numericSpec(SCHEMA, "color_fx_dctl_tone_mapper", "saturation").min, 0);
  assert.equal(core.normalizeSettings({}, "color_fx_css_filters", SCHEMA).contrast, 100);
  assert.throws(() => core.numericSpec(SCHEMA, "color_fx_curves", "contrast"), /No numeric spec/);
});

test("grain motion defaults to Per frame and keeps only the known choices", () => {
  const motion = (raw) => core.normalizeSettings(raw, "color_fx_film_grain", SCHEMA).grain_motion;
  assert.equal(motion({}), "Per frame");
  assert.equal(motion({ grain_motion: "Static" }), "Static");
  assert.equal(motion({ grain_motion: "sometimes" }), "Per frame");
});

test("the preview's grain has a mean of zero for every type", () => {
  for (const type of SCHEMA.types.color_fx_film_grain.fields.find((f) => f.key === "grain_type").choices) {
    let sum = 0;
    for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) sum += core.filmPreviewNoise(x, y, 0, 7, type);
    assert.ok(Math.abs(sum / 40000) < 0.03, `${type} mean ${sum / 40000}`);
  }
});

test("the preview's uniform and laplacian grain are centred, as strong as its gaussian and shaped like their names", () => {
  const stats = (type) => {
    const values = [];
    for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) values.push(core.filmPreviewNoise(x, y, 0, 7, type));
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    const moment = (p) => values.reduce((sum, v) => sum + (v - mean) ** p, 0) / values.length;
    return { mean, deviation: Math.sqrt(moment(2)), kurtosis: moment(4) / moment(2) ** 2 - 3, finite: values.every(Number.isFinite) };
  };
  const reference = stats("gaussian").deviation;
  for (const [type, kurtosis] of [["uniform", -1.2], ["laplacian", 3]]) {
    const s = stats(type);
    assert.ok(s.finite && Math.abs(s.mean) < 0.02, `${type} mean ${s.mean}`);
    assert.ok(Math.abs(s.deviation - reference) < 0.02, `${type} deviation ${s.deviation}`);
    assert.ok(Math.abs(s.kurtosis - kurtosis) < 0.4, `${type} kurtosis ${s.kurtosis}`);
  }
});
