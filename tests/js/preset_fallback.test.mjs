// M1-04: what the APP says about a missing preset, and the node titles Python's message uses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (name) => readFile(new URL(`../../${name}`, import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(await read("web/fxmax_ui_core.js"))}`);

test("the notice names the missing preset and its substitute", () => {
  assert.equal(
    core.presetFallbackNotice("Mine", "Natural Clarity"),
    "Preset \u201cMine\u201d was not found. Showing \u201cNatural Clarity\u201d instead.",
  );
});

test("no notice when nothing was replaced", () => {
  for (const [missing, substituted] of [["", "A"], ["A", ""], ["A", "A"], [undefined, undefined]]) {
    assert.equal(core.presetFallbackNotice(missing, substituted), "");
  }
});

test("Python names each node type as the APP does", async () => {
  const table = (await read("Orion4D_FXMax.py")).match(/^NODE_TITLES = \{$([\s\S]*?)^\}/m)[1];
  const python = Object.fromEntries([...table.matchAll(/"([^"]+)": "([^"]+)"/g)].map((row) => [row[1], row[2]]));
  const app = Object.fromEntries(Object.entries(core.APP_LAYOUTS).map(([type, layout]) => [type, layout.appName]));
  assert.deepEqual(python, app);
});

// The notice sits in the first section, so that section has to be open when the APP opens.
test("every layout opens its first section", () => {
  for (const [type, layout] of Object.entries(core.APP_LAYOUTS)) assert.equal(layout.sections[0].open, true, type);
});
