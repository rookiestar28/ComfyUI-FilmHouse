// M2-01: the token a run reports, and which server cache the APP reads.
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
  const value = await core.previewCacheRoot("/x", "12:5", token, async (url) => { asked.push(url); return stored; });
  return { value, asked };
};

test("the node's own run is read while its token is stored", async () => {
  assert.deepEqual(await root("abc", true), { value: "/x/preview/abc", asked: ["/x/preview/abc/status"] });
});

test("an evicted token falls back to the node id", async () => {
  assert.equal((await root("abc", false)).value, "/x/image/12%3A5");
});

test("without a token the node id is read and nothing is asked", async () => {
  assert.deepEqual(await root(undefined, true), { value: "/x/image/12%3A5", asked: [] });
});

// Inside a subgraph node.id is not the execution id the server indexes.
test("a node inside a subgraph is read by its token only", async () => {
  const inner = async (token, stored) => core.previewCacheRoot("/x", 7, token, async () => stored, false);
  assert.equal(await inner("abc", true), "/x/preview/abc");
  assert.equal(await inner("abc", false), null);
  assert.equal(await inner(undefined, true), null);
});
