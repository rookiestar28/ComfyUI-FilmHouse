// M3-02: the preview core against the Python render. The 15 deterministic types must stay within the
// tolerance; Film Grain has its own noise, so only its statistics are reported (M3-03).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadModules } from "./app_stand_in.mjs";
import { compare, report } from "./parity.mjs";

const { core, preview } = await loadModules();
const directory = process.env.FXMAX_PARITY_DIR;
const skip = !directory && "FXMAX_PARITY_DIR is not set (scripts/export_parity_fixtures.py writes it)";
const TOLERANCE = { max: 2, mean: 0.25 }; // 1/255 units

test("every deterministic case is within the tolerance of the render", { skip }, async () => {
  const results = await compare(directory, preview.applyPreviewEffect);
  assert.deepEqual(new Set(results.map((r) => r.node_type)), new Set(Object.keys(core.DEFAULT_SETTINGS_BY_TYPE)));
  console.log(report(results));
  await writeFile(join(directory, "report.json"), JSON.stringify(results, null, 1));
  const enforced = results.filter((r) => !r.stochastic);
  assert.equal(new Set(enforced.map((r) => r.node_type)).size, 15);
  const over = enforced.filter((r) => !(r.max <= TOLERANCE.max && r.mean <= TOLERANCE.mean))
    .map((r) => `${r.node_type} ${r.name} [${r.variant}]: max ${r.max}, mean ${r.mean.toFixed(3)}`);
  assert.deepEqual(over, []);
});

// The ruler itself, on an export made by hand.
test("errors are measured against the Python output rounded to a byte", async (t) => {
  const made = await mkdtemp(join(tmpdir(), "fxmax-parity-"));
  t.after(() => rm(made, { recursive: true, force: true }));
  const file = (name, values) => writeFile(join(made, name), Buffer.from(Float32Array.from(values).buffer));
  // Two gray pixels; the "Python" output is 0.4 above the first byte and 2 above the second.
  await file("in", [10, 10, 10, 20, 20, 20].map((v) => v / 255));
  await file("out", [10.4, 10.4, 10.4, 22, 22, 22].map((v) => v / 255));
  const entry = { node_type: "clarity", name: "made", variant: "nomask", settings: {}, width: 2, height: 1, input: "in", mask: null, output: "out" };
  await writeFile(join(made, "manifest.json"), JSON.stringify({ cases: [entry, { ...entry, name: "noise", stochastic: true }] }));

  const [plain, noise] = await compare(made, (image) => image);

  assert.deepEqual([plain.max, plain.mean], [2, 1]);
  assert.ok(Math.abs(plain.mean_unrounded - 1.2) < 1e-4);
  assert.deepEqual(noise.stochastic[0], { preview: { mean: 0, std: 0 }, python: { mean: 1, std: 1 } });
  assert.match(report([plain]), /made \[nomask\]\s+max\s+2\.000\s+mean\s+1\.000/);

  await file("out", [1, 2]);
  await assert.rejects(compare(made, (image) => image), /out: 8 bytes, expected 24/);
});
