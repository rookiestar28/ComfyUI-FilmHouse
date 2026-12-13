// M2-02: the APP shows where a preset comes from, and deletes only the user's.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, settle } from "./app_stand_in.mjs";

const { core, open } = await loadApp();

const drain = async () => { for (let i = 0; i < 20; i += 1) await settle(); };
const NAME = "Soft Portrait";
const select = (overlay) => [...overlay.walk()].find((el) => el.attributes.id === "ppx-preset-select" || el.id === "ppx-preset-select");
const deleteButton = (overlay) => overlay.all("ppx-secondary")[2];

test("a preset of the user's carries a mark, a built-in one none", () => {
  assert.equal(core.presetLabel("A", { source: "user", overrides_bundled: false }), "A (user)");
  assert.equal(core.presetLabel("A", { source: "user", overrides_bundled: true }), "A (user override)");
  for (const info of [undefined, { source: "bundled" }, { source: "package" }]) assert.equal(core.presetLabel("A", info), "A");
});

test("Delete is off for a built-in preset and on for the user's", async () => {
  for (const [info, disabled, label] of [
    [{ source: "bundled", overrides_bundled: false }, true, NAME],
    [{ source: "package", overrides_bundled: false }, true, NAME],
    [{ source: "user", overrides_bundled: true }, false, `${NAME} (user override)`],
  ]) {
    const { overlay } = await open("Orion4D_FXMax_Clarity", { sources: { [NAME]: info } });
    assert.equal(deleteButton(overlay).disabled, disabled);
    assert.equal(select(overlay).children[0].textContent, label);
    assert.equal(select(overlay).children[0].value, NAME);
  }
});

test("a server that reports no sources leaves Delete on", async () => {
  const { overlay } = await open("Orion4D_FXMax_Clarity");
  assert.equal(Boolean(deleteButton(overlay).disabled), false);
});

test("deleting an override stays on the built-in preset of that name", async () => {
  const sources = { [NAME]: { source: "user", overrides_bundled: true } };
  const { overlay, requests } = await open("Orion4D_FXMax_Clarity", { sources });
  requests.length = 0;
  deleteButton(overlay).click();
  await drain();
  assert.deepEqual(requests.filter((r) => r.includes("/preset/")).map((r) => r.replace(/\?t=\d+$/, "")), [
    "DELETE /api/orion4d_fxmax/preset/clarity/Soft%20Portrait",
    "GET /api/orion4d_fxmax/preset/clarity/Soft%20Portrait",
  ]);
});
