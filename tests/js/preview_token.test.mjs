// M2-01: the token a run reports, and which server cache the APP reads.
// M2-08: that cache is the node's own run or none, never the latest run of its node id.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../../web/fxmax_ui_core.js", import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);

test("a run's token is read from its output, when there is one", () => {
  assert.equal(core.previewToken({ orion4d_fxmax_preview: [{ token: "abc" }] }), "abc");
  for (const output of [undefined, null, {}, { orion4d_fxmax_preview: [] }]) assert.equal(core.previewToken(output), null);
});

const root = async (token, stored) => {
  const asked = [];
  const value = await core.previewCacheRoot("/x", token, async (url) => { asked.push(url); return stored; });
  return { value, asked };
};

test("the node's own run is read while its token is stored", async () => {
  assert.deepEqual(await root("abc", true), { value: "/x/preview/abc", asked: ["/x/preview/abc/status"] });
});

test("an evicted token gives no root: the node's frame is gone, and no other run stands in for it", async () => {
  assert.deepEqual(await root("abc", false), { value: null, asked: ["/x/preview/abc/status"] });
});

test("without a token there is no root and nothing is asked", async () => {
  assert.deepEqual(await root(undefined, true), { value: null, asked: [] });
  assert.deepEqual(await root(null, true), { value: null, asked: [] });
  assert.deepEqual(await root("", true), { value: null, asked: [] });
});

test("the token is encoded into the route", async () => {
  assert.equal((await root("a/b?c", true)).value, "/x/preview/a%2Fb%3Fc");
});

// The rule has no subgraph case any more: the same function serves a node in a subgraph, where node.id is only local.
test("a node inside a subgraph is read by its token only", async () => {
  const inner = async (token, stored) => core.previewCacheRoot("/x", token, async () => stored);
  assert.equal(await inner("abc", true), "/x/preview/abc");
  assert.equal(await inner("abc", false), null);
  assert.equal(await inner(undefined, true), null);
});

test("previewCacheRoot takes no node id", () => {
  assert.equal(core.previewCacheRoot.length, 3);
});
