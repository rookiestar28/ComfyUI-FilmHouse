// M2-08: a node that has not run shows no frame of another workflow's run.
//
// A node id is not unique across workflows, and the server's deprecated node-id routes answer with the latest run of an
// id, whichever workflow it came from. A fake server models both: the token routes (a run's own cache) and a node-id
// route that serves the latest run of an id. The helpers are driven in the order loadPreview uses them:
// storedPreviewToken -> previewCacheRoot -> loadPreviewFrame (the frame, then the mask through the same root).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../../web/fxmax_ui_core.js", import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);

const BACKEND = "/orion4d_fxmax";
// Every request a node-id route would receive, in either direction of the legacy pair.
const ID_ROUTE = /\/orion4d_fxmax\/(?:image|status)\//;

function fakeServer() {
  const runs = new Map(); // token -> { original, mask }
  const latestOfId = new Map(); // node id -> the run that executed it last, from any workflow
  const requests = [];
  let count = 0;
  return {
    requests,
    // A run of node `id`: the server stores it under a fresh token and, as it does, indexes it by the bare id.
    run(id, frame) {
      const token = `token-${(count += 1)}-`.padEnd(22, "x");
      runs.set(token, frame);
      latestOfId.set(String(id), frame);
      return token;
    },
    evict(token) { runs.delete(token); },
    async get(url) {
      requests.push(url);
      const path = url.replace(/\?.*$/, "");
      const kind = /[?&]kind=(\w+)/.exec(url)?.[1] ?? "original";
      const byToken = /\/preview\/([^/]+)(\/status)?$/.exec(path);
      if (byToken) {
        const frame = runs.get(decodeURIComponent(byToken[1]));
        if (!frame) return null;
        return byToken[2] ? { available: ["original", "mask"] } : frame[kind];
      }
      const byId = /\/(image|status)\/([^/]+)$/.exec(path);
      if (byId) {
        const frame = latestOfId.get(decodeURIComponent(byId[2]));
        if (!frame) return null;
        return byId[1] === "status" ? { available: ["original", "mask"] } : frame[kind];
      }
      return null;
    },
  };
}

// What opening the APP does for one node: its frame (and mask) and the row it shows. `own` is the token the node holds
// (its own onExecuted), `outputs` the frontend's store for the active workflow.
async function openNode(server, { id, own = null, outputs = {} }) {
  const token = own || core.storedPreviewToken(outputs, id);
  const isStored = async (url) => (await server.get(url)) !== null;
  const root = await core.previewCacheRoot(BACKEND, token, isStored);
  const read = async (kind) => {
    if (!root) throw new Error("no stored run of this node");
    const got = await server.get(`${root}?kind=${kind}`);
    if (got === null) throw new Error("gone");
    return got;
  };
  const { frame, row } = await core.loadPreviewFrame({ kind: "cache" }, { loadCache: () => read("original") });
  let mask = null;
  if (frame) { try { mask = await read("mask"); } catch (_) { mask = null; } }
  return { frame, row, mask, root };
}

const ran = (token) => ({ orion4d_fxmax_preview: [{ token }] });
const FRAME_A = { original: "pixels of workflow A", mask: "mask of workflow A" };
const FRAME_B = { original: "pixels of workflow B", mask: "mask of workflow B" };

test("an unrun node shows no frame of another workflow that ran the same node id", async () => {
  const server = fakeServer();
  const tokenA = server.run(5, FRAME_A); // workflow A ran its node 5
  // Workflow B, opened in another tab: its node 5 never ran, and the frontend's store for B is empty.
  const shown = await openNode(server, { id: 5, outputs: {} });
  assert.equal(shown.frame, null);
  assert.equal(shown.row.tone, "none");
  assert.equal(shown.mask, null);
  assert.equal(shown.root, null);
  // The point of M2-08: not one request to a node-id route, and none to A's cache either.
  assert.deepEqual(server.requests, []);
  assert.equal(server.requests.some((url) => ID_ROUTE.test(url) || url.includes(tokenA)), false);
});

test("the unrun node does show that frame through the deprecated route, which is why the APP must not call it", async () => {
  const server = fakeServer();
  server.run(5, FRAME_A);
  assert.equal(await server.get(`${BACKEND}/image/5?kind=original`), FRAME_A.original);
});

test("the M2-07 case holds: a node that ran reads its own run, and so does the node it shares an id with", async () => {
  const server = fakeServer();
  const tokenA = server.run(5, FRAME_A);
  const tokenB = server.run(5, FRAME_B); // B ran later: the id route now answers with B's run
  const a = await openNode(server, { id: 5, outputs: { 5: ran(tokenA) } });
  const b = await openNode(server, { id: 5, own: tokenB });
  assert.equal(a.frame, FRAME_A.original);
  assert.equal(a.mask, FRAME_A.mask);
  assert.equal(a.row.tone, "cached");
  assert.equal(b.frame, FRAME_B.original);
  assert.equal(b.mask, FRAME_B.mask);
  assert.equal(server.requests.some((url) => ID_ROUTE.test(url)), false);
});

test("a token the frontend still holds is taken back for a rebuilt node, and only that token", async () => {
  const server = fakeServer();
  const tokenA = server.run(5, FRAME_A);
  server.run(5, FRAME_B);
  const rebuilt = await openNode(server, { id: 5, outputs: { 5: ran(tokenA) } });
  assert.equal(rebuilt.frame, FRAME_A.original);
});

test("an evicted token gives no frame, and no node-id route stands in for it", async () => {
  const server = fakeServer();
  const token = server.run(5, FRAME_B);
  server.run(5, FRAME_A); // the id route would answer with this run
  server.evict(token);
  const shown = await openNode(server, { id: 5, own: token });
  assert.equal(shown.frame, null);
  assert.equal(shown.row.tone, "none");
  assert.equal(server.requests.some((url) => ID_ROUTE.test(url)), false);
});

test("the mask is read through the same root, so a missing frame never has a foreign mask", async () => {
  const server = fakeServer();
  server.run(5, FRAME_A);
  const shown = await openNode(server, { id: 5 });
  assert.equal(shown.mask, null);
  // Even asked for by hand, the root of an unrun node is null: there is nothing to build a mask URL from.
  assert.equal(await core.previewCacheRoot(BACKEND, null, async () => true), null);
});

test("the render route and the status route follow the root, and a missing root has neither frame to render", () => {
  assert.equal(core.previewRenderUrl(null), null);
  assert.equal(core.previewRenderUrl(`${BACKEND}/preview/abc`), `${BACKEND}/render/abc`);
  assert.equal(core.previewStatusUrl(`${BACKEND}/preview/abc`), `${BACKEND}/preview/abc/status`);
});
