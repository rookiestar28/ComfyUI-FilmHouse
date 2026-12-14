// Runs the preview core on an export of scripts/export_parity_fixtures.py and measures it against the
// Python outputs. All figures are in 1/255 units.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The byte the render path would write for a float output.
const byte = (value) => Math.max(0, Math.min(255, Math.floor(value * 255 + 0.5)));

async function floats(directory, file, length) {
  const bytes = await readFile(join(directory, file));
  if (bytes.length !== length * 4) throw new Error(`${file}: ${bytes.length} bytes, expected ${length * 4}`);
  const values = new Float32Array(bytes.buffer, bytes.byteOffset, length);
  if (!values.every(Number.isFinite)) throw new Error(`${file}: a value is not finite`);
  return values;
}

function spread(values) {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

// Noise generators differ, so pixels say nothing: what each side added, per channel.
function statistics(input, preview, python, pixels) {
  return [0, 1, 2].map((channel) => {
    const added = (side) => Array.from({ length: pixels }, (_, i) => side(i * 3 + channel, i * 4 + channel) - input[i * 4 + channel]);
    return {
      preview: spread(added((_, p) => preview[p])),
      python: spread(added((q) => byte(python[q]))),
    };
  });
}

export async function compare(directory, applyPreviewEffect) {
  const { cases, schema } = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  const results = [];
  for (const entry of cases) {
    const { width, height, node_type: type, name, variant } = entry;
    const pixels = width * height;
    const rgb = await floats(directory, entry.input, pixels * 3);
    const mask = entry.mask ? await floats(directory, entry.mask, pixels) : null;
    const python = await floats(directory, entry.output, pixels * 3);
    const data = new Uint8ClampedArray(pixels * 4).fill(255);
    for (let i = 0; i < pixels; i++) data.set([byte(rgb[i * 3]), byte(rgb[i * 3 + 1]), byte(rgb[i * 3 + 2])], i * 4);
    const input = Uint8ClampedArray.from(data);
    const out = applyPreviewEffect({ data, width, height }, mask, entry.settings, type, { schema, scale: entry.scale ?? 1 });
    if (out.width !== width || out.height !== height || out.data.length !== pixels * 4) {
      throw new Error(`${type} ${name}: the preview has another size`);
    }
    const result = { node_type: type, name, variant };
    if (entry.stochastic) {
      result.stochastic = statistics(input, out.data, python, pixels);
    } else {
      let max = 0, sum = 0, unrounded = 0;
      for (let i = 0; i < pixels; i++) {
        for (let c = 0; c < 3; c++) {
          const got = out.data[i * 4 + c];
          const error = Math.abs(got - byte(python[i * 3 + c]));
          max = Math.max(max, error);
          sum += error;
          unrounded += Math.abs(got - 255 * python[i * 3 + c]);
        }
      }
      Object.assign(result, { max, mean: sum / (pixels * 3), mean_unrounded: unrounded / (pixels * 3) });
    }
    results.push(result);
  }
  return results;
}

const figure = (value) => value.toFixed(3).padStart(8);

export function report(results) {
  const lines = ["preview against the Python render, 1/255 units (Python rounded to 8 bits)"];
  const types = [...new Set(results.map((r) => r.node_type))];
  for (const type of types) {
    const own = results.filter((r) => r.node_type === type);
    lines.push("", type);
    for (const r of own) {
      const label = `  ${r.name} [${r.variant}]`.padEnd(52);
      if (r.stochastic) {
        const side = (s) => r.stochastic.map((c) => `${c[s].mean.toFixed(2)}±${c[s].std.toFixed(2)}`).join(" ");
        lines.push(`${label} added by preview ${side("preview")} | by python ${side("python")}`);
      } else {
        lines.push(`${label} max ${figure(r.max)}  mean ${figure(r.mean)}  (unrounded mean ${figure(r.mean_unrounded)})`);
      }
    }
  }
  lines.push("", "node type: worst max, worst case mean");
  for (const type of types) {
    const own = results.filter((r) => r.node_type === type);
    lines.push(own[0].stochastic
      ? `  ${type.padEnd(28)} stochastic: statistics only`
      : `  ${type.padEnd(28)} max ${figure(Math.max(...own.map((r) => r.max)))}  mean ${figure(Math.max(...own.map((r) => r.mean)))}`);
  }
  return lines.join("\n");
}
