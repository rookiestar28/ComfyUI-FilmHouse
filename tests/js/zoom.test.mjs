// M5-03: the zoom readout and "100%" count render pixels, per canvas (device) pixel.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, loadModules, settle } from "./app_stand_in.mjs";

const { core } = await loadModules();
const { open } = await loadApp();
const drain = async () => { for (let i = 0; i < 40; i += 1) await settle(); };

// The preview of a source: at most 1024 on the long edge.
const previewOf = ({ width, height }) => {
  const ratio = Math.min(1, 1024 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
};
const SOURCES = [{ width: 3840, height: 2160 }, { width: 1024, height: 576 }, { width: 100, height: 1025 },
  { width: 16000, height: 9000 }, { width: 64, height: 64 }];
// CSS sizes of the canvas at device pixel ratios 1 and 2, whole (Split) and one pane of Side by side.
const PANES = [1400, 280].flatMap((css) => [1, 2].flatMap((dpr) => [css * dpr, (css * dpr - 18) / 2]
  .map((width) => ({ width, height: 800 * dpr }))));

function* views() {
  for (const source of SOURCES) {
    const preview = previewOf(source);
    const sourceScale = core.previewScale(preview.width, source);
    for (const pane of PANES) {
      const fit = Math.min(pane.width / preview.width, pane.height / preview.height);
      yield { source, preview, sourceScale, fit, label: `${source.width}x${source.height} in ${pane.width}` };
    }
  }
}

test("\"100%\" shows one render pixel per canvas pixel, and the readout says 100%", () => {
  for (const { source, preview, sourceScale, fit, label } of views()) {
    const scale = fit * core.actualZoom(fit, sourceScale);
    assert.ok(Math.abs(preview.width * scale - source.width) < 1e-6, label);
    assert.equal(core.zoomPercent(scale, sourceScale), 100, label);
  }
});

test("the readout is canvas pixels per render pixel", () => {
  assert.equal(core.zoomPercent(3.75, 1024 / 3840), 100);
  assert.equal(core.zoomPercent(1, 1024 / 3840), 27);
  assert.equal(core.zoomPercent(1.234, 1), 123, "a source of the preview's size reads as before");
});

test("the limits reach source 100% and 400%, and are never narrower than a quarter to 16 times fit", () => {
  for (const { sourceScale, fit, label } of views()) {
    const { min, max } = core.zoomLimits(fit, sourceScale);
    const actual = core.actualZoom(fit, sourceScale);
    assert.ok(min <= 0.25 && max >= 16, label);
    assert.ok(min <= actual && max >= 4 * actual, label);
  }
  assert.deepEqual(core.zoomLimits(1.3, 1), { min: 0.25, max: 16 });
});

test("on the source's pixel grid a tile is not moved off whole pixels", () => {
  const source = { width: 6000, height: 4000 };
  // The preview is 1024 x 683, so at 100% the picture is 6000 x 4001.95: within the grid.
  const rect = { x: -2599.5, y: -1600.3, w: 6000, h: 683 * (6000 / 1024) };
  const region = { x: 2599, y: 1600, w: 801, h: 601 };
  assert.deepEqual(core.tilePlacement(region, rect, source), { x: 0, y: 0, w: 801, h: 601 });
});

test("on a 3840 source \"100%\" reads 100% and turns the detail view on; wheel steps go on from there", async () => {
  // The stand-in's preview is 4 x 3, so the source is too.
  const app = await open("Orion4D_FXMax_Clarity", { size: { width: 3840, height: 2880 }, token: "A".repeat(22) });
  await drain();
  const readout = () => app.overlay.one("ppx-zoom").textContent;
  const button = (label) => [...app.overlay.walk()].find((el) => el.tagName === "BUTTON" && el.textContent === label);
  const regions = () => app.calls.filter((c) => c.url.includes("/render/")).map((c) => JSON.parse(c.body).region).filter(Boolean);
  const wheel = async (deltaY) => {
    app.overlay.one("ppx-stage").children.find((c) => c.tagName === "CANVAS").fire("wheel", { deltaY, clientX: 400, clientY: 300 });
    await drain();
  };
  // The canvas is 800 x 600: fit shows 800 of 3840 pixels.
  assert.equal(readout(), "21%");
  button("100%").click();
  await drain();
  assert.equal(readout(), "100%");
  assert.deepEqual(regions(), [{ x: 1520, y: 1140, w: 800, h: 600 }]);
  assert.equal(app.overlay.one("ppx-parity").textContent, "Exact · full resolution");
  for (let i = 0; i < 40; i += 1) await wheel(-1);
  assert.ok(Number.parseInt(readout(), 10) >= 400, readout());
  button("Side by side").click();
  button("100%").click();
  await drain();
  assert.equal(readout(), "100%", "each pane is fitted by itself");
});
