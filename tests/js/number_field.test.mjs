// createNumberField of web/orion4d_fxmax.js against a minimal fake DOM. The APP file imports the
// ComfyUI frontend, so the function's own source is cut out of it and evaluated with the real
// helpers of fxmax_ui_core.js. Layout, focus and the browser's own events are the host checklist's.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { SCHEMA } from "./app_stand_in.mjs";

const read = (name) => readFile(new URL(`../../web/${name}`, import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(await read("fxmax_ui_core.js"))}`);
const app = await read("orion4d_fxmax.js");
const body = app.slice(app.indexOf("function createNumberField("), app.indexOf("function createSelect("));

class Element {
  attributes = {};
  listeners = {};
  value = "";
  append() {}
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, listener) { this.listeners[type] = listener; }
}

const createNumberField = new Function(
  "makeEl", "document", "formatNumeric", "rangeLabel", "resolveEdit", "stepValue", "clampNotice", "rejectNotice",
  `${body}\nreturn createNumberField;`,
)(() => new Element(), { createElement: () => new Element() }, core.formatNumeric, core.rangeLabel,
  core.resolveEdit, core.stepValue, core.clampNotice, core.rejectNotice);

function mount(value, nodeType = "sharpnessmax", key = "sharpen_radius", names = {}) {
  const commits = [];
  const notices = [];
  const tones = [];
  const field = createNumberField("Radius", key, core.numericSpec(SCHEMA, nodeType, key), value, {
    onCommit: (next, notice) => commits.push([next, notice]),
    onNotice: (notice, tone) => { notices.push(notice); tones.push(tone); },
    ...names,
  });
  const type = (text) => { field.input.value = text; field.input.listeners.input(); };
  const press = (keyName, modifiers = {}) => {
    const event = { key: keyName, prevented: false, stopped: false, ...modifiers,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
    field.input.listeners.keydown(event);
    return event;
  };
  const blur = () => field.input.listeners.blur();
  const invalid = () => field.input.attributes["aria-invalid"] === "true";
  return { field, commits, notices, tones, type, press, blur, invalid };
}

test("the field is a labelled decimal text input", () => {
  const { field } = mount(1.4);
  assert.equal(field.input.type, "text");
  assert.equal(field.input.inputMode, "decimal");
  assert.equal(field.input.attributes["aria-label"], "Radius");
  assert.equal(field.input.attributes["aria-describedby"], "ppx-range-sharpen_radius");
  assert.equal(field.input.value, "1.4");
});

test("a shortened label keeps the full name for assistive technology and notices", () => {
  const { field, notices, tones, type, press } = mount(50, "sharpnessmax", "sharpen_radius",
    { name: "Sharpen radius", ariaLabel: "Sharpen radius" });
  assert.equal(field.input.attributes["aria-label"], "Sharpen radius");
  type("80");
  press("Enter");
  type("x");
  press("Enter");
  assert.deepEqual(notices, ["Sharpen radius clamped to 50", "Sharpen radius: not a number, kept 50"]);
  assert.deepEqual(tones, ["info", "error"]);
});

test("Enter applies once and the following blur does nothing", () => {
  const { field, commits, type, press, blur } = mount(1.4);
  type("2,5");
  assert.ok(field.isEditing());
  const enter = press("Enter");
  assert.ok(enter.prevented && enter.stopped);
  blur();
  assert.deepEqual(commits, [[2.5, ""]]);
  assert.equal(field.input.value, "2.5");
  assert.ok(!field.isEditing());
});

test("leaving the field applies; leaving it untouched applies nothing", () => {
  const { commits, notices, type, blur } = mount(1.4);
  blur();
  type("1.40");
  blur();
  assert.deepEqual(commits, []);
  type("3");
  blur();
  assert.deepEqual(commits, [[3, ""]]);
  assert.deepEqual(notices, []);
});

test("out of range is clamped and said, also when nothing changes", () => {
  const { field, commits, notices, type, press } = mount(1.4);
  type("80");
  press("Enter");
  assert.deepEqual(commits, [[50, "Radius clamped to 50"]]);
  type("90");
  press("Enter");
  assert.equal(commits.length, 1);
  assert.deepEqual(notices, ["Radius clamped to 50"]);
  assert.equal(field.input.value, "50");
});

test("invalid text shows the error state; leaving restores the value", () => {
  const { field, commits, notices, type, press, blur, invalid } = mount(1.4);
  type("abc");
  press("Enter");
  assert.ok(invalid());
  assert.ok(field.isEditing(), "a preview refresh must leave the rejected text alone");
  assert.equal(field.input.value, "abc");
  blur();
  assert.ok(!invalid());
  assert.equal(field.input.value, "1.4");
  assert.deepEqual(commits, []);
  assert.equal(notices.at(-1), "Radius: not a number, kept 1.4");
});

test("typing clears the error state", () => {
  const { type, press, invalid } = mount(1.4);
  type("x");
  press("Enter");
  type("2");
  assert.ok(!invalid());
});

test("Escape restores the last applied value", () => {
  const { field, commits, type, press, blur } = mount(1.4);
  type("9");
  press("Escape");
  blur();
  assert.equal(field.input.value, "1.4");
  assert.deepEqual(commits, []);
});

test("arrows step and apply, Shift by ten", () => {
  const { commits, type, press } = mount(1.4);
  press("ArrowUp");
  press("ArrowDown", { shiftKey: true });
  type("10");
  press("ArrowUp");
  type("80");
  press("ArrowUp");
  assert.deepEqual(commits.map(([value]) => value), [1.5, 0.5, 10.1, 50]);
  assert.equal(commits.at(-1)[1], "Radius clamped to 50");
});

test("other keys and shortcuts are left to the browser and ComfyUI", () => {
  const { commits, press } = mount(1.4);
  for (const event of [press("a"), press("Tab"), press("Enter", { ctrlKey: true }), press("ArrowUp", { altKey: true }),
    press("Enter", { isComposing: true })]) {
    assert.ok(!event.prevented && !event.stopped, event.key);
  }
  assert.deepEqual(commits, []);
});

test("a refresh shows the loaded value and clears an edit", () => {
  const { field, commits, type, blur, invalid, press } = mount(1.4);
  type("abc");
  press("Enter");
  field.show(7);
  assert.ok(!invalid() && !field.isEditing());
  assert.equal(field.input.value, "7");
  blur();
  assert.deepEqual(commits, []);
});

test("a stored non-integer seed is shown as stored", () => {
  const { field, commits, notices, press, blur } = mount(3.7, "color_fx_film_grain", "grain_seed");
  assert.equal(field.input.value, "3.7");
  press("Enter");
  blur();
  assert.deepEqual([commits, notices], [[], []]);
  press("ArrowUp");
  assert.deepEqual(commits, [[4, ""]]);
});
