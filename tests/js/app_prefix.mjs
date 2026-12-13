// Lane H6 of scripts/run_comfyui_e2e.py: the APP of a web directory, run against a real server behind a
// reverse proxy. It opens presets and both kinds of preview, and prints every URL it used with the
// server's answer.
//   node app_prefix.mjs <web dir> <server address> <path prefix> <preview token> <input image> <preset>
import { sep } from "node:path";
import { pathToFileURL } from "node:url";

import { loadApp } from "./app_stand_in.mjs";

const [web, address, prefix, token, input, preset] = process.argv.slice(2);
const requests = [];
const images = [];

let pending = 0;
const tracked = async (work) => {
  pending += 1;
  try { return await work(); } finally { pending -= 1; }
};
// The APP starts loads it does not await: wait until nothing has been in flight for a while.
const idle = async () => {
  for (let quiet = 0; quiet < 5; quiet = pending ? 0 : quiet + 1) await new Promise((r) => setTimeout(r, 20));
};

const fetch = (url, init = {}) => tracked(async () => {
  const response = await globalThis.fetch(address + url, init);
  requests.push({ method: init.method || "GET", url, status: response.status });
  return response;
});
const loadImage = (url) => tracked(async () => {
  // The exact preview's picture is a local object made from the render's answer.
  if (url.startsWith("blob:")) return (await (await globalThis.fetch(url)).blob()).size > 0;
  const response = await globalThis.fetch(address + url);
  await response.arrayBuffer();
  const found = response.ok && Boolean(response.headers.get("content-type")?.startsWith("image/"));
  images.push({ url, status: response.status, image: found });
  return found;
});

const { open } = await loadApp(pathToFileURL(web + sep));
const options = { apiBase: prefix, fetch, loadImage, preset };

// The preview of a finished run, then New, Save and Delete.
const first = await open("Orion4D_FXMax_Clarity", { ...options, token });
await idle();
for (const button of first.overlay.all("ppx-secondary")) {
  button.click();
  await idle();
}

// A connected Load Image node.
const source = { id: 3, type: "LoadImage", widgets: [{ name: "image", value: input }] };
const graph = { links: { 1: { origin_id: 3 } }, getNodeById: (id) => (id === 3 ? source : null), setDirtyCanvas() {} };
await open("Orion4D_FXMax_Clarity", { ...options, graph, inputs: [{ name: "image", link: 1 }] });
await idle();

console.log(JSON.stringify({ requests, images }));
