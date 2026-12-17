// M2-03: a path prefix, subgraphs, and the modified mark that both node renderers draw.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { loadApp, settle } from "./app_stand_in.mjs";

const { core, open } = await loadApp();

const drain = async () => { for (let i = 0; i < 20; i += 1) await settle(); };

test("a route gets the prefix from the API client, and stays as it is without one", () => {
  const client = { api_base: "/comfy", apiURL(route) { return `${this.api_base}/api${route}`; } };
  assert.equal(core.serverUrl("/view?a=1", client), "/comfy/api/view?a=1");
  assert.equal(core.serverUrl("/view?a=1", { ...client, api_base: "" }), "/api/view?a=1");
  for (const none of [undefined, null, {}]) assert.equal(core.serverUrl("/view?a=1", none), "/view?a=1");
});

// A graph as litegraph gives it to the APP: its own links and nodes, and each node knows it.
function graphOf(links, nodes) {
  const graph = { links, getNodeById: (id) => nodes.find((n) => n.id === id) ?? null, setDirtyCanvas() {}, change() {} };
  for (const node of nodes) node.graph = graph;
  return graph;
}
const loader = (id, file) => ({ id, type: "LoadImage", widgets: [{ name: "image", value: file }] });

test("under a path prefix every request and image URL carries it", async () => {
  const graph = graphOf({ 1: { origin_id: 3 } }, [loader(3, "a b.png")]);
  const inputs = [{ name: "image", link: 1 }];
  for (const options of [{ inputs, graph }, { token: "abc" }]) {
    const { overlay, requests, images } = await open("Orion4D_FXMax_Clarity", { ...options, apiBase: "/comfy" });
    const [newBtn, saveBtn, deleteBtn] = overlay.all("ppx-secondary");
    for (const button of [newBtn, saveBtn, deleteBtn]) { button.click(); await drain(); }
    for (const request of requests) assert.match(request, /^\w+ \/comfy\/api\/orion4d_fxmax\//);
    assert.ok(requests.some((r) => r.startsWith("POST ")) && requests.some((r) => r.startsWith("DELETE ")));
    assert.ok(images.length > 0);
    for (const image of images) assert.match(image, /^\/comfy\/api\/(view\?|orion4d_fxmax\/(preview|image)\/)/);
  }
});

// Inside a subgraph the link and node numbers name other things in app.graph.
test("a node inside a subgraph resolves its image and mask from its own graph", async () => {
  const graph = graphOf({ 1: { origin_id: 3 }, 2: { origin_id: 4 } }, [loader(3, "inner.png"), loader(4, "mask.png")]);
  const appGraph = graphOf({ 1: { origin_id: 9 } }, [loader(9, "root.png")]);
  const inputs = [{ name: "image", link: 1 }, { name: "mask", link: 2 }];
  const { images, overlay } = await open("Orion4D_FXMax_Clarity", { inputs, graph, appGraph });
  await drain();
  assert.deepEqual(images, [
    "/api/view?filename=inner.png&type=input&subfolder=",
    "/api/view?filename=mask.png&type=input&subfolder=",
  ]);
  assert.equal(overlay.one("ppx-source-label").textContent, "Connected image · inner.png");
});

// The stand-in server answers any "original", so a node-id URL would show as a preview.
test("a node inside a subgraph never reads the node-id route", async () => {
  const scale = { id: 3, type: "ImageScale", widgets: [] };
  const inner = () => ({ inputs: [{ name: "image", link: 1 }], graph: graphOf({ 1: { origin_id: 3 } }, [scale]), appGraph: graphOf({}, []) });
  for (const options of [{}, { token: "abc", stored: false }]) {
    const { images, overlay } = await open("Orion4D_FXMax_Clarity", { ...inner(), ...options });
    await drain();
    assert.deepEqual(images, []);
    assert.equal(overlay.one("ppx-parity").textContent, "Waiting for a run");
  }
  const { images } = await open("Orion4D_FXMax_Clarity", { ...inner(), token: "abc" });
  await drain();
  assert.deepEqual(images, ["/api/orion4d_fxmax/preview/abc?kind=original", "/api/orion4d_fxmax/preview/abc?kind=mask"]);
});

test("edited settings mark the preset widget, and saving clears the mark", async () => {
  const { overlay, node } = await open("Orion4D_FXMax_Clarity");
  const preset = node.widgets[0];
  assert.equal(preset.label, undefined);
  overlay.all("ppx-section")[0].all("ppx-key")[0].click(); // Color mode is a two-way segmented control (R7)
  assert.equal(preset.label, "preset • modified");
  overlay.all("ppx-secondary")[1].click();
  await drain();
  assert.equal(preset.label, undefined);
});

// Every server route goes through fetchJSON or serverUrl; a raw one loses the path prefix.
test("the web files send no root-absolute request of their own", async () => {
  const read = async (name) => (await readFile(new URL(`../../web/${name}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const app = await read("orion4d_fxmax.js");
  const ui = await read("fxmax_ui_core.js");
  assert.equal(app.match(/\bfetch\(/g).length, 1);
  assert.match(app, /: fetch\(route, options\)/);
  assert.equal(app.match(/["'`]\/(orion4d_fxmax|view|preview|image|status|api|render)\b/g).length, 1);
  // The render route is derived from a cache root and fetched like every other one.
  assert.match(app, /fetchResponse\(exactUrl,/);
  assert.match(app, /^const BACKEND_BASE = "\/orion4d_fxmax";$/m);
  for (const use of app.match(/.*\$\{BACKEND_BASE\}.*|.*\(BACKEND_BASE\b.*/g)) {
    assert.match(use, /fetchJSON\(`\$\{BACKEND_BASE\}|previewCacheRoot\(BACKEND_BASE/);
  }
  assert.equal(ui.match(/["'`]\/view\?/g).length, 1);
  assert.match(ui, /const route = `\/view\?/);
  assert.match(ui, /url: toUrl\(route\)/);
});

// M2-08: the APP never asks the server's node-id routes (deprecated; they answer with the latest run of an id, which may
// belong to another workflow). A node's cache is reached by its own run's token only. Two shapes would bring it back:
// a route built from a node id, and a route prefix held as a string to turn one cache root into another.
const ID_ROUTE_TEMPLATE = /\/(?:image|status)\/\$\{/;
const ID_ROUTE_LITERAL = /["'`]\/(?:image|status)\/["'`]/;

test("no web script builds a node-id route, and no caller passes previewCacheRoot a node id", async () => {
  const lines = async (name) => (await readFile(new URL(`../../web/${name}`, import.meta.url), "utf8")).split(/\r?\n/);
  for (const name of ["orion4d_fxmax.js", "fxmax_ui_core.js", "fxmax_preview_core.js"]) {
    const hits = (await lines(name))
      .map((text, i) => ({ line: i + 1, text }))
      .filter(({ text }) => ID_ROUTE_TEMPLATE.test(text) || ID_ROUTE_LITERAL.test(text));
    assert.deepEqual(hits, [], `${name} builds a node-id route`);
  }
  const app = (await lines("orion4d_fxmax.js")).join("\n");
  assert.doesNotMatch(app, /previewCacheRoot\(BACKEND_BASE, node\.id,/);
  assert.match(app, /previewCacheRoot\(BACKEND_BASE, node\.__o4dPreviewToken, isStored\)/);
});

test("the node-id route guard sees the shapes it exists for, and not the routes that are allowed", () => {
  for (const bad of ["`${backend}/image/${encodeURIComponent(nodeId)}`", "`/status/${id}`", 'root.replace("/image/", "/status/")', "'/image/'"]) {
    assert.ok(ID_ROUTE_TEMPLATE.test(bad) || ID_ROUTE_LITERAL.test(bad), bad);
  }
  for (const ok of ["`${root}/status`", "`${backend}/preview/${encodeURIComponent(token)}`", "root.replace(\"/preview/\", \"/render/\")", "type: \"image/png\""]) {
    assert.ok(!ID_ROUTE_TEMPLATE.test(ok) && !ID_ROUTE_LITERAL.test(ok), ok);
  }
});
