// M3-02: the settings measured in pixels follow the preview's scale, and a dragged control is computed
// at half size.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, loadModules, SCHEMA, settle } from "./app_stand_in.mjs";

const { core, preview } = await loadModules();
const { open } = await loadApp();
const drain = async () => { for (let i = 0; i < 30; i += 1) await settle(); };

test("the scale is preview pixels per render pixel; a video loader's custom size changes it", async () => {
  const loaded = async (params, asked) => {
    const source = { kind: "video", name: "clip.mp4", loader: "VHS", url: "/view?x", params: { skipFirstFrames: 0, startTime: 0, linked: [], ...params } };
    const { frame } = await core.loadPreviewFrame(source, { loadVideo: async () => ({ data: "pixels", width: 2048, height: 1024 }) });
    return core.previewScale(asked, frame);
  };
  assert.equal(await loaded({ customWidth: 0, customHeight: 0 }, 1024), 0.5);
  assert.equal(await loaded({ customWidth: 512, customHeight: 0 }, 1024), 2);
  assert.equal(await loaded({ customWidth: 0, customHeight: 2048 }, 1024), 0.25);
  // Both given: the loader scales to cover, then crops.
  assert.equal(await loaded({ customWidth: 1024, customHeight: 1024 }, 1024), 0.5);
  assert.equal(await loaded({ customWidth: 512, customHeight: 0, linked: ["custom_width"] }, 1024), 0.5);
  assert.equal(core.previewScale(1024, null), 1);
});

test("the source size of a stored frame is asked from the status route of its root", () => {
  assert.equal(core.previewStatusUrl("/orion4d_fxmax/preview/abc"), "/orion4d_fxmax/preview/abc/status");
  assert.equal(core.previewStatusUrl("/orion4d_fxmax/image/12"), "/orion4d_fxmax/status/12");
});

test("a scaled value is not clamped back to the minimum of its range", () => {
  const data = Uint8ClampedArray.from({ length: 64 }, (_, i) => (i % 4 === 3 ? 255 : i % 8 < 4 ? 60 : 190));
  const image = { data, width: 16, height: 1 };
  const settings = { clarity_radius: 1, clarity_strength: 1, midtone_softness: 0.5 };
  const at = (scale) => preview.applyPreviewEffect(image, null, settings, "clarity", { schema: SCHEMA, scale }).data;
  assert.notDeepEqual(at(0.1), at(1));
});

test("the preview blurs the mask with mask_blur", () => {
  const data = Uint8ClampedArray.from({ length: 64 }, (_, i) => (i % 4 === 3 ? 255 : 0));
  const inverting = { all_curves_json: JSON.stringify({ rgb: [[0, 1], [1, 0]] }), curve_mode: "Linear", mask_blur: 3 };
  const mask = Float32Array.from({ length: 16 }, (_, i) => (i < 8 ? 0 : 1));
  const got = preview.applyPreviewEffect({ data, width: 16, height: 1 }, mask, inverting, "color_fx_curves", { schema: SCHEMA }).data;
  const red = Array.from({ length: 16 }, (_, i) => got[i * 4]);
  assert.ok(red[7] > 0 && red[8] < 255 && red[7] < red[8], `no blur at the step: ${red}`);
});

// What the APP hands to the preview math, as [width of the image, scale].
async function opened(comfyClass, size) {
  const calls = [];
  const app = await open(comfyClass, {
    size,
    token: "A".repeat(22),
    applyPreviewEffect: (image, mask, settings, type, { scale }) => {
      calls.push([image.width, scale]);
      return image;
    },
  });
  await drain();
  const all = [...app.overlay.walk()];
  return { ...app, calls, all, last: () => calls.at(-1) };
}

test("a stored frame is scaled by the size the server kept; without it the frame counts as full", async () => {
  assert.deepEqual((await opened("Orion4D_FXMax_Clarity", { width: 8, height: 6 })).last(), [4, 0.5]);
  assert.deepEqual((await opened("Orion4D_FXMax_Clarity", undefined)).last(), [4, 1]);
});

test("a dragged color picker is computed at half size, and in full when it lets go", async () => {
  const app = await opened("Orion4D_FXMax_PhotoFilter", { width: 8, height: 6 });
  const picker = app.all.find((el) => el.type === "color");
  picker.value = "#102030";
  picker.fire("input");
  assert.deepEqual(app.last(), [2, 0.25]);
  picker.fire("change");
  assert.deepEqual(app.last(), [4, 0.5]);
});

test("a held arrow key is computed at half size, a single press in full", async () => {
  const app = await opened("Orion4D_FXMax_Clarity");
  const field = app.all.find((el) => el.classes.has("ppx-num"));
  field.fire("keydown", { key: "ArrowUp", repeat: false });
  assert.deepEqual(app.last(), [4, 1]);
  field.fire("keydown", { key: "ArrowUp", repeat: true });
  assert.deepEqual(app.last(), [2, 0.5]);
  field.fire("keyup", { key: "ArrowUp" });
  assert.deepEqual(app.last(), [4, 1]);
});

test("a dragged curve point is computed at half size, and in full when it is let go", async () => {
  const app = await opened("Orion4D_FXMax_Curves");
  const canvas = app.all.find((el) => el.classes.has("ppx-curves-canvas"));
  canvas.fire("mousedown", { clientX: 400, clientY: 200 });
  assert.deepEqual(app.last(), [2, 0.5]);
  app.window.fire("mouseup");
  assert.deepEqual(app.last(), [4, 1]);
});
