// M2-07: the H3 design's token table, the layout rules as pure functions, and the spec table that drives the host
// conformance run (tests/m2_07_conformance.mjs). No browser here.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { SCHEMA, loadModules } from "./app_stand_in.mjs";

const { core } = await loadModules();
const spec = JSON.parse(await readFile(new URL("../m2_07_design_spec.json", import.meta.url), "utf8"));
const app = await readFile(new URL("../../web/orion4d_fxmax.js", import.meta.url), "utf8");

test("APP_TOKENS is the spec table's token table, name for name", () => {
  assert.deepEqual({ ...core.APP_TOKENS }, spec.tokens);
});

test("every token a role names exists, and every role says which board it comes from", () => {
  const names = new Set(Object.keys(spec.tokens));
  const walk = (value, where) => {
    if (typeof value === "string") {
      for (const [, name] of value.matchAll(/token:(\w+)/g)) assert.ok(names.has(name), `${where}: token ${name}`);
    } else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) walk(inner, `${where}.${key}`);
    }
  };
  walk(spec.roles, "roles");
  walk(spec.glass, "glass");
  for (const [role, entry] of Object.entries(spec.roles)) {
    assert.ok(entry.board_source?.length, `${role}: board_source`);
    assert.ok(entry.board_source.every((board) => board in spec.boards), `${role}: a known board`);
  }
});

test("no rule colors anything outside the token table, but the scrim and the window's drop shadow", () => {
  const styles = app.slice(app.indexOf("const APP_STYLES = `"), app.indexOf("\n`;", app.indexOf("const APP_STYLES = `")));
  // The scroll mask takes only the alpha of its black; it paints nothing.
  const stripped = styles.replace("background:rgba(0,0,0,.62)", "").replace("box-shadow:0 22px 80px rgba(0,0,0,.55)", "")
    .replaceAll("linear-gradient(#000 calc(100% - 28px),transparent)", "");
  assert.deepEqual(stripped.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) ?? [], []);
});

test("R7: a choice of three or fewer is segmented, more is a list, a boolean is a switch", () => {
  const counts = {};
  for (const type of Object.keys(SCHEMA.types)) {
    for (const section of core.appLayout(SCHEMA, type).sections) {
      for (const item of section.controls) counts[core.controlKind(item)] = (counts[core.controlKind(item)] ?? 0) + 1;
    }
  }
  assert.deepEqual(counts, { segmented: 28, list: 4, switch: 7, number: 121, color: 1, curves: 1 });
  const choice = (n) => ({ kind: "select", options: Array.from({ length: n }, (_, i) => [i, i]) });
  assert.deepEqual([3, 4].map((n) => core.controlKind(choice(n))), ["segmented", "list"]);
});

test("R4: the origin and the count of the presets", () => {
  const sources = { A: { source: "bundled" }, B: { source: "user" }, C: { source: "package" } };
  const names = ["A", "B", "C", "D", "E"];
  assert.equal(core.presetOrigin(sources, names, "A"), "Bundled · 5 presets");
  assert.equal(core.presetOrigin(sources, names, "B"), "User · 5 presets");
  assert.equal(core.presetOrigin(sources, names, "C"), "User · 5 presets");
  assert.equal(core.presetOrigin(sources, ["A"], "A"), "Bundled · 1 preset");
  assert.equal(core.presetOrigin(null, names, "A"), "5 presets");
});

test("R5: a section is changed when any of its keys differs from the stored preset", () => {
  const stored = { a: 1, b: "Luma", c: '{"rgb":[[0,0],[1,1]]}' };
  assert.deepEqual(core.changedKeys({ ...stored }, stored, ["a", "b", "c"]), []);
  assert.deepEqual(core.changedKeys({ ...stored, b: "RGB" }, stored, ["a", "b"]), ["b"]);
  assert.deepEqual(core.changedKeys({ ...stored, a: 2 }, stored, ["b", "c"]), []);
  assert.deepEqual(core.changedKeys({ a: 9 }, null, ["a"]), []);
});

test("R6: closed sections share a card, an open one is its own; the meta of a row", () => {
  assert.deepEqual(core.sectionRuns([true, true]), ["open", "open"]);
  assert.deepEqual(core.sectionRuns([false, false, false]), ["first", "mid", "last"]);
  assert.deepEqual(core.sectionRuns([false, true, false]), ["only", "open", "only"]);
  assert.deepEqual(core.sectionRuns([true, false, false, true, false]), ["open", "first", "last", "open", "only"]);
  const one = { id: "seed", controls: [{ label: "Seed" }] };
  const mask = { id: "mask", controls: [{ label: "Mask" }, { label: "Blur" }, { label: "Opacity" }] };
  assert.equal(core.sectionMeta(one, false), "1 setting");
  assert.equal(core.sectionMeta(mask, true), "3 settings");
  assert.equal(core.sectionMeta(mask, false), "Mask, blur, opacity");
});

test("R24: one color for a whole preview chip", () => {
  const tone = core.chipTone;
  assert.deepEqual(["Exact 1:2", "Exact · full resolution", "Exact"].map((label) => tone(label)), ["ok", "ok", "ok"]);
  assert.equal(tone("Approximate"), "warn");
  assert.equal(tone("Approximate", "Run once for exact preview"), "warn");
  for (const reason of ["Run once for exact preview", "Run again for exact preview", "The loader changes this frame",
    "No longer stored", "Server busy", "Too large for full-resolution view", "Full resolution no longer stored"]) {
    assert.equal(tone("Fast", reason), "info", reason);
  }
  for (const reason of ["Exact preview failed", "Full-resolution view failed", "Unknown node type."]) {
    assert.equal(tone("Fast", reason), "invalid", reason);
    assert.equal(tone("Approximate", reason), "invalid", reason);
  }
  assert.equal(tone("Fast"), "info");
  // R36: the label decides for every reason that is not a failure, so a busy server does not turn the Exact or Approximate chip blue.
  assert.equal(tone("Exact · full resolution", "Server busy"), "ok");
  assert.equal(tone("Exact 1:2", "Server busy"), "ok");
  assert.equal(tone("Approximate", "Server busy"), "warn");
});
