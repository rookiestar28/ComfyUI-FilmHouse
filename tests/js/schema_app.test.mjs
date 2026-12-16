// M4-01: the APP takes every setting from the server's schema. Without it there are no controls and no
// made-up settings; the node's own preset sync needs none.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, settle } from "./app_stand_in.mjs";

const { open } = await loadApp();

const failure = { ok: false, status: 500, statusText: "Server Error", json: async () => ({}), text: async () => "boom" };
const schemaRequests = (app) => app.requests.filter((r) => r.includes("/schema")).length;
const embedded = (app) => JSON.parse(app.node.widgets[1].value);

// A schema route that fails `times` times and then answers.
const failing = (times, reply = failure) => {
  let left = times;
  return () => (left-- > 0 ? reply : undefined);
};

test("a failed schema request shows why, with no controls; the next open asks again, once", async () => {
  const app = await open("Orion4D_FXMax_Clarity", { schemaReply: failing(1) });
  assert.equal(app.overlay.one("ppx-empty").getAttribute("role"), "alert");
  assert.match(app.overlay.one("ppx-empty-text").textContent, /settings definitions: .*boom/);
  assert.equal(app.overlay.one("ppx-sidebar"), undefined);
  assert.equal(app.requests.length, 1, "nothing else is asked without the schema");
  assert.equal(app.node.widgets[1].value, "");

  await app.openApp(app.node);
  await settle();
  assert.equal(app.body.all("ppx-overlay").length, 1);
  assert.equal(app.body.one("ppx-title").textContent, "Clarity");
  assert.equal(schemaRequests(app), 2);

  await app.openApp(app.node);
  await settle();
  assert.equal(schemaRequests(app), 2, "one successful request per page load");
});

test("the error window closes", async () => {
  const app = await open("Orion4D_FXMax_Clarity", { schemaReply: failing(1) });
  app.overlay.all("ppx-secondary")[0].click();
  assert.equal(app.body.one("ppx-overlay"), undefined);
});

test("a reply that is not a schema is a failure too", async () => {
  const reply = { ok: true, status: 200, json: async () => ({ success: true }), text: async () => '{"success":true}' };
  const app = await open("Orion4D_FXMax_Clarity", { schemaReply: failing(1, reply) });
  assert.match(app.overlay.one("ppx-empty-text").textContent, /not a settings schema/);
  assert.equal(app.overlay.one("ppx-sidebar"), undefined);
});

test("a preset picked on the node is embedded as the server sent it, without the schema", async () => {
  const settings = { clarity_radius: 31, clarity_strength: 0.5 };
  const app = await open("Orion4D_FXMax_Clarity", { schemaReply: failing(Infinity), settings });
  await app.syncFromPreset(app.node, { nodeType: "clarity" }, "Soft Portrait");
  assert.deepEqual(embedded(app), { version: 6, node_type: "clarity", preset: "Soft Portrait", settings });
  assert.equal(schemaRequests(app), 1);
});

test("what the APP writes holds the node type's keys and no other", async () => {
  const raw = JSON.stringify({ preset: "Soft Portrait", settings: { sepia: 40, clarity_radius: 9, unknown: 1 } });
  const app = await open("Orion4D_FXMax_CSSFilters", { raw });
  assert.equal(app.node.widgets[1].value, raw, "opening writes nothing");
  const mask = [...app.overlay.walk()].find((el) => el.getAttribute("aria-label") === "Mask");
  mask.all("ppx-key")[1].click(); // Normal / Inverted: the value is "Yes"
  assert.deepEqual(Object.keys(embedded(app).settings), [
    "blur", "brightness", "contrast", "saturate", "grayscale", "sepia", "hue_rotate", "invert",
    "mask_blur", "mask_opacity", "invert_mask",
  ]);
  assert.equal(embedded(app).settings.sepia, 40);
});

// Curves stored short of the edges render as stored; only the channel the user edits gets end points.
test("the curve editor adds end points to the edited channel only", async () => {
  const short = [[0.2, 0.1], [0.8, 0.9]];
  const stored = JSON.stringify({ rgb: short, r: short, g: short, b: short });
  const raw = JSON.stringify({ preset: "Soft Portrait", settings: { all_curves_json: stored } });
  const app = await open("Orion4D_FXMax_Curves", { raw });
  const curves = () => JSON.parse(embedded(app).settings.all_curves_json);
  const channel = [...app.overlay.walk()].find((el) => el.getAttribute("aria-label") === "Curve channel");
  const [resetChannel] = app.overlay.one("ppx-curves-reset").children;

  const mask = [...app.overlay.walk()].find((el) => el.getAttribute("aria-label") === "Mask");
  mask.all("ppx-key")[1].click();
  assert.deepEqual(curves(), JSON.parse(stored), "another control leaves the curves as they are");

  channel.value = "r";
  channel.fire("change");
  resetChannel.click();
  assert.deepEqual(curves(), { rgb: short, r: [[0, 0], [1, 1]], g: short, b: short });
});
