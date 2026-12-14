// M5-02: zoomed past the preview's size, the APP asks for the visible part of the frame at source size.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, loadModules, settle } from "./app_stand_in.mjs";

const { core } = await loadModules();
const { open } = await loadApp();
const drain = async () => { for (let i = 0; i < 40; i += 1) await settle(); };
const TOKEN = "A".repeat(22);
const UHD = { width: 3840, height: 2160 };
const canvas = { width: 800, height: 600 };
// Where the APP draws a 3840 x 2160 source on that canvas: fitted, then zoomed about the middle.
const placed = (zoom) => {
  const scale = Math.min(canvas.width / UHD.width, canvas.height / UHD.height) * zoom;
  const w = UHD.width * scale;
  const h = UHD.height * scale;
  return { x: (canvas.width - w) / 2, y: (canvas.height - h) / 2, w, h };
};

test("the visible region is whole source pixels, clamped to the frame", () => {
  assert.deepEqual(core.visibleRegion(placed(1), canvas, UHD), { x: 0, y: 0, w: 3840, h: 2160 });
  // Source 100%: one canvas pixel per source pixel, so the region is the canvas.
  assert.deepEqual(core.visibleRegion(placed(4.8), canvas, UHD), { x: 1520, y: 780, w: 800, h: 600 });
  assert.deepEqual(core.visibleRegion(placed(19.2), canvas, UHD), { x: 1820, y: 1005, w: 200, h: 150 });
  const corner = { ...placed(4.8), x: 700, y: -1900 };
  assert.deepEqual(core.visibleRegion(corner, canvas, UHD), { x: 0, y: 1900, w: 100, h: 260 });
  assert.equal(core.visibleRegion({ ...placed(1), x: 900 }, canvas, UHD), null);
  assert.equal(core.visibleRegion(placed(1), { width: 0, height: 0 }, UHD), null);
});

test("the detail view needs an enlarged preview, a large source and a region that fits", () => {
  const region = { x: 0, y: 0, w: 800, h: 600 };
  const on = (rect, previewWidth, source, part) => core.detailView(rect, previewWidth, source, part, 1.5);
  assert.equal(on({ w: 1025 }, 1024, UHD, region), true);
  assert.equal(on({ w: 1024 }, 1024, UHD, region), false);
  assert.equal(on({ w: 4000 }, 1024, { width: 1024, height: 576 }, region), false);
  assert.equal(on({ w: 4000 }, 100, { width: 100, height: 1025 }, region), true, "the long edge decides");
  assert.equal(on({ w: 4000 }, 1024, UHD, null), false);
  assert.equal(on({ w: 4000 }, 1024, UHD, { x: 0, y: 0, w: 3840, h: 2160 }), true);
  assert.equal(on({ w: 4000 }, 1024, { width: 4096, height: 4096 }, { x: 0, y: 0, w: 3840, h: 2161 }), false);
});

test("at fit the detail view stays off, however large the canvas; zoomed in it is on", () => {
  const region = { x: 0, y: 0, w: 3840, h: 2160 };
  const on = (zoom) => core.detailView({ w: 1400 }, 1024, UHD, region, zoom);
  assert.deepEqual([0.9, 1, 1.1, 4].map(on), [false, false, true, true]);
});

test("a tile is drawn where its region is", () => {
  const rect = placed(4.8);
  const region = core.visibleRegion(rect, canvas, UHD);
  assert.deepEqual(core.tilePlacement(region, rect, UHD), { x: 0, y: 0, w: 800, h: 600 });
  assert.deepEqual(core.tilePlacement({ x: 0, y: 0, w: 3840, h: 2160 }, placed(1), UHD), placed(1));
});

// The APP on a node whose run stored a frame of `size`, its canvas 800 x 600.
async function opened(size = UHD, more = {}) {
  const app = await open("Orion4D_FXMax_Clarity", { size, token: TOKEN, ...more });
  await drain();
  const button = (label) => [...app.overlay.walk()].find((el) => el.tagName === "BUTTON" && el.textContent === label);
  const press = async (label) => { button(label).click(); await drain(); };
  // One wheel step about the middle of the canvas: in by 1.1, out by 0.9.
  const wheel = async (deltaY = -1) => {
    const element = app.overlay.one("ppx-stage").children.find((c) => c.tagName === "CANVAS");
    element.fire("wheel", { deltaY, clientX: 400, clientY: 300 });
    await drain();
  };
  const regions = () => app.calls.filter((c) => c.url.includes("/render/")).map((c) => JSON.parse(c.body).region).filter(Boolean);
  const originals = () => app.images.concat(app.calls.map((c) => c.url)).filter((url) => url.includes("region="));
  const badge = app.overlay.one("ppx-parity");
  return { ...app, press, wheel, regions, originals, badge: () => badge.textContent };
}

test("the view takes tiles of both sides and says so", async () => {
  const app = await opened();
  assert.equal(app.regions().length, 0, "at fit the preview is enlarged, and no tile is asked for");
  assert.equal(app.badge(), "Exact 1:960");
  await app.wheel();
  const [region] = app.regions();
  assert.ok(region.w < 3840, JSON.stringify(region));
  const at = [region.x, region.y, region.w, region.h].join(",");
  assert.deepEqual(app.originals(), [`/api/orion4d_fxmax/preview/${TOKEN}?kind=original&region=${at}`]);
  assert.equal(app.badge(), "Exact · full resolution");
  assert.ok(app.delays.includes(250));
  for (const view of ["Before", "After", "Split"]) await app.press(view);
  assert.equal(app.regions().length, 1, "an unchanged view is not asked for again");
  await app.press("Side by side"); // each picture has half the canvas, so another part shows
  assert.equal(app.regions().length, 2);
  await app.press("Fit");
  assert.equal(app.regions().length, 2);
  assert.equal(app.badge(), "Exact 1:960");
});

test("a source of the preview's size has no tiles", async () => {
  const app = await opened({ width: 1024, height: 576 });
  await app.wheel();
  assert.equal(app.regions().length, 0);
  assert.ok(app.badge().startsWith("Exact 1:"));
});

test("a refused region shows the server's reason", async () => {
  // gone: the status line says that the server released the frame and that queueing alone does not restore it.
  for (const [status, error, shown, gone] of [
    [404, "Full resolution no longer stored", "Full resolution no longer stored", true],
    [404, "No preview is stored for this token.", "No preview is stored for this token.", true],
    [404, "Too large for full-resolution view", "Too large for full-resolution view", false],
    [429, "busy", "Server busy", false],
    [500, "secret", "Full-resolution view failed", false],
  ]) {
    const render = (body) => (JSON.parse(body).region
      ? { ok: false, status, text: async () => JSON.stringify({ ok: false, error }) }
      : { ok: true, status: 200, blob: async () => new Blob(["png"]) });
    const app = await opened(UHD, { render });
    await app.wheel();
    assert.equal(app.badge(), `Exact 1:960 · ${shown}`);
    assert.equal(/A queue that changes nothing reuses the cache/.test(app.message()), gone, error);
    if (!gone) assert.equal(app.message(), shown);
  }
});

test("zooming asks for the new region; a settings change asks for the processed tile alone", async () => {
  const app = await opened();
  for (let i = 0; i < 24; i += 1) await app.wheel();
  const last = app.regions().at(-1);
  assert.ok(last.w < 3840 && last.h < 2160, JSON.stringify(last));
  assert.equal(app.originals().at(-1).split("region=")[1], [last.x, last.y, last.w, last.h].join(","));
  const counts = () => [app.regions().length, app.originals().length];
  const [processed, original] = counts();
  const number = [...app.overlay.walk()].find((el) => el.classes.has("ppx-num"));
  number.value = "0.25";
  number.fire("input");
  number.fire("change");
  number.fire("blur");
  await drain();
  assert.ok(app.regions().length > processed, "the changed settings are rendered");
  assert.equal(app.originals().length, original, "the original's tile is kept");
  assert.equal(app.badge(), "Exact · full resolution");
});
