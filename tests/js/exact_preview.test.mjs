// M3-03: the APP asks the server for the exact render of the stored frame, and only when that frame is
// the one on screen.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, loadModules, SCHEMA, settle } from "./app_stand_in.mjs";

const { core } = await loadModules();
const { open } = await loadApp();
const drain = async () => { for (let i = 0; i < 40; i += 1) await settle(); };
const TOKEN = "A".repeat(22);

// A node of the APP's kind fed by loaders: `image` and `mask` are [type, widgets].
function fed({ image = ["LoadImage", { image: "a.png" }], mask } = {}) {
  const loader = (id, [type, widgets]) => ({
    id, type, inputs: [], widgets: Object.entries(widgets).map(([name, value]) => ({ name, value })),
  });
  const nodes = [loader(3, image), ...(mask ? [loader(4, mask)] : [])];
  const links = { 1: { origin_id: 3 }, 2: { origin_id: 4 } };
  const graph = { links, getNodeById: (id) => nodes.find((n) => n.id === id) ?? null, setDirtyCanvas() {}, change() {} };
  const inputs = [{ name: "image", link: 1 }, ...(mask ? [{ name: "mask", link: 2 }] : [])];
  const set = (id, name, value) => { graph.getNodeById(id).widgets.find((w) => w.name === name).value = value; };
  return { graph, appGraph: graph, inputs, set };
}

async function opened(options = {}, comfyClass = "Orion4D_FXMax_Clarity") {
  const app = await open(comfyClass, { size: { width: 8, height: 6 }, ...options });
  await drain();
  const renders = () => app.calls.filter((c) => c.url.includes("/render/"));
  const badge = app.overlay.one("ppx-parity");
  return { ...app, renders, badge: () => badge.textContent, element: badge };
}

// The node runs on `graph`; then the APP opens, with `change` made in between.
const afterRun = (graph, change = () => {}, more = {}) =>
  opened({ ...graph, ran: TOKEN, afterRun: () => change(graph), ...more });

test("an unchanged source gets the exact render of the stored frame", async () => {
  const app = await afterRun(fed({ mask: ["LoadImageMask", { image: "m.png", channel: "red" }] }));
  assert.equal(app.renders().length, 1);
  const [{ method, url, body }] = app.renders();
  assert.equal(method, "POST");
  assert.equal(url, `/api/orion4d_fxmax/render/${TOKEN}`);
  const sent = JSON.parse(body);
  assert.equal(sent.node_type, "clarity");
  assert.equal(sent.settings.clarity_radius, core.normalizeSettings({}, "clarity", SCHEMA).clarity_radius);
  assert.equal(app.badge(), "Exact 1:2");
  assert.equal(app.element.dataset.tone, "ok");
  assert.equal(app.element.getAttribute("aria-label"), "Exact 1:2: Rendered by the server at preview size");
});

for (const [name, graph, change] of [
  ["a changed image file", () => fed(), (g) => g.set(3, "image", "b.png")],
  ["a changed mask file", () => fed({ mask: ["LoadImageMask", { image: "m.png", channel: "red" }] }), (g) => g.set(4, "image", "n.png")],
  ["a changed mask channel", () => fed({ mask: ["LoadImageMask", { image: "m.png", channel: "red" }] }), (g) => g.set(4, "channel", "blue")],
  ["a changed video parameter", () => fed({ image: ["VHS_LoadVideo", { video: "c.gif", custom_width: 0 }] }), (g) => g.set(3, "custom_width", 512)],
]) {
  test(`${name} turns the exact preview off`, async () => {
    const app = await afterRun(graph(), change);
    assert.equal(app.renders().length, 0);
    assert.equal(app.badge(), "Fast · Run again for exact preview");
  });
}

test("an unchanged video loader is exact; one that skips frames is not on screen as it was run", async () => {
  const video = (widgets) => fed({ image: ["VHS_LoadVideo", { video: "c.gif", ...widgets }] });
  assert.equal((await afterRun(video({}))).badge(), "Exact 1:2");
  const skipping = await afterRun(video({ skip_first_frames: 5 }));
  assert.equal(skipping.renders().length, 0);
  assert.equal(skipping.badge(), "Fast · The loader changes this frame");
});

test("the stored frame on screen needs no comparison", async () => {
  const app = await opened({ token: TOKEN });
  assert.equal(app.renders().length, 1);
  assert.equal(app.badge(), "Exact 1:2");
});

test("without a run there is no exact preview, and the badge says why", async () => {
  const app = await opened({ ...fed() });
  assert.equal(app.renders().length, 0);
  assert.equal(app.badge(), "Fast · Run once for exact preview");
});

// The status line's sentence for a frame the server released: a queue that changes nothing cannot bring it back.
const GONE = /no longer holds this run's frame .* A queue that changes nothing reuses the cache/;

// The node ran on a connected file and the server has since released that run. M2-08: the frame on screen comes from the
// file; with no input there would be no frame at all, and no other run of the node id stands in for it.
test("a token the server no longer holds is named as such, without promising that a queue restores it", async () => {
  const app = await afterRun(fed(), () => {}, { stored: false });
  assert.equal(app.renders().length, 0);
  assert.equal(app.badge(), "Fast · No longer stored");
  assert.match(app.message(), GONE);
});

test("a source changed since the run still asks for another run: that one executes the node", async () => {
  const app = await afterRun(fed(), (g) => g.set(3, "image", "b.png"));
  assert.equal(app.badge(), "Fast · Run again for exact preview");
  assert.doesNotMatch(app.message(), GONE);
});

test("a render refused for the node type is not reported as a released frame", async () => {
  const body = JSON.stringify({ ok: false, error: "Unknown node type." });
  const app = await opened({ token: TOKEN, render: () => ({ ok: false, status: 404, text: async () => body }) });
  assert.equal(app.badge(), "Fast · Exact preview failed");
  assert.doesNotMatch(app.message(), GONE);
});

for (const [status, reason] of [[429, "Server busy"], [404, "No longer stored"], [500, "Exact preview failed"]]) {
  test(`a render answered ${status} leaves the fast preview and says why`, async () => {
    const app = await opened({ token: TOKEN, render: () => ({ ok: false, status, text: async () => "{}" }) });
    assert.equal(app.renders().length, 1);
    assert.equal(app.badge(), `Fast · ${reason}`);
    assert.equal(GONE.test(app.message()), status === 404);
  });
}

test("Film Grain is labelled approximate and asks sooner", async () => {
  const waiting = await opened({ token: TOKEN, render: () => new Promise(() => {}) }, "Orion4D_FXMax_FilmGrain");
  assert.equal(waiting.badge(), "Approximate");
  // The exact request comes 200 ms after a change for Film Grain, 400 ms for the others.
  assert.deepEqual(waiting.delays.filter((ms) => ms !== undefined).slice(-3), [70, 15, 130]);
  const other = await opened({ token: TOKEN });
  assert.deepEqual(other.delays.filter((ms) => ms !== undefined).slice(-3), [70, 15, 330]);
});

test("nothing is asked while a control is held, and once when it is let go", async () => {
  const app = await opened({ token: TOKEN });
  const field = [...app.overlay.walk()].find((el) => el.classes.has("ppx-num"));
  const before = app.renders().length;
  field.fire("keydown", { key: "ArrowUp", repeat: true });
  field.fire("keydown", { key: "ArrowUp", repeat: true });
  await drain();
  assert.equal(app.renders().length, before);
  assert.equal(app.badge(), "Fast");
  field.fire("keyup", { key: "ArrowUp" });
  await drain();
  assert.equal(app.renders().length, before + 1);
  assert.equal(app.badge(), "Exact 1:2");
});

test("one request is in flight, the newest waiting one follows, and stale answers are dropped", async () => {
  const sent = [];
  const applied = [];
  const failed = [];
  const queue = core.createExactQueue({
    render: (body) => new Promise((resolve, reject) => sent.push({ body, resolve, reject })),
    apply: (value) => applied.push(value),
    fail: (error) => failed.push(error),
  });
  queue.request("one");
  queue.request("two");
  queue.request("three");
  assert.deepEqual(sent.map((s) => s.body), ["one"]);
  sent[0].resolve("picture one");
  await drain();
  assert.deepEqual(sent.map((s) => s.body), ["one", "three"]);
  assert.deepEqual(applied, []);
  sent[1].resolve("picture three");
  await drain();
  assert.deepEqual(applied, ["picture three"]);

  queue.request("four");
  queue.cancel();
  sent[2].reject(new Error("late"));
  await drain();
  assert.deepEqual([sent.length, applied.length, failed.length], [3, 1, 0]);
  queue.request("five");
  sent[3].reject(new Error("now"));
  await drain();
  assert.equal(failed.length, 1);
});

test("a source is told apart by its file and loader settings, not by the address it is shown at", () => {
  const image = (url) => core.sourceIdentity({ kind: "image", url });
  assert.equal(image("/api/view?filename=a.png&type=input&subfolder=&rand=0.1"), image("/view?type=input&filename=a.png"));
  assert.notEqual(image("/view?filename=a.png&type=input"), image("/view?filename=a.png&type=temp"));
  assert.notEqual(image("/view?filename=a.png&subfolder=x"), image("/view?filename=a.png&subfolder=y"));
  assert.equal(core.sourceIdentity({ kind: "cache" }), "");
  assert.equal(core.sourceIdentity(null), "");
  assert.equal(core.sourceIdentity({ kind: "video", url: "/view?filename=c.mp4", params: { linked: ["start_time"] } }), null);
});

test("the scale of the badge is how much smaller the previewed frame is", () => {
  assert.equal(core.scaleLabel(1024, 4096), "1:4");
  assert.equal(core.scaleLabel(1024, 2731), "1:2.7");
  assert.equal(core.scaleLabel(1024, 1025), "1:1");
  assert.equal(core.scaleLabel(640, 640), "1:1");
});
