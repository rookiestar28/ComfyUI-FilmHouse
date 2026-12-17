// M1-04: what the APP says about a missing preset, and the node titles Python's message uses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { SCHEMA } from "./app_stand_in.mjs";

const read = (name) => readFile(new URL(`../../${name}`, import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(await read("web/filmhouse_ui_core.js"))}`);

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

// Python's messages take the same titles from the schema (M4-01).
test("the APP names each node type by the schema's title", () => {
  for (const type of Object.keys(SCHEMA.types)) assert.equal(core.appLayout(SCHEMA, type).appName, SCHEMA.types[type].title);
});

// The notice sits in the first section, so that section has to be open when the APP opens.
test("every layout opens its first section", () => {
  for (const type of Object.keys(SCHEMA.types)) assert.equal(core.appLayout(SCHEMA, type).sections[0].open, true, type);
});
