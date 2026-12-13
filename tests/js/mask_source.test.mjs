// M3-01, Y4: the preview's mask from ComfyUI's image loaders, and an input that comes from outside the
// node's subgraph.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, settle } from "./app_stand_in.mjs";

const { core, open } = await loadApp();

const node = (type, { id = 1, widgets = {}, linked = [], feeds = {}, imgs } = {}) => ({
  id,
  type,
  imgs,
  feeds,
  widgets: Object.entries(widgets).map(([name, value]) => ({ name, value })),
  inputs: linked.map((name) => ({ name, link: 7 })),
});
const graph = { originOf: (target, name) => target.feeds[name] ?? null };
const maskSource = (origin) => core.resolvePreviewSource(node("App", { feeds: { mask: origin } }), graph, "mask");
const query = (url) => Object.fromEntries(new URL(url, "http://host").searchParams);

// Two pixels of a file: an opaque one and a half transparent one.
const PIXELS = Uint8ClampedArray.of(10, 20, 30, 255, 200, 150, 100, 51);
const close = (got, wanted) => {
  assert.equal(got.length, wanted.length);
  wanted.forEach((value, i) => assert.ok(Math.abs(got[i] - value) < 1e-6, `${i}: ${got[i]} is not ${value}`));
};

for (const type of ["LoadImage", "LoadImageOutput"]) {
  test(`${type}'s mask is one minus the alpha of its file, not of the preview it shows`, () => {
    const origin = node(type, {
      widgets: { image: "shots/land.png [output]" },
      imgs: [{ src: "/view?filename=land.png&type=output&preview=jpeg;80" }],
    });
    const got = maskSource(origin);
    assert.equal(got.kind, "image");
    assert.equal(got.maskRule, "inverseAlpha");
    assert.deepEqual(query(got.url), { filename: "land.png", type: "output", subfolder: "shots" });
    close(core.maskFromPixels(PIXELS, got.maskRule), [0, 0.8]);
  });
}

test("a file without alpha gives a black mask, as the loader does", () => {
  close(core.maskFromPixels(Uint8ClampedArray.of(10, 20, 30, 255, 250, 250, 250, 255), "inverseAlpha"), [0, 0]);
});

for (const [channel, wanted] of [
  ["alpha", [0, 0.8]],
  ["red", [10 / 255, 200 / 255]],
  ["green", [20 / 255, 150 / 255]],
  ["blue", [30 / 255, 100 / 255]],
]) {
  test(`LoadImageMask's preview mask is the host's for channel ${channel}`, () => {
    const got = maskSource(node("LoadImageMask", { widgets: { image: "m.png", channel } }));
    assert.equal(got.kind, "image");
    close(core.maskFromPixels(PIXELS, got.maskRule), wanted);
    // A color channel is read without the alpha, which would take the color of transparent pixels.
    assert.equal(query(got.url).channel, channel === "alpha" ? undefined : "rgb");
  });
}

test("a JPEG is read as it is: it has no alpha to leave out", () => {
  const got = maskSource(node("LoadImageMask", { widgets: { image: "m.jpg", channel: "red" } }));
  assert.equal(query(got.url).channel, undefined);
});

test("a loader whose file or channel is not known gives the mask of the last run", () => {
  for (const origin of [
    node("LoadImageMask", { widgets: { image: "m.png", channel: "red" }, linked: ["channel"] }),
    node("LoadImageMask", { widgets: { image: "m.png" } }),
    node("LoadImage", { widgets: { image: "m.png" }, linked: ["image"] }),
    node("LoadImage"),
  ]) {
    assert.equal(maskSource(origin).kind, "cache");
  }
});

test("the image input of LoadImage and other mask nodes are read as before", () => {
  const url = "/view?filename=a.png&type=temp";
  const loader = node("LoadImage", { widgets: { image: "a.png" }, imgs: [{ src: url }] });
  const image = core.resolvePreviewSource(node("App", { feeds: { image: loader } }), graph);
  assert.equal(image.url, url);
  assert.equal(image.maskRule, undefined);
  const other = maskSource(node("MaskPreview", { imgs: [{ src: url }] }));
  assert.equal(other.maskRule, undefined);
  close(core.maskFromPixels(Uint8ClampedArray.of(255, 255, 255, 255, 0, 0, 0, 255)), [1, 0]);
  close(core.maskFromPixels(PIXELS), [1, 0.2]);
});

// ---------------------------------------------------------------- through the APP

const drain = async () => { for (let i = 0; i < 30; i += 1) await settle(); };
const nodes = (byId, links) => ({ links, getNodeById: (id) => byId[id] ?? null, setDirtyCanvas() {}, change() {} });

test("the APP hands the loader's rule to the mask it composites with", async () => {
  // The stand-in canvas reads 128 in every channel, so the two rules give different masks.
  for (const [type, wanted] of [["LoadImage", 1 - 128 / 255], ["MaskPreview", 128 / 255]]) {
    const loader = { id: 2, type, widgets: [{ name: "image", value: "m.png" }], imgs: [{ src: "/view?filename=m.png" }] };
    const masks = [];
    await open("Orion4D_FXMax_Clarity", {
      inputs: [{ name: "image", link: null }, { name: "mask", link: 5 }],
      graph: nodes({ 2: loader }, { 5: { origin_id: 2 } }),
      token: "A".repeat(22), // the node is in a graph of its own, so only its token finds the cached frame
      applyPreviewEffect: (image, mask) => { masks.push(mask); return image; },
    });
    await drain();
    assert.ok(masks.length, `${type}: no preview was computed`);
    close(masks.at(-1).slice(0, 2), [wanted, wanted]);
  }
});

test("an input from outside the subgraph is named as such, before and after a run", async () => {
  for (const [cachedFrame, text] of [[false, "Input from outside this subgraph · queue the workflow once"],
    [true, "Frame 0 from last run · input from outside this subgraph"]]) {
    const { overlay } = await open("Orion4D_FXMax_Clarity", {
      inputs: [{ name: "image", link: 3 }],
      graph: nodes({}, { 3: { origin_id: -10 } }),
      token: "A".repeat(22),
      cachedFrame,
    });
    await drain();
    const said = [...overlay.walk()].map((element) => element.textContent).join("\n");
    assert.ok(said.includes(text), said.slice(0, 400));
    assert.ok(!said.includes("No input connected"));
    if (!cachedFrame) assert.ok(said.includes("Input from outside the subgraph"));
  }
});
