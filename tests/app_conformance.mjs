// The design conformance run.
//
// It drives an installed Chrome or Edge over the DevTools protocol with Node's own WebSocket: no Playwright, no npm,
// no pip. The browser runs with a throwaway profile, a window of 1480 x 900 and every host but 127.0.0.1 unreachable.
// It reads tests/app_design_spec.json and asserts, in the running APP, every role that has a selector there:
// computed styles (the expected value is assigned to a probe element and read back, so colors, shadows and gradients
// compare in the browser's own serialization), the named geometry, the glass roles, the reduced-transparency
// fallback, and the first resolved font.
//
//   node tests/app_conformance.mjs --mode stub --out <dir>              the APP against a stand-in server (no ComfyUI)
//   node tests/app_conformance.mjs --mode host --url <url> --out <dir>  the APP in the isolated --serve host
//   node tests/app_conformance.mjs --mode boards --boards <dir> --pair <png> --out <dir>
//                                                                       the design boards in <dir>, compared with an APP capture; only with --boards
//   ... --mode host --scenarios --node-ids shared        every scenario's nodes restart at id 1, so an unrun node can meet an earlier run
//   ... --mode host --scenarios --scenario 08            the two-workflow scenarios 08a-08d, host only
//
// Every capture is taken after a DOM assertion of its state, and its sha256 goes into manifest.json. The run exits 1
// when any assertion fails. It never connects to port 8188.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
// The upstream names are not spelled in a tracked file: the local, git-ignored pattern file holds them (no file: no check).
const NAMES_FILE = join(ROOT, ".planning", "release_names_pattern.txt");
const UPSTREAM = existsSync(NAMES_FILE) ? new RegExp(readFileSync(NAMES_FILE, "utf8").trim(), "i") : null;
const OWNER_PORT = 8188;

const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
  if (arg.startsWith("--")) pairs.push([arg.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? "true" : all[i + 1]]);
  return pairs;
}, []));
const mode = options.mode ?? "stub";
// --web-root <dir>: serve the APP files from another directory (the base's copies, for the red run). --expect-red: a
// missing element is a recorded failure, not a crash, so the run on the base ends with its list of failures.
const WEB = resolve(options["web-root"] ?? join(ROOT, "web"));
const expectRed = options["expect-red"] === "true";
// Without --out the evidence goes to .tmp/evidence/<yymmdd>-app-conformance/<HHMMSS> (git-ignored).
const stamp = new Date();
const two = (n) => String(n).padStart(2, "0");
const day = `${two(stamp.getFullYear() % 100)}${two(stamp.getMonth() + 1)}${two(stamp.getDate())}`;
const time = `${two(stamp.getHours())}${two(stamp.getMinutes())}${two(stamp.getSeconds())}`;
const out = resolve(options.out ?? join(ROOT, ".tmp", "evidence", `${day}-app-conformance`, time));
mkdirSync(out, { recursive: true });
const SPEC_FILE = join(HERE, "app_design_spec.json");
const spec = JSON.parse(readFileSync(SPEC_FILE, "utf8"));
const specHash = `sha256:${createHash("sha256").update(readFileSync(SPEC_FILE)).digest("hex")}`;

// ---------------------------------------------------------------- a minimal PNG, for the stand-in server

function png(width, height, pixel) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) raw.set(pixel(x, y), row + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const scene = (invert) => png(1024, 576, (x, y) => {
  const v = [Math.round((x / 1023) * 255), Math.round((y / 575) * 255), Math.round(255 - (x / 1023) * 160)];
  return invert ? v.map((c) => 255 - c) : v;
});

// ---------------------------------------------------------------- the stand-in server (stub mode)

const SCHEMA = readFileSync(join(HERE, "schema_snapshot.json"), "utf8");
const TOKEN = "S".repeat(22);
// States the boards draw that need the server to answer badly: `/__stub?render=429` makes the exact render (a POST) answer 429
// ("Server busy"), `render=500` a failure; `/__stub?render=` restores it. `detail` does the same for the stored full-resolution
// region (a GET of the preview route with `region`).
const flags = { render: 0, detail: 0, delay: 0 }; // delay: milliseconds the exact render waits (the status bar's spinner)

function stubServer() {
  const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html" };
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const send = (status, type, body) => { response.writeHead(status, { "content-type": type, "cache-control": "no-store" }); response.end(body); };
    const json = (value, status = 200) => send(status, "application/json", JSON.stringify(value));
    if (url.pathname === "/") return send(200, "text/html", STUB_PAGE);
    if (url.pathname === "/__stub") {
      for (const key of Object.keys(flags)) if (url.searchParams.has(key)) flags[key] = Number(url.searchParams.get(key)) || 0;
      return json({ success: true, ...flags });
    }
    if (url.pathname.startsWith("/web/")) {
      const file = join(WEB, url.pathname.slice(5));
      if (!existsSync(file) || !file.startsWith(WEB)) return send(404, "text/plain", "no");
      return send(200, types[file.slice(file.lastIndexOf("."))] ?? "text/plain", readFileSync(file));
    }
    if (url.pathname === "/api/filmhouse/schema") return send(200, "application/json", SCHEMA);
    if (url.pathname.startsWith("/api/filmhouse/preview/")) {
      if (url.pathname.endsWith("/status")) return json({ success: true, width: 1920, height: 1080 });
      if (url.searchParams.get("kind") === "mask") return send(404, "text/plain", "no mask");
      const answer = () => (url.searchParams.has("region") && flags.detail ? send(flags.detail, "text/plain", "stub failure") : send(200, "image/png", scene(false)));
      return url.searchParams.has("region") && flags.delay ? setTimeout(answer, flags.delay) : answer();
    }
    if (url.pathname.startsWith("/api/filmhouse/render/")) {
      // The full-resolution tile is a render request that carries a region; `detail` fails that one, `render` fails the exact render.
      let posted = "";
      request.on("data", (chunk) => { posted += chunk; });
      request.on("end", () => {
        const tile = posted.includes('"region"');
        const failure = tile ? flags.detail || flags.render : flags.render;
        const answer = () => (failure ? send(failure, "text/plain", "stub failure") : send(200, "image/png", scene(true)));
        return flags.delay ? setTimeout(answer, flags.delay) : answer();
      });
      return;
    }
    if (url.pathname === "/api/view") return send(200, "image/png", scene(false));
    if (url.pathname.startsWith("/api/filmhouse/presets/") || url.pathname.startsWith("/api/filmhouse/preset/")) {
      const type = url.pathname.split("/")[4] ?? "sharpness";
      const list = ["Landscape Max", "Soft Portrait", "Street Crisp", "Night Detail", "Clean Web", "My Look"];
      return json({
        success: true, name: decodeURIComponent(url.pathname.split("/")[5] ?? "Landscape Max"), type, presets: list,
        sources: Object.fromEntries(list.map((name) => [name, { source: name === "My Look" ? "user" : "bundled" }])), settings: {},
      });
    }
    return send(404, "text/plain", "unknown route");
  });
  return new Promise((resolveServer) => server.listen(0, "127.0.0.1", () => resolveServer(server)));
}

// The page of the stub mode: the real APP source, as app_stand_in.mjs builds it, in a real browser.
const STUB_PAGE = `<!doctype html><meta charset="utf-8"><title>APP stand-in</title>
<style>html,body{margin:0;height:100%;background:#000}</style>
<script type="module">
import * as ui from "/web/filmhouse_ui_core.js";
import * as preview from "/web/filmhouse_preview_core.js";
const text = await (await fetch("/web/filmhouse.js")).text();
const imported = new Set([...text.matchAll(/^import\\s+\\{([^}]*)\\}\\s+from\\s+"\\.\\/[^"]+";/gm)].flatMap(([, list]) => list.split(",").map((n) => n.trim()).filter(Boolean)));
const source = text.replace(/^import\\s[\\s\\S]*?from\\s+"[^"]+";\\n/gm, "");
const bound = Object.fromEntries(Object.entries({ ...ui, ...preview }).filter(([name]) => imported.has(name)));
let extension;
const apiURL = (route) => (route.startsWith("/api") ? "" : "/api") + route;
const api = { api_base: "", apiURL, fetchApi: (route, init) => fetch(apiURL(route), init) };
const app = { nodeOutputs: {}, canvas: {}, graph: { setDirtyCanvas() {}, change() {}, getNodeById: () => null, links: {} }, registerExtension(value) { extension = value; } };
const names = { ...bound, api, app, confirm: () => true, prompt: () => "Mine" };
const [openApp] = new Function(...Object.keys(names), source + "\\nreturn [openSharpnessApp];")(...Object.values(names));
// loader: {type, title, id, widgets} replaces the default Load Image. A video file named .gif is shown through an image
// element (the APP's own rule), so the stand-in server can play an "approximate" video frame (give the loader a start_time);
// a .mp4 cannot be decoded here, which is the codec fallback; a loader with no file widget is a node with no frames until a run.
window.__open = async (comfyClass, { link = true, token = true, file = "landscape_0412.png", id = 12, loader: custom = null } = {}) => {
  const loader = custom
    ? { id: custom.id ?? 31, type: custom.type, title: custom.title ?? custom.type, widgets: custom.widgets ?? [] }
    : { id: 3, type: "LoadImage", title: "Load Image", widgets: [{ name: "image", value: file }] };
  const graph = { links: { 1: { origin_id: loader.id } }, getNodeById: (n) => (n === loader.id ? loader : null), setDirtyCanvas() {}, change() {} };
  loader.graph = graph;
  const node = { id, comfyClass, graph, inputs: link ? [{ name: "image", link: 1 }] : [], setDirtyCanvas() {},
    widgets: [{ name: "preset", value: "Landscape Max", options: { values: [] } }, { name: "raw_settings", value: "" }] };
  if (token) {
    class NodeType {}
    await extension.beforeRegisterNodeDef(NodeType, { name: comfyClass });
    NodeType.prototype.onExecuted.call(node, { filmhouse_preview: [{ token: ${JSON.stringify(TOKEN)} }] });
  }
  await openApp(node);
};
window.__ready = true;
</script>`;

// ---------------------------------------------------------------- Chrome over the DevTools protocol

function findBrowser() {
  const candidates = [
    options.chrome, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("no Chrome or Edge found; pass --chrome <path>");
  return found;
}

async function launch() {
  const profile = join(tmpdir(), `app-conformance-profile-${randomBytes(6).toString("hex")}`);
  mkdirSync(profile, { recursive: true });
  const args = [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1560,1000", "--hide-scrollbars",
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
    "--force-device-scale-factor=1", "--lang=en-US", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank",
  ];
  const child = spawn(findBrowser(), args, { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i += 1) await new Promise((r) => setTimeout(r, 100));
  if (!existsSync(portFile)) throw new Error("the browser did not open a DevTools port");
  const [port] = readFileSync(portFile, "utf8").split("\n");
  return { child, port: Number(port), profile };
}

class Cdp {
  constructor(url) {
    this.next = 1;
    this.pending = new Map();
    this.listeners = [];
    this.timeoutMs = 0; // 0: a call may wait for ever (all scenarios but 08); scenario08 sets it so that a stall becomes an error
    this.socket = new WebSocket(url);
    this.ready = new Promise((ok, fail) => { this.socket.onopen = ok; this.socket.onerror = () => fail(new Error("DevTools socket failed")); });
    this.socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const handler = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) handler.fail(new Error(`${message.error.message}`)); else handler.ok(message.result);
      } else for (const listener of this.listeners) listener(message);
    };
  }
  send(method, params = {}) {
    const id = this.next++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => {
      const timer = this.timeoutMs > 0 ? setTimeout(() => { this.pending.delete(id); fail(new Error(`${method} timed out after ${this.timeoutMs} ms`)); }, this.timeoutMs) : null;
      this.pending.set(id, { ok: (value) => { clearTimeout(timer); ok(value); }, fail: (error) => { clearTimeout(timer); fail(error); } });
    });
  }
  async evaluate(expression) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
}

// ---------------------------------------------------------------- what the page reports

// Runs inside the page: the computed values of one role's selector, the expected values normalized by the browser.
const MEASURE = `(({ selector, css, tokens }) => {
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);
  const resolveToken = (value) => String(value).replace(/token:(\\w+)/g, (_, name) => tokens[name]);
  const kebab = (name) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  const style = getComputedStyle(el);
  const result = { found: true, checks: [], skipped: [] };
  for (const [name, expected] of Object.entries(css)) {
    // Grid tracks compute to used sizes; the geometry checks measure those.
    if (typeof expected !== "string" || name === "gridTemplateColumns") { result.skipped.push(name); continue; }
    // An \`auto\` margin has no computed value to compare (the probe resolves it to 0); it is asserted by symmetry and centring.
    if (expected === "auto" && /^margin(Left|Right)$/.test(name)) { result.auto = true; continue; }
    const text = resolveToken(expected);
    // A border width computes to 0 without a border style, so the probe gets one for those properties only: in a page that
    // sets border-box (the ComfyUI frontend does), a border on a probe that measures the width would widen its computed width.
    probe.style.cssText = "position:absolute;visibility:hidden" + (/^border.*Width$/.test(name) ? ";border-style:solid" : "");
    probe.style.setProperty(kebab(name), text);
    const wanted = probe.style.getPropertyValue(kebab(name)) === "" ? null : getComputedStyle(probe).getPropertyValue(kebab(name));
    // A value the browser rejects is prose in the table (a note on the role), not an assertion.
    if (wanted === null) { result.skipped.push(name); continue; }
    result.checks.push({ name, expected: text, wanted, actual: style.getPropertyValue(kebab(name)) });
  }
  probe.remove();
  const box = el.getBoundingClientRect();
  if (result.auto) {
    const parent = el.parentElement, pr = parent.getBoundingClientRect(), ps = getComputedStyle(parent);
    const left = pr.left + parseFloat(ps.borderLeftWidth) + parseFloat(ps.paddingLeft);
    const right = pr.right - parseFloat(ps.borderRightWidth) - parseFloat(ps.paddingRight);
    result.autoMargins = { marginLeft: parseFloat(style.marginLeft), marginRight: parseFloat(style.marginRight), centre: box.x + box.width / 2, parentCentre: (left + right) / 2 };
  }
  result.box = { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
  return result;
})`;

// ---------------------------------------------------------------- the states and the checks

const checks = [];
const consoleLines = [];
const record = (id, ok, detail) => { checks.push({ id, ok, detail }); if (!ok) console.log(`FAIL ${id}: ${detail}`); };
const capture = [];

// --mode boards --boards <dir> --pair <APP capture png>: renders each board of the design folder on file:// (the network
// is blocked), writes B0x-board.png and hashes, and for the Main board composes the side-by-side and the overlay pair with
// the APP capture. It runs only with --boards: the design boards are not part of the repository.

const BOARDS = ["Main", "FilmGrain", "States", "Foundations", "Curves", "PhotoFilter", "InputRow"];
async function renderBoards(cdp) {
  if (!options.boards || options.boards === "true") throw new Error("--mode boards needs --boards <dir>, the folder with the design boards");
  const dir = resolve(options.boards);
  for (const [index, name] of BOARDS.entries()) {
    const file = join(dir, `${name}.dc.html`);
    await cdp.send("Page.navigate", { url: pathToFileURL(file).href });
    await new Promise((r) => setTimeout(r, 700));
    const size = await cdp.evaluate(`(() => { const r = document.querySelector(".r")?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null; })()`);
    const bytes = Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: size?.w ?? 1480, height: size?.h ?? 900, scale: 1 } })).data, "base64");
    const out_ = `B0${index + 1}-board.png`;
    writeFileSync(join(out, out_), bytes);
    capture.push({ board: `0${index + 1}`, state: "board render", file: out_, sha256: createHash("sha256").update(bytes).digest("hex"), source: `${name}.dc.html`, size });
    record(`board 0${index + 1} renders`, Boolean(size), JSON.stringify(size));
    if ([0, 4, 5].includes(index)) { // the frame of the picture on the Main, Curves and PhotoFilter boards, by the function the APP runs
      const frame = await cdp.evaluate(`(() => { const d = [...document.querySelectorAll("div")].find((e) => { const s = getComputedStyle(e); return s.outlineStyle === "solid" && s.borderTopLeftRadius === "4px" && e.getBoundingClientRect().width >= 900; }); if (!d) return null; const r = d.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
      if (!frame) record(`board 0${index + 1}: pictureFrame element`, false, "no div with a solid outline and radius 4");
      else {
        // The board declares the frame in CSS (its render hides the outline under the positioned svg), so the declared values are
        // asserted on the frame element, and the corner pixels are checked as on the APP. The ring pixel check (b) is the APP's.
        const declared = await cdp.evaluate(`(() => { const d = [...document.querySelectorAll("div")].find((e) => { const s = getComputedStyle(e); return s.outlineStyle === "solid" && s.borderTopLeftRadius === "4px" && e.getBoundingClientRect().width >= 900; }); const s = getComputedStyle(d); return { radius: s.borderTopLeftRadius, outline: [s.outlineWidth, s.outlineStyle, s.outlineColor].join(" "), offset: s.outlineOffset, overflow: s.overflow }; })()`);
        for (const [name, want, got] of [["borderTopLeftRadius", "4px", declared.radius], ["outline", "1px solid rgba(255, 255, 255, 0.1)", declared.outline], ["outlineOffset", "-1px", declared.offset], ["overflow", "hidden", declared.overflow]]) {
          record(`board 0${index + 1}: pictureFrame.${name} (declared)`, got === want, `expected ${want}, got ${got}`);
        }
        await checkPictureFrame(cdp, `board 0${index + 1}`, { x0: Math.round(frame.x), y0: Math.round(frame.y), x1: Math.round(frame.x + frame.width), y1: Math.round(frame.y + frame.height) }, { ring: false });
      }
    }
  }
  if (!options.pair) return;
  const app = readFileSync(resolve(options.pair)).toString("base64");
  const board = readFileSync(join(out, "B01-board.png")).toString("base64");
  await cdp.send("Page.navigate", { url: "about:blank" });
  const composed = await cdp.evaluate(`(async () => {
    const load = (data) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = "data:image/png;base64," + data; });
    const [b, a] = [await load(${JSON.stringify(board)}), await load(${JSON.stringify(app)})];
    const make = (w, h, draw) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"); draw(x); return c; };
    const side = make(b.width * 2 + 20, b.height, (x) => { x.fillStyle = "#000"; x.fillRect(0, 0, 4000, 4000); x.drawImage(b, 0, 0); x.drawImage(a, b.width + 20, 0); });
    const overlay = make(b.width, b.height, (x) => { x.drawImage(b, 0, 0); x.globalAlpha = 0.5; x.drawImage(a, 0, 0); });
    let mean = 0;
    const diff = make(b.width, b.height, (x) => { x.drawImage(b, 0, 0); x.globalCompositeOperation = "difference"; x.drawImage(a, 0, 0); });
    const pixels = diff.getContext("2d").getImageData(0, 0, b.width, b.height).data;
    for (let i = 0; i < pixels.length; i += 4) mean += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    return { side: side.toDataURL("image/png"), overlay: overlay.toDataURL("image/png"), diff: diff.toDataURL("image/png"), meanDiff: mean / (pixels.length / 4), size: [b.width, b.height, a.width, a.height] };
  })()`);
  for (const [key, label] of [["side", "B01-pair-side-by-side.png"], ["overlay", "B01-pair-overlay.png"], ["diff", "B01-pair-difference.png"]]) {
    const bytes = Buffer.from(composed[key].split(",")[1], "base64");
    writeFileSync(join(out, label), bytes);
    capture.push({ board: "01", state: label, file: label, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  record("pair images have the same size", composed.size[0] === composed.size[2] && composed.size[1] === composed.size[3], JSON.stringify(composed.size));
  capture.push({ board: "01", state: "mean absolute difference per channel, 0-255", value: composed.meanDiff });
}

async function main() {
  const server = mode === "stub" ? await stubServer() : null;
  const base = mode === "stub" ? `http://127.0.0.1:${server.address().port}` : options.url;
  if (mode === "host" && !base) throw new Error("--mode host needs --url");
  if (base && new URL(base).port === String(OWNER_PORT)) throw new Error("port 8188 is the owner's host; this run never connects to it");
  const { child, port, profile } = await launch();
  let cdp;
  try {
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    cdp.listeners.push((m) => { if (m.method === "Runtime.exceptionThrown" && consoleLines.length < 400) consoleLines.push(`exception: ${(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? "").slice(0, 300)}`); });
    cdp.listeners.push((m) => { if (m.method === "Runtime.consoleAPICalled" && consoleLines.length < 400) consoleLines.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`); });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1560, height: 1000, deviceScaleFactor: 1, mobile: false });
    if (mode === "host") await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }); // :focus needs a focused page; the real frontend is not the stand-in
    if (mode === "boards") await renderBoards(cdp);
    else if (options.scenarios === "true" && mode === "stub") await runScenarios(cdp, base); // the other boards, one scenario each (--scenarios [--scenario 05,06])
    else if (options.opentypes === "true" && mode === "host") { await navigateHost(cdp, base); await hostPrepare(cdp, options.renderer ?? "canvas"); await openAllTypes(cdp); }
    else if (options.scenarios === "true" && mode === "host") { await navigateHost(cdp, base); await hostPrepare(cdp, options.renderer ?? "canvas"); await runScenarios(cdp, base); }
    else await runApp(cdp, base);
  } catch (error) {
    if (mode === "host") {
      // What a person would have seen, for the record of a failed host run.
      try { writeFileSync(join(out, "host-failure.png"), Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png" })).data, "base64")); } catch {}
      writeFileSync(join(out, "host-console.log"), consoleLines.join("\n"));
    }
    if (!expectRed) throw error;
    record("run", false, `the run stopped: ${String(error.message).split("\n")[0]}`);
  } finally {
    cdp?.socket.close();
    child.kill();
    server?.close();
  }
  const failed = checks.filter((c) => !c.ok);
  writeFileSync(join(out, "results.json"), JSON.stringify({ mode, spec: specHash, checks, captures: capture }, null, 2));
  console.log(`${checks.length - failed.length}/${checks.length} checks pass; ${capture.length} captures; out ${out}`);
  process.exitCode = failed.length ? 1 : 0;
}

async function navigateHost(cdp, base) { await cdp.send("Page.navigate", { url: base + "/" }); }

async function runApp(cdp, base) {
  await cdp.send("Page.navigate", { url: base + "/" });
  if (mode === "stub") {
    for (let i = 0; i < 100 && !(await cdp.evaluate("window.__ready === true")); i += 1) await new Promise((r) => setTimeout(r, 100));
    await cdp.evaluate(`window.__open("FilmHouse_Sharpness")`);
    for (let i = 0; i < 100 && !(await cdp.evaluate(`document.querySelector(".ppx-parity:not([hidden])")?.textContent?.startsWith("Exact") ?? false`)); i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }
  } else {
    await openInHost(cdp, options.renderer ?? "canvas");
  }
  await setBoard01State(cdp);
  await board01(cdp);
}

// The Main board's state: Texture open with Strength 1.6 (clamped, with its notice); Unsharp mask edited, so its closed row says
// Changed; Clarity, Unsharp mask, Smart sharpen and High pass closed (Mask is closed by default); General is always open.
async function setBoard01State(cdp) {
  try {
    await cdp.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const section = (title) => [...document.querySelectorAll(".ppx-section")].find((s) => s.querySelector(".ppx-section-title").textContent === title);
      const enter = (input, value) => {
        input.focus(); input.value = value; input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      };
      enter(section("Unsharp mask").querySelector(".ppx-num"), "1.5");
      await wait(50);
      enter(section("Texture").querySelector(".ppx-num"), "1.6");
      await wait(50);
      for (const title of ["Clarity", "Unsharp mask", "Smart sharpen", "High pass"]) section(title).querySelector(".ppx-section-head").click();
      await wait(50);
      document.activeElement?.blur();
    })()`);
  } catch (error) {
    if (!expectRed) throw error;
    record("state setup", false, `the Main board's state could not be set: ${String(error.message).split("\n")[0]}`);
  }
  await new Promise((r) => setTimeout(r, 1800));
}

// Host mode: the real ComfyUI frontend. Builds LoadImage -> Sharpness, runs the workflow once so the node holds a preview
// token, then presses the node's "Open APP" button. `renderer` is "canvas" (classic) or "nodes2" (Comfy.VueNodes.Enabled).
const untilIn = async (cdp, expression, what, seconds = 60) => {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await cdp.evaluate(expression).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
};
// What else is on the page of the real frontend: its own dialogs set `pointer-events: none` on the body, and that is what a press or a
// focus meets. Recorded as evidence, never worked around.
async function layers(cdp, tag) {
  console.log(`layers ${tag}:`, await cdp.evaluate(`JSON.stringify({ bodyStyle: document.body.getAttribute("style"), dialogs: [...document.querySelectorAll("[role=dialog],[role=alertdialog],.p-dialog-mask,[data-dismissable-layer]")].map((e) => e.tagName + "." + String(e.className).slice(0, 40) + " | " + (e.textContent || "").replace(/\\s+/g, " ").slice(0, 160)), sidebar: !!document.querySelector("nav"), active: document.activeElement ? document.activeElement.tagName + "." + String(document.activeElement.className).slice(0, 50) : null })`));
}

async function hostPrepare(cdp, renderer) {
  const until = (expression, what, seconds) => untilIn(cdp, expression, what, seconds);
  await until(`Boolean(window.app?.graph && window.LiteGraph)`, "the ComfyUI frontend", 30);
  // The isolated host's own user directory: one user preset, so the destructive face can be measured.
  await cdp.evaluate(`fetch("/api/filmhouse/preset/sharpness/My%20Look", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings: {} }) }).then((r) => r.status)`);
  await cdp.evaluate(`(async () => { for (const id of ["Comfy.TutorialCompleted", "Comfy.Release.Status"]) { try { await window.app.extensionManager.setting.set(id, id === "Comfy.TutorialCompleted" ? true : "skipped"); } catch {} } })()`);
  await cdp.evaluate(`(async () => {
    const wantVue = ${renderer === "nodes2"};
    const set = window.app.extensionManager?.setting?.set ?? window.app.ui?.settings?.setSettingValue;
    if (!set) throw new Error("no setting API for the renderer");
    await set.call(window.app.extensionManager?.setting ?? window.app.ui.settings, "Comfy.VueNodes.Enabled", wantVue);
  })()`);
  await layers(cdp, "after prepare");
  // A fresh isolated install opens the frontend's own Templates dialog. While a modal is open the frontend sets `pointer-events: none` on
  // the body and keeps focus inside the dialog, so no press or focus reaches any page element, the APP's included (evidence: the layers
  // lines of c2-host/dev6). A person closes it first, with Escape; so does the driver, through the real key path, and says so.
  for (let i = 0; i < 4; i += 1) {
    if (!(await cdp.evaluate(`document.body.style.pointerEvents === "none" || !!document.querySelector("[role=dialog]")`))) break;
    await key(cdp, "Escape", "Escape");
    await sleep(700);
  }
  await layers(cdp, "after closing the frontend's own dialog with Escape");
}
async function openInHost(cdp, renderer) {
  const until = (expression, what, seconds) => untilIn(cdp, expression, what, seconds);
  await hostPrepare(cdp, renderer);
  await cdp.evaluate(`(() => {
    const { app, LiteGraph } = window;
    app.graph.clear();
    const loader = LiteGraph.createNode("LoadImage");
    const sharp = LiteGraph.createNode("FilmHouse_Sharpness");
    const save = LiteGraph.createNode("SaveImage");
    for (const node of [loader, sharp, save]) app.graph.add(node);
    loader.widgets.find((w) => w.name === "image").value = "filmhouse_rgb_basic.png";
    loader.connect(0, sharp, 0);
    sharp.connect(0, save, 0);
    window.__sharp = sharp;
  })()`);
  await cdp.evaluate(`window.app.queuePrompt(0)`);
  await until(`Boolean(window.app.nodeOutputs?.[window.__sharp.id]?.filmhouse_preview?.[0]?.token)`, "the run's preview token", 80);
  await cdp.evaluate(`window.__sharp.widgets.find((w) => w.name === "Open APP").callback()`);
  await until(`document.querySelector(".ppx-parity:not([hidden])")?.textContent?.startsWith("Exact") ?? false`, "the exact preview", 30);
  await new Promise((r) => setTimeout(r, 1500));
}


async function measureRole(cdp, role, entry, scenario = "01") {
  const selector = entry.selector;
  const tag = scenario === "01" ? "" : `${scenario}:`; // the Main board keeps its original names
  // A role states its box shadow or mask beside its css: they are assertions too.
  const css = { ...entry.css, ...(entry.boxShadow ? { boxShadow: entry.boxShadow } : {}), ...(entry.maskImage ? { maskImage: entry.maskImage } : {}) };
  // Only properties a computed style can answer; the table's prose and structural entries are skipped by the measure.
  for (const name of entry.excused?.properties ?? []) delete css[name]; // the native select; geometry checks follow
  const measured = await cdp.evaluate(`${MEASURE}(${JSON.stringify({ selector, css, tokens: spec.tokens })})`);
  if (!measured.found) { record(`${tag}role:${role}`, false, `no element for ${selector}`); return; }
  if (measured.autoMargins) {
    const m = measured.autoMargins;
    record(`${tag}${role}.marginAuto.symmetric`, Math.abs(m.marginLeft - m.marginRight) <= 0.5, `${selector}: marginLeft ${m.marginLeft}, marginRight ${m.marginRight}`);
    record(`${tag}${role}.marginAuto.centred`, Math.abs(m.centre - m.parentCentre) <= 0.5, `${selector}: centre ${m.centre}, parent content centre ${m.parentCentre}`);
  }
  for (const c of measured.checks) {
    const norm = (value) => String(value).replace(/\s+/g, " ").trim();
    record(`${tag}${role}.${c.name}`, norm(c.wanted) === norm(c.actual), `${selector}: expected ${norm(c.wanted)}, got ${norm(c.actual)}`);
  }
  // A role that lists its keys (the compare group, the tool keys) is asserted on the labels of its buttons, in order.
  if (Array.isArray(entry.css?.keys)) {
    const labels = await cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].flatMap((g) => [...g.querySelectorAll("button")].map((b) => (b.textContent || b.getAttribute("aria-label") || "").trim()))`);
    record(`${tag}${role}.keys`, JSON.stringify(labels) === JSON.stringify(entry.css.keys), `${selector}: expected ${JSON.stringify(entry.css.keys)}, got ${JSON.stringify(labels)}`);
  }
}

// The picture's frame (radius 4, a 1 px rgba(255,255,255,.1) ring) is drawn, so it is asserted on pixels. One function for the
// boards and the APP: it takes the frame's bounds (page pixels, whole numbers) and reads a CDP screenshot clip of it. The bounds
// never come from the ring. See the note of the role `pictureFrame` in the spec.
async function pixelsAt(cdp, b64, points) {
  return cdp.evaluate(`(async () => {
    const blob = await (await fetch("data:image/png;base64," + ${JSON.stringify(b64)})).blob();
    const bitmap = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bitmap.width, bitmap.height), x = c.getContext("2d");
    x.drawImage(bitmap, 0, 0);
    return ${JSON.stringify(points)}.map(([px, py]) => Array.from(x.getImageData(px, py, 1, 1).data));
  })()`);
}
async function checkPictureFrame(cdp, id, b, { ring = true } = {}) {
  const W = b.x1 - b.x0, H = b.y1 - b.y0, pad = 2;
  const clip = { x: Math.max(0, b.x0 - pad), y: Math.max(0, b.y0 - pad), width: W + 2 * pad, height: H + 2 * pad, scale: 1 };
  const shot = (await cdp.send("Page.captureScreenshot", { format: "png", clip })).data;
  const ox = b.x0 - clip.x, oy = b.y0 - clip.y; // the frame's top left inside the clip
  const at = (x, y) => [ox + x, oy + y];
  const names = [], points = [];
  const add = (name, x, y) => { names.push(name); points.push(at(x, y)); };
  const corners = [["TL", 0, 0, 8, 0], ["TR", W - 1, 0, W - 9, 0], ["BL", 0, H - 1, 8, H - 1], ["BR", W - 1, H - 1, W - 9, H - 1]];
  for (const [name, x, y, ex, ey] of corners) { add(`corner ${name}`, x, y); add(`edge beside ${name}`, ex, ey); }
  const along = (size, fractions) => fractions.map((f) => Math.round(size * f));
  // Candidates every 5% from 10% to 90% (the split line and handle sit at 50%, labels in the first 60 px: both skipped); the ring is
  // asserted where the picture is locally flat, i.e. the two pixels inside differ by at most 3 (a picture with an edge there cannot
  // show a 0.9 x + 25.5 ring); at least 4 flat points per edge are needed or the check fails.
  const frac = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
  for (const x of along(W, frac)) { add(`top ${x}`, x, 0); add(`top ${x} in`, x, 1); add(`top ${x} in2`, x, 2); add(`bottom ${x}`, x, H - 1); add(`bottom ${x} in`, x, H - 2); add(`bottom ${x} in2`, x, H - 3); }
  for (const y of along(H, frac)) { add(`left ${y}`, 0, y); add(`left ${y} in`, 1, y); add(`left ${y} in2`, 2, y); add(`right ${y}`, W - 1, y); add(`right ${y} in`, W - 2, y); add(`right ${y} in2`, W - 3, y); }
  // Page elements that float over the picture (the toolbar's glass blurs what is behind it, 24 px beyond its box) are not the picture:
  // a sample there is skipped and said so. Measured: on the real host the toolbar covers the top edge from 319 to 745 px.
  const over = await cdp.evaluate(`(() => { const e = document.querySelector(".ppx-toolbar"); if (!e) return null; const r = e.getBoundingClientRect(); return { x0: r.left - 24, x1: r.right + 24, y0: r.top - 24, y1: r.bottom + 24 }; })()`);
  const covered = (name) => {
    const m = /^(top|bottom|left|right) (\d+)$/.exec(name);
    if (!m || !over) return false;
    const n = Number(m[2]);
    const [px, py] = m[1] === "top" ? [b.x0 + n, b.y0] : m[1] === "bottom" ? [b.x0 + n, b.y1 - 1] : m[1] === "left" ? [b.x0, b.y0 + n] : [b.x1 - 1, b.y0 + n];
    return px >= over.x0 && px <= over.x1 && py >= over.y0 && py <= over.y1;
  };
  const px = await pixelsAt(cdp, shot, points);
  const v = Object.fromEntries(names.map((n, i) => [n, px[i]]));
  const fmt = (n) => `${n}=${v[n].slice(0, 3).join(",")}`;
  const cornerFacts = corners.map(([name]) => {
    const diff = Math.max(...[0, 1, 2].map((k) => Math.abs(v[`corner ${name}`][k] - v[`edge beside ${name}`][k])));
    return { name, diff };
  });
  record(`${id}: pictureFrame corners are rounded`, cornerFacts.every((c) => c.diff > 12),
    `${W} x ${H} at ${b.x0},${b.y0}; ${cornerFacts.map((c) => `${c.name} diff ${c.diff} (${fmt(`corner ${c.name}`)}; ${fmt(`edge beside ${c.name}`)})`).join("; ")}`);
  if (!ring) return; // A board's render hides its own outline under the positioned svg; its declared CSS is asserted instead
  const rows = [], flatCount = { top: 0, bottom: 0, left: 0, right: 0 };
  let worst = 0;
  for (const n of names.filter((n) => /^(top|bottom|left|right) \d+$/.test(n))) {
    const inner = v[`${n} in`], outer = v[n], deeper = v[`${n} in2`];
    if (covered(n)) { rows.push(`${n}: under the toolbar, skipped`); continue; }
    const flat = [0, 1, 2].every((k) => Math.abs(inner[k] - deeper[k]) <= 3);
    if (!flat) { rows.push(`${n}: not flat (${inner.slice(0, 3)} then ${deeper.slice(0, 3)}), skipped`); continue; }
    flatCount[n.split(" ")[0]] += 1;
    const diffs = [0, 1, 2].map((k) => Math.abs(outer[k] - (0.9 * inner[k] + 25.5)));
    worst = Math.max(worst, ...diffs);
    rows.push(`${n}: ring ${outer.slice(0, 3)} vs 0.9 x ${inner.slice(0, 3)} + 25.5 (max diff ${Math.max(...diffs).toFixed(1)})`);
  }
  const enough = Object.values(flatCount).every((c) => c >= 4);
  record(`${id}: pictureFrame ring is 1 px of rgba(255,255,255,.1)`, enough && worst <= 6, `worst ${worst.toFixed(1)} of 6; flat points per edge ${JSON.stringify(flatCount)} (4 needed); (c) skipped, no unframed reference; ${rows.join("; ")}`);
}
// The APP's bounds: the stage canvas box with the picture (its size is in the status bar) fitted, then rounded to whole pixels.
async function appFrame(cdp, id) {
  const b = await cdp.evaluate(`(() => {
    const c = document.querySelector(".ppx-stage canvas").getBoundingClientRect();
    const m = /preview\\s+(\\d+)\\s*[\u00d7x]\\s*(\\d+)/.exec(document.querySelector(".ppx-resolution")?.textContent ?? "");
    return { x: c.x, y: c.y, w: c.width, h: c.height, iw: m ? Number(m[1]) : 0, ih: m ? Number(m[2]) : 0 };
  })()`);
  if (!b.iw) { record(`${id}: pictureFrame bounds`, false, "the status bar has no `preview W x H` to size the picture from"); return; }
  const scale = Math.min(b.w / b.iw, b.h / b.ih), w = b.iw * scale, h = b.ih * scale;
  const x = (b.w - w) / 2, y = (b.h - h) / 2;
  record(`${id}: pictureFrame fit (diagnostic, always passes)`, true, `stage canvas ${b.w} x ${b.h}, picture ${w.toFixed(3)} x ${h.toFixed(3)} at (${x.toFixed(3)}, ${y.toFixed(3)}); fractional parts: x ${(x % 1).toFixed(3)}, y ${(y % 1).toFixed(3)}, w ${(w % 1).toFixed(3)}, h ${(h % 1).toFixed(3)}`);
  await checkPictureFrame(cdp, id, { x0: Math.round(b.x) + Math.round(x), y0: Math.round(b.y) + Math.round(y), x1: Math.round(b.x) + Math.round(x + w), y1: Math.round(b.y) + Math.round(y + h) });
}

// Delete is disabled for a bundled preset (the Main board's state, asserted as buttonDisabled). The destructive face is
// asserted in a state where a user preset is selected; it runs after the capture because loading a preset resets the state.
async function destructiveWithUserPreset(cdp) {
  await cdp.evaluate(`(async () => {
    const select = document.querySelector(".ppx-preset select");
    select.value = "My Look";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 40 && document.querySelector(".ppx-destructive")?.disabled; i += 1) await new Promise((r) => setTimeout(r, 50));
  })()`);
  const enabled = await cdp.evaluate(`document.querySelector(".ppx-destructive") ? !document.querySelector(".ppx-destructive").disabled : null`);
  record("buttonDestructive is enabled for a user preset", enabled === true, String(enabled));
  await measureRole(cdp, "buttonDestructive", spec.roles.buttonDestructive);
}

// A role is measured in the Main board's state unless it names its scenarios: those run in their own scenario.
const inScenario = (entry, id) => (entry.scenarios ? entry.scenarios.includes(id) : id === "01");

async function board01(cdp) {
  for (const [role, entry] of Object.entries(spec.roles)) {
    if (!entry.selector || role === "buttonDestructive" || !inScenario(entry, "01")) continue; // see destructiveWithUserPreset
    await measureRole(cdp, role, entry);
  }
  // The Main board's own texts, read the way the scenarios read theirs (the names are the ids the matrix cites).
  await expectTexts(cdp, "01", [["title", ".ppx-title", /\S/], ["category", ".ppx-category", /^Node #\d+ · .+$/], ["compare mode", '[aria-label="View"] [aria-pressed="true"]', /^Split$/],
    ["source label", ".ppx-source-label", /^Connected image · \S+\.png$/], ["resolution meta", ".ppx-resolution", /^\d+ × \d+ → preview \d+ × \d+$/],
    ["status message", ".ppx-message", /^Exact preview updated$/], ["preview chip", ".ppx-parity", /^Exact 1:\d(\.\d)?$/], ["preset chip", ".ppx-preset-state", /^(Modified|Saved)$/], ...SHELL_TEXTS]);
  const maskMeta = await cdp.evaluate(`(() => { const s = [...document.querySelectorAll(".ppx-section")].find((x) => /^Mask/.test(x.querySelector(".ppx-section-head")?.textContent ?? "")); return s ? s.querySelector(".ppx-section-meta")?.textContent ?? null : null; })()`);
  record("01: mask row meta", maskMeta === "Mask, blur, opacity", JSON.stringify(maskMeta));
  for (const step of [listGeometry, generalCard, geometry]) {
    try { await step(cdp); } catch (error) { if (!expectRed) throw error; record(`${step.name}`, false, `no such element: ${String(error.message).split("\n")[0]}`); }
  }
  await cdp.send("Page.bringToFront");
  await appFrame(cdp, "01");
  // The APP panel only, at the boards' 1480 x 900 (the panel is min(1480px, 96vw) by min(900px, 92vh)).
  const panel = await cdp.evaluate(`(() => { const b = document.querySelector(".ppx-panel").getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
  record("capture is the panel at 1480 x 900", Math.abs(panel.width - 1480) < 0.5 && Math.abs(panel.height - 900) < 0.5, JSON.stringify(panel));
  const shot = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...panel, scale: 1 } });
  const bytes = Buffer.from(shot.data, "base64");
  const file = join(out, "B01-exact.png");
  writeFileSync(file, bytes);
  capture.push({ board: "01", state: "exact, split", file: "B01-exact.png", sha256: createHash("sha256").update(bytes).digest("hex") });
  try { await destructiveWithUserPreset(cdp); } catch (error) { if (!expectRed) throw error; record("buttonDestructive", false, `no such element: ${String(error.message).split("\n")[0]}`); }
}

// ---------------------------------------------------------------- the other boards, one scenario each

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIF_LOADER = (start) => ({ type: "VHS_LoadVideo", title: "Load Video", id: 44, widgets: [{ name: "video", value: "clip_0412.gif" }, { name: "start_time", value: start }] });
// Roles whose spec entry is structural (the table names parts, not one element): each part is measured as its own role.
async function emptyCardParts(cdp) {
  const text = spec.roles.emptyCardText.css;
  const parts = [
    [".ppx-empty h2", { fontSize: text.titleFontSize, lineHeight: text.titleLineHeight, fontWeight: text.titleFontWeight, color: "token:text" }],
    [".ppx-empty-text", { fontSize: text.bodyFontSize, lineHeight: text.bodyLineHeight, color: text.bodyColor }],
    [".ppx-empty-text strong", { color: text.strongColor, fontWeight: text.strongWeight }],
    [".ppx-empty-note", { fontSize: text.noteFontSize, color: text.noteColor }],
  ];
  for (const [selector, css] of parts) await measureRole(cdp, `emptyCardText ${selector}`, { selector, css }, "02");
}
// The input row's chip: tones as the InputRow board draws them (none shown for an exact image).
const sourceChip = (id, tone) => async (cdp) => {
  if (!tone) {
    const hidden = await cdp.evaluate(`(() => { const b = document.querySelector(".ppx-source-badge"); return b ? getComputedStyle(b).display === "none" : null; })()`);
    record(`${id}: sourceChip is not shown for an exact input`, hidden === true, String(hidden));
    return;
  }
  await measureRole(cdp, `sourceChip ${tone}`, { selector: ".ppx-source-badge", css: spec.roles[tone].css }, id);
};
// The texts every APP page carries, whatever its state: asserted in every scenario and on the Main board, so a matrix row for one of them
// can name the assertion that reads its text.
const SHELL_TEXTS = [["footer caption", ".ppx-footer", /Saves the JSON preset and syncs the node/], ["preset origin meta", ".ppx-preset-meta", /^(Bundled|User) · \d+ presets?$/],
  ["section meta", ".ppx-section-meta", /^\d+ settings?$/], ["zoom readout", ".ppx-zoom", /^(—|\d+%)$/]];
const COMMON = (title, category) => [["title", ".ppx-title", new RegExp(`^${title}$`)], ["category", ".ppx-category", new RegExp(`^Node #\\d+ · ${category}$`)],
  ["compare mode", '[aria-label="View"] [aria-pressed="true"]', /^Split$/], ...SHELL_TEXTS];
const HOST_IMAGE = "filmhouse_rgb_basic.png", HOST_VIDEO = "filmhouse_h264.mp4", HOST_BAD_VIDEO = "filmhouse_truncated.mp4"; // the harness's own fixtures
const SCENARIOS = [
  { id: "02", board: "02", name: "Film Grain, input without frames", host: { nodes: [["d", "VAEDecode"], ["t", "FilmHouse_FilmGrain"]], links: [["d", 0, "t", 0]] }, open: ["FilmHouse_FilmGrain", { token: false, loader: { type: "VAEDecode", title: "VAE Decode", id: 31 } }], extra: emptyCardParts,
    texts: [...COMMON("Film Grain", "Color · Film emulation"), ["empty card title", ".ppx-empty h2", /^Video decoder output$/], ["empty card names the node", ".ppx-empty-text", /VAE Decode \(#\d+\)/],
      ["empty card note", ".ppx-empty-note", /^Settings stay editable meanwhile\.$/], ["source label", ".ppx-source-label", /^Video decoder output · queue the workflow once$/],
      ["source chip", ".ppx-source-badge", /^No preview$/], ["resolution meta", ".ppx-resolution", /^No cached frame yet$/], ["preview chip", ".ppx-parity", /^Waiting for a run$/], ["preset chip", ".ppx-preset-state", /^Saved$/],
      ["status message is empty while a waiting chip shows", ".ppx-message", /^$/], ["Monochrome switch is off", ".ppx-toggle", /^false$/, "aria-checked"]] },
  { id: "05", board: "05", name: "Curves, exact preview", host: { nodes: [["a", "LoadImage", { image: HOST_IMAGE }], ["t", "FilmHouse_Curves"], ["s", "SaveImage"]], links: [["a", 0, "t", 0], ["t", 0, "s", 0]], run: true }, open: ["FilmHouse_Curves", {}],
    texts: [...COMMON("Curves", "Color · Tone curves"), ["preset chip", ".ppx-preset-state", /^Saved$/], ["curve mode Smooth is selected", '[aria-label="Curve mode"] [aria-pressed="true"]', /^Smooth$/],
      ["Reset channel", ".ppx-curves-reset .ppx-secondary", /^Reset channel$/], ["curve hint", ".ppx-curves-hint", /^Click to add • drag points • double-click a point to delete$/], ["preview chip", ".ppx-parity", /^Exact 1:\d(\.\d)?$/]] },
  { id: "06", board: "06", name: "Photo Filter, approximate video frame", host: { nodes: [["v", "VHS_LoadVideo", { video: HOST_VIDEO, skip_first_frames: 3 }], ["t", "FilmHouse_PhotoFilter"], ["s", "SaveImage"]], links: [["v", 0, "t", 0], ["t", 0, "s", 0]] }, open: ["FilmHouse_PhotoFilter", { token: false, loader: GIF_LOADER(1) }],
    texts: [...COMMON("Photo Filter", "Color · Tint"), ["hex field", ".ppx-hex", /^#EC8A3C$/i, "value"], ["Preserve luminosity switch is on", ".ppx-toggle", /^true$/, "aria-checked"],
      ["preview chip", ".ppx-parity", /^Fast · Run once for exact preview$/], ["source chip", ".ppx-source-badge", /^Approximate$/], ["source label", ".ppx-source-label", /^First frame · \S+\.(gif|mp4|webm) · /]] },
  { id: "03", board: "03", name: "Controls and states (Film Grain)", host: { nodes: [["a", "LoadImage", { image: HOST_IMAGE }], ["t", "FilmHouse_FilmGrain"], ["s", "SaveImage"]], links: [["a", 0, "t", 0], ["t", 0, "s", 0]], run: true }, open: ["FilmHouse_FilmGrain", {}], run: scenario03 },
  { id: "03b", board: "03", name: "Waiting for an input (Film Grain, nothing connected)", host: { nodes: [["t", "FilmHouse_FilmGrain"]], links: [] }, open: ["FilmHouse_FilmGrain", { link: false, token: false }],
    run: (cdp) => chipState(cdp, "waiting for an input", { text: /^Waiting for an input$/, tone: "info", message: /^$/, shot: false }) },
  { id: "07a", board: "07", name: "Input row: image, exact", host: { nodes: [["a", "LoadImage", { image: HOST_IMAGE }], ["t", "FilmHouse_Sharpness"], ["s", "SaveImage"]], links: [["a", 0, "t", 0], ["t", 0, "s", 0]], run: true }, open: ["FilmHouse_Sharpness", {}], extra: sourceChip("07a", null),
    texts: [["source label", ".ppx-source-label", /^Connected image · \S+\.png$/], ["source chip is empty", ".ppx-source-badge", /^$/], ["preview chip", ".ppx-parity", /^Exact 1:\d(\.\d)?$/]] },
  { id: "07b", board: "07", name: "Input row: first frame, approximate", host: { nodes: [["v", "VHS_LoadVideo", { video: HOST_VIDEO, skip_first_frames: 3 }], ["t", "FilmHouse_Sharpness"], ["s", "SaveImage"]], links: [["v", 0, "t", 0], ["t", 0, "s", 0]] }, open: ["FilmHouse_Sharpness", { token: false, loader: GIF_LOADER(1) }], extra: sourceChip("07b", "chipWarn"),
    texts: [["source label", ".ppx-source-label", /^First frame · \S+\.(gif|mp4|webm) · /], ["source chip", ".ppx-source-badge", /^Approximate$/], ["preview chip", ".ppx-parity", /^Fast · Run once for exact preview$/]] },
  { id: "07c", board: "07", name: "Input row: frame 0 from last run (cached)", host: { nodes: [["a", "LoadImage", { image: HOST_IMAGE }], ["i", "ImageInvert"], ["t", "FilmHouse_Sharpness"], ["s", "SaveImage"]], links: [["a", 0, "i", 0], ["i", 0, "t", 0], ["t", 0, "s", 0]], run: true }, open: ["FilmHouse_Sharpness", { loader: { type: "VAEDecode", title: "VAE Decode", id: 31 } }], extra: sourceChip("07c", "chipInfo"),
    texts: [["source label", ".ppx-source-label", /^Frame 0 from last run · .+ \(#\d+\)$/], ["source chip", ".ppx-source-badge", /^Cached$/]] },
  { id: "07d", board: "07", name: "Input row: fallback to the last run (codec)", host: { nodes: [["v", "VHS_LoadVideo", { video: HOST_VIDEO }], ["t", "FilmHouse_Sharpness"], ["s", "SaveImage"]], links: [["v", 0, "t", 0], ["t", 0, "s", 0]], run: true, afterRun: ["v", { video: HOST_BAD_VIDEO }] }, open: ["FilmHouse_Sharpness", { loader: { type: "VHS_LoadVideo", title: "Load Video", id: 44, widgets: [{ name: "video", value: "clip_0412.mp4" }] } }], extra: sourceChip("07d", "chipWarn"),
    texts: [["source label", ".ppx-source-label", /^\S+\.mp4 cannot be decoded here \(codec\) · frame 0 from last run$/], ["source chip", ".ppx-source-badge", /^Fallback$/]] },
  { id: "07e", board: "07", name: "Input row: no preview", host: { nodes: [["d", "VAEDecode"], ["t", "FilmHouse_Sharpness"]], links: [["d", 0, "t", 0]] }, open: ["FilmHouse_Sharpness", { token: false, loader: { type: "VAEDecode", title: "VAE Decode", id: 31 } }], extra: sourceChip("07e", "chipNone"),
    texts: [["source label", ".ppx-source-label", /^Video decoder output · queue the workflow once$/], ["source chip", ".ppx-source-badge", /^No preview$/], ["resolution meta", ".ppx-resolution", /^No cached frame yet$/]] },
];

// Host mode: the same state, reached the way a person reaches it. The graph is built from the scenario's recipe, run once where the
// state needs a run, and the node's own "Open APP" button is pressed.
async function openScenarioHost(cdp, scenario) {
  const recipe = scenario.host;
  await cdp.evaluate(`(() => {
    const { app, LiteGraph } = window, recipe = ${JSON.stringify(recipe)};
    document.querySelector(".ppx-overlay")?.remove();
    app.graph.clear();
    for (const key of Object.keys(app.nodeOutputs ?? {})) delete app.nodeOutputs[key]; // node ids restart: a leftover token would belong to the last scenario's node
    // Each scenario gets its own node ids, unless --node-ids shared asks for the ids to restart at 1 in every scenario. Shared ids
    // are how 07e met an earlier scenario's run before the fix (the APP then asked the server's node-id route and showed that run
    // under an unrun node): the run of the base tree uses them to reproduce it, the candidate must pass with either.
    app.graph.last_node_id = ${options["node-ids"] === "shared" ? 0 : (SCENARIOS.indexOf(scenario) + 1) * 100};
    const made = {};
    for (const [key, type, widgets] of recipe.nodes) {
      const node = LiteGraph.createNode(type);
      if (!node) throw new Error("the host has no node " + type);
      app.graph.add(node);
      for (const [name, value] of Object.entries(widgets ?? {})) {
        const widget = node.widgets?.find((w) => w.name === name);
        if (!widget) throw new Error(type + " has no widget " + name);
        widget.value = value;
      }
      made[key] = node;
    }
    for (const [from, out, to, input] of recipe.links) made[from].connect(out, made[to], input);
    window.__made = made;
    window.__target = made.t;
  })()`);
  if (recipe.run) {
    await cdp.evaluate(`window.app.queuePrompt(0)`);
    await untilIn(cdp, `Boolean(window.app.nodeOutputs?.[window.__target.id]?.filmhouse_preview?.[0]?.token)`, `the run's preview token (${scenario.id})`, 80);
    if (recipe.afterRun) {
      const [key, widgets] = recipe.afterRun;
      await cdp.evaluate(`(() => { const node = window.__made[${JSON.stringify(key)}]; for (const [name, value] of Object.entries(${JSON.stringify(widgets)})) node.widgets.find((w) => w.name === name).value = value; })()`);
    }
  }
  await cdp.evaluate(`window.__target.widgets.find((w) => w.name === "Open APP").callback()`);
  await untilIn(cdp, `Boolean(document.querySelector(".ppx-parity:not([hidden])"))`, `the preview chip (${scenario.id})`, 40);
  await sleep(2500);
  if (scenario.id === "03") await layers(cdp, "03 with the APP open");
}

async function runScenario(cdp, base, scenario) {
  if (mode === "host") await openScenarioHost(cdp, scenario);
  else {
    await cdp.send("Page.navigate", { url: base + "/" });
    for (let i = 0; i < 100 && !(await cdp.evaluate("window.__ready === true")); i += 1) await sleep(100);
    const [type, openOptions] = scenario.open;
    await cdp.evaluate(`window.__open(${JSON.stringify(type)}, ${JSON.stringify(openOptions)})`);
    await sleep(2000);
  }
  if (scenario.run) await scenario.run(cdp);
  else for (const [role, entry] of Object.entries(spec.roles)) {
    if (entry.selector && entry.scenarios?.includes(scenario.id)) await measureRole(cdp, role, entry, scenario.id);
  }
  if (scenario.extra) await scenario.extra(cdp);
  if (scenario.texts) await expectTexts(cdp, scenario.id, scenario.texts);
  await geometry(cdp, scenario.id); // the spec's named geometry and the global assertions, in every state
  await cdp.send("Page.bringToFront");
  if (["05", "06"].includes(scenario.id)) await appFrame(cdp, scenario.id);
  const panel = await cdp.evaluate(`(() => { const b = document.querySelector(".ppx-panel").getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
  record(`${scenario.id}: capture is the panel at 1480 x 900`, Math.abs(panel.width - 1480) < 0.5 && Math.abs(panel.height - 900) < 0.5, JSON.stringify(panel));
  const bytes = Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...panel, scale: 1 } })).data, "base64");
  const file = `B${scenario.id}.png`;
  writeFileSync(join(out, file), bytes);
  capture.push({ board: scenario.board, state: scenario.name, file, sha256: createHash("sha256").update(bytes).digest("hex") });
}

// The States board, "Controls and states": the states a live APP can be put in. Film Grain has an integer field (Seed), switches and
// a chip that reads Approximate. Each measure below is a role the board draws in that state.
async function stateRoles(cdp, names, scenario = "03") {
  for (const role of names) await measureRole(cdp, role, spec.roles[role], scenario);
}
const stubFlag = (cdp, query) => cdp.evaluate(`fetch("/__stub?${query}").then((r) => r.status)`);
async function key(cdp, name, code) {
  for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: code === "Tab" ? 9 : 0 });
}

// Before a capture the script asserts the state in the DOM. Each entry is [what, selector, pattern, attribute?]: the first
// element's text (or the attribute) must match the pattern.
async function expectTexts(cdp, id, list) {
  for (const [what, selector, pattern, attribute] of list) {
    const got = await cdp.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? ${attribute === "value" ? "e.value" : attribute ? `e.getAttribute(${JSON.stringify(attribute)})` : "e.textContent"} : null; })()`);
    record(`${id}: ${what}`, got !== null && pattern.test(got), `${selector}${attribute ? `@${attribute}` : ""}: ${pattern}, got ${JSON.stringify(got)}`);
  }
}
// A panel capture at the boards' 1480 x 900 with its manifest row.
async function panelShot(cdp, file, board, state) {
  await cdp.send("Page.bringToFront");
  const panel = await cdp.evaluate(`(() => { const b = document.querySelector(".ppx-panel").getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
  record(`${file}: capture is the panel at 1480 x 900`, Math.abs(panel.width - 1480) < 0.5 && Math.abs(panel.height - 900) < 0.5, JSON.stringify(panel));
  const bytes = Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...panel, scale: 1 } })).data, "base64");
  writeFileSync(join(out, file), bytes);
  capture.push({ board, state, file, sha256: createHash("sha256").update(bytes).digest("hex") });
}
// The state in the DOM before its capture: the preview chip's text and tone, the status message, the spinner.
async function chipState(cdp, name, expect) {
  const got = await cdp.evaluate(`(() => {
    const p = document.querySelector(".ppx-parity"), m = document.querySelector(".ppx-message"), s = document.querySelector(".ppx-spinner");
    return { text: p && !p.hidden ? p.textContent : null, tone: p?.dataset.tone ?? null, message: m?.textContent ?? null, spinner: Boolean(s && !s.hidden && s.getClientRects().length) };
  })()`);
  const id = `03 state "${name}"`;
  if (expect.text) record(`${id}: chip text`, expect.text.test(got.text ?? ""), `${expect.text}, got ${JSON.stringify(got.text)}`);
  if (expect.tone) record(`${id}: chip tone`, got.tone === expect.tone, `expected ${expect.tone}, got ${got.tone}`);
  if (expect.message) record(`${id}: status message`, expect.message.test(got.message ?? ""), `${expect.message}, got ${JSON.stringify(got.message)}`);
  if (expect.spinner !== undefined) record(`${id}: spinner ${expect.spinner ? "shown" : "absent"}`, got.spinner === expect.spinner, `got ${got.spinner}`);
  if (expect.shot !== false) await panelShot(cdp, `B03-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`, "03", name);
}

async function scenario03(cdp) {
  const here = (js) => cdp.evaluate(`(async () => { ${js} })()`);
  await stateRoles(cdp, ["chip", "chipWarn", "switchTrack", "switchKnob", "switchRowMeta"]);
  // invalid: the Seed field takes whole numbers only
  await here(`
    const row = (label) => [...document.querySelectorAll(".ppx-row")].find((r) => r.querySelector(".ppx-row-label")?.textContent === label);
    const seed = row("Seed");
    const section = seed.closest(".ppx-section");
    const head = section.querySelector(".ppx-section-head");
    if (head.getAttribute("aria-expanded") === "false") head.click();
    const input = seed.querySelector(".ppx-num");
    input.focus(); input.value = "1.5";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
  `);
  await stateRoles(cdp, ["numberFieldInvalid", "noticeInvalid"]);
  // focus: a number field with the caret in it
  await here(`
    const seed = [...document.querySelectorAll(".ppx-row")].find((r) => r.querySelector(".ppx-row-label")?.textContent === "Seed").querySelector(".ppx-num");
    seed.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    seed.focus();
  `);
  console.log("focus diagnostics:", await cdp.evaluate(`JSON.stringify({ active: document.activeElement ? document.activeElement.tagName + "." + document.activeElement.className : null, overlay: !!document.querySelector(".ppx-overlay"), hasFocus: document.hasFocus(), bodyPointerEvents: getComputedStyle(document.body).pointerEvents, htmlPointerEvents: getComputedStyle(document.documentElement).pointerEvents, bodyInlineStyle: document.body.getAttribute("style"), dialogs: [...document.querySelectorAll("[role=dialog],[data-dismissable-layer],.p-dialog-mask")].map((e) => e.tagName + "." + String(e.className).slice(0, 30)), overlayStyle: document.querySelector(".ppx-overlay") ? (({ position, zIndex, pointerEvents, display }) => ({ position, zIndex, pointerEvents, display }))(getComputedStyle(document.querySelector(".ppx-overlay"))) : null })`));
  await stateRoles(cdp, ["numberFieldFocus"]);
  // pressed: the mouse is down on New and leaves before it is released, so nothing is clicked
  const box = await cdp.evaluate(`(() => { const b = [...document.querySelectorAll(".ppx-secondary")].find((b) => b.textContent === "New"); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
  await sleep(150);
  const under = await cdp.evaluate(`(() => { const e = document.elementFromPoint(${box.x}, ${box.y}); return e ? e.tagName + "." + e.className + ":" + e.textContent.slice(0, 20) + " active=" + e.matches(":active") : "none"; })()`);
  console.log("pressed target:", under, "box:", JSON.stringify(box)); // the record of what the press hit, whether or not :active applied
  console.log("press diagnostics:", await cdp.evaluate(`JSON.stringify({ viewport: [innerWidth, innerHeight], buttons: [...document.querySelectorAll(".ppx-secondary")].map((b) => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), b.matches(":active")]; }), at: (() => { const e = document.elementFromPoint(${Math.round(box.x)}, ${Math.round(box.y)}); return e ? e.className : null; })() })`));
  console.log("press stack:", await cdp.evaluate(`JSON.stringify(document.elementsFromPoint(${box.x}, ${box.y}).slice(0, 5).map((e) => e.tagName + "." + String(e.className).slice(0, 40)))`));
  await stateRoles(cdp, ["buttonPressed"]);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y + 200 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y + 200, button: "left", clickCount: 1 });
  // keyboard focus ring: Tab until a secondary button is focused by the keyboard
  await here(`document.activeElement?.blur(); document.querySelector(".ppx-panel").focus?.();`);
  for (let i = 0; i < 60; i += 1) {
    await key(cdp, "Tab", "Tab");
    if (await cdp.evaluate(`document.activeElement?.matches(".ppx-secondary:focus-visible")`)) break;
  }
  await stateRoles(cdp, ["focusRing"]);
  // The States board's status chips and the status bar, each reached by a real action: the exact render answers late, busy (429) or badly
  // (500), and the full-resolution view (zoom to 100% of a 1920 x 1080 source) answers, late, busy or badly. Tones are the design's:
  // green exact, blue information (busy, waiting), amber approximate, red failed.
  const setAmount = (value) => here(`const f = [...document.querySelectorAll(".ppx-row")].find((r) => r.querySelector(".ppx-row-label")?.textContent === "Amount").querySelector(".ppx-num"); f.focus(); f.value = ${JSON.stringify(String(value))}; f.dispatchEvent(new Event("input", { bubbles: true })); f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
  const zoomTo = async (name) => { await here(`[...document.querySelectorAll(".ppx-ghost")].find((b) => b.textContent === ${JSON.stringify(name)}).click();`); };
  // Zoom in on the picture with the mouse wheel (the 100% button is at or under the fit zoom for a 1024 px preview of a 1920 px source).
  const zoomIn = async () => {
    const c = await cdp.evaluate(`(() => { const r = document.querySelector(".ppx-stage canvas").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y });
    for (let i = 0; i < 4; i += 1) { await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: c.x, y: c.y, deltaX: 0, deltaY: -240 }); await sleep(60); }
  };
  if (mode !== "stub") {
    // The real host has no failure or delay switches (they belong to the stand-in server, whose run covers busy, failed and
    // full-resolution states); here the exact state a real render gives.
    await setAmount(0.31);
    await sleep(2500);
    await chipState(cdp, "exact", { text: /^Exact 1:\d(\.\d)?$/, tone: "ok", message: /^Exact preview updated$/ });
    return;
  }
  await stubFlag(cdp, "delay=1500");
  await setAmount(0.31);
  await sleep(700);
  await chipState(cdp, "approximate while the exact render is on its way", { text: /^Approximate$/, tone: "warn" });
  await sleep(1800);
  await chipState(cdp, "exact", { text: /^Exact 1:\d(\.\d)?$/, tone: "ok", message: /^Exact preview updated$/ });
  await stubFlag(cdp, "delay=0&render=429");
  await setAmount(0.33);
  await sleep(1500);
  await chipState(cdp, "server busy", { text: /^Approximate · Server busy$/, tone: "warn" });
  await stubFlag(cdp, "render=500");
  await setAmount(0.32);
  await sleep(1800);
  await stateRoles(cdp, ["chipInvalid"]);
  await chipState(cdp, "exact preview failed", { text: /^Approximate · Exact preview failed$/, tone: "invalid" });
  await stubFlag(cdp, "render=0");
  await setAmount(0.34);
  await sleep(1800);
  await zoomIn();
  await sleep(1000);
  await chipState(cdp, "full resolution", { text: /^Exact · full resolution$/, tone: "ok" });
  // A full-resolution tile is kept per view and settings: each state below changes a setting at Fit zoom first, so the next zoom asks again.
  await zoomTo("Fit"); await stubFlag(cdp, "delay=0"); await setAmount(0.35); await sleep(1800);
  await stubFlag(cdp, "delay=1500");
  await zoomIn();
  await sleep(700);
  await stateRoles(cdp, ["statusSpinner"]);
  await chipState(cdp, "rendering full resolution", { message: /^Rendering full resolution…$/, spinner: true });
  await sleep(1800);
  await zoomTo("Fit"); await stubFlag(cdp, "delay=0&detail=429"); await setAmount(0.36); await sleep(1800);
  await zoomIn();
  await sleep(1000);
  await chipState(cdp, "full resolution, server busy", { text: /^Exact .+ · Server busy$/, tone: "ok" });
  await zoomTo("Fit"); await stubFlag(cdp, "detail=500"); await setAmount(0.37); await sleep(1800);
  await zoomIn();
  await sleep(1000);
  await chipState(cdp, "full resolution failed", { text: /Full-resolution view failed$/, tone: "invalid" });
  await stubFlag(cdp, "detail=0&render=0");
  await zoomTo("Fit");
}

// Every one of the 16 node types opens its APP in the real frontend with no console error or exception and with no
// upstream name in the APP's text (visible text, button names and tooltips). Each APP is closed with a real click on Close.
async function openAllTypes(cdp) {
  const types = await cdp.evaluate(`Object.keys(window.LiteGraph.registered_node_types).filter((k) => k.startsWith("FilmHouse_")).sort()`);
  record("16 node types are registered in the host", types.length === 16, `${types.length}: ${types.join(", ")}`);
  for (const type of types) {
    const from = consoleLines.length;
    try {
      await cdp.evaluate(`(() => {
        const { app, LiteGraph } = window;
        document.querySelector(".ppx-overlay")?.remove();
        app.graph.clear();
        const node = LiteGraph.createNode(${JSON.stringify(type)});
        app.graph.add(node);
        node.widgets.find((w) => w.name === "Open APP").callback();
      })()`);
      await untilIn(cdp, `Boolean(document.querySelector(".ppx-overlay .ppx-title")?.textContent)`, `the APP of ${type}`, 20);
      await sleep(800);
      const facts = await cdp.evaluate(`(() => {
        const o = document.querySelector(".ppx-overlay");
        const names = [...o.querySelectorAll("[aria-label],[title]")].flatMap((e) => [e.getAttribute("aria-label"), e.getAttribute("title")]).filter(Boolean);
        return { title: o.querySelector(".ppx-title")?.textContent, category: o.querySelector(".ppx-category")?.textContent, text: o.innerText + " " + names.join(" "), controls: o.querySelectorAll(".ppx-row").length };
      })()`);
      const legacy = UPSTREAM?.exec(facts.text);
      record(`${type}: the APP opens`, Boolean(facts.title) && facts.controls > 0, `title "${facts.title}", ${facts.category}, ${facts.controls} control rows`);
      record(`${type}: no upstream name in the APP's text`, !legacy, legacy ? `found "${legacy[0]}"` : "clean");
      const box = await cdp.evaluate(`(() => { const r = document.querySelector('.ppx-overlay [aria-label="Close"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
      await untilIn(cdp, `!document.querySelector(".ppx-overlay")`, `the APP of ${type} closing`, 10);
    } catch (error) {
      record(`${type}: the APP opens`, false, String(error.message).split("\n")[0]);
    }
    const bad = consoleLines.slice(from).filter((l) => /^(error|exception):/.test(l));
    record(`${type}: no console error or exception while it opens and closes`, bad.length === 0, bad.length ? bad.slice(0, 3).join(" | ") : "clean");
  }
}

// ---------------------------------------------------------------- two workflows share a node id (host mode only)
//
// A node id is not unique across workflows, and the server's node-id routes (deprecated) answer with the latest run of an id. Before
// the fix an unrun node of workflow B showed workflow A's frame under B's label, the defect scenario 07e hit. These scenarios make the
// collision on purpose, in one browser tab strip: A runs its target node (id 803), B is a new workflow tab whose target has the same
// id and has not run, then B runs, then A's tab is opened again. The assertions are on text, on requests and on PNG bytes, not on
// screen pixels. At the base tree 08a goes red (the foreign frame and the node-id request); at the candidate all of them pass.
const T_ID = 803; // the target's id in every workflow below
const ID_ROUTE = /\/filmhouse\/(?:image|status)\//;
const TOKEN_OF = (id) => `window.app.nodeOutputs?.[${id}]?.filmhouse_preview?.[0]?.token ?? null`;

// Round 4: a workflow is made the way the UI makes one. The graph is built OFFSCREEN (never in the live graph of the active workflow, so no tab's
// graph is edited behind the frontend's change tracker), serialized, and opened with loadGraphData and a name, as File > Open does.
// Rounds 1-3 built the graphs live (graph.clear / graph.add) and switched tabs with app.extensionManager.workflow.openWorkflow, which is the
// Pinia workflow STORE's openWorkflow: it only changes the active workflow and loads no graph (v1.60.3 workflowStore.ts). The tab bar calls
// the workflow SERVICE's openWorkflow, which loads the graph; the driver now switches with the commands that call the service.
async function buildWorkflowJson(cdp, recipe) {
  return cdp.evaluate(`(() => {
    const { app, LiteGraph } = window, recipe = ${JSON.stringify(recipe)};
    const graph = new app.graph.constructor();
    const made = {};
    for (const [key, type, widgets, id] of recipe.nodes) {
      const node = LiteGraph.createNode(type);
      if (!node) throw new Error("the host has no node " + type);
      node.id = id;
      graph.add(node);
      // The frontend may hand the id back as a string ("801"); the id is the same when the text is.
      if (String(node.id) !== String(id)) throw new Error(type + " got id " + node.id + " instead of " + id);
      for (const [name, value] of Object.entries(widgets ?? {})) {
        const widget = node.widgets?.find((w) => w.name === name);
        if (!widget) throw new Error(type + " has no widget " + name);
        widget.value = value;
      }
      made[key] = node;
    }
    for (const [from, out, to, input] of recipe.links) made[from].connect(out, made[to], input);
    return { id: Number(made.t.id), json: JSON.stringify(graph.serialize()) };
  })()`);
}
async function openGraphAsTab(cdp, built, name) {
  const path = `workflows/${name}`;
  await cdp.evaluate(`document.querySelector(".ppx-overlay")?.remove(); window.app.loadGraphData(JSON.parse(${JSON.stringify(built.json)}), true, true, ${JSON.stringify(name)})`);
  await untilIn(cdp, `window.app.extensionManager.workflow.activeWorkflow?.path === ${JSON.stringify(path)} && Boolean(window.app.graph.getNodeById(${T_ID}))`, `the tab ${name}`, 30);
  await sleep(800);
  return path;
}
const queueAndWait = async (cdp, what, not = null) => {
  await cdp.evaluate(`window.app.queuePrompt(0)`);
  await untilIn(cdp, `(() => { const t = ${TOKEN_OF(T_ID)}; return Boolean(t) && t !== ${JSON.stringify(not)}; })()`, `the run's preview token (${what})`, 80);
  return cdp.evaluate(TOKEN_OF(T_ID));
};
const openTargetApp = async (cdp, what) => {
  await cdp.evaluate(`document.querySelector(".ppx-overlay")?.remove(); window.app.graph.getNodeById(${T_ID}).widgets.find((w) => w.name === "Open APP").callback()`);
  await untilIn(cdp, `Boolean(document.querySelector(".ppx-parity:not([hidden])"))`, `the preview chip (${what})`, 40);
  await sleep(2500);
};
const textsOf = (cdp) => cdp.evaluate(`(() => { const t = (s) => document.querySelector(s)?.textContent ?? null;
  return { chip: t(".ppx-parity"), source: t(".ppx-source-badge"), label: t(".ppx-source-label"), resolution: t(".ppx-resolution") }; })()`);

async function scenario08(cdp) {
  const requests = [];
  const dialogs = [];
  cdp.listeners.push((m) => { if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url); });
  // The reload of 08d can open the frontend's "leave this page?" prompt, which stops every CDP call until it is answered.
  cdp.listeners.push((m) => {
    if (m.method !== "Page.javascriptDialogOpening") return;
    dialogs.push(m.params.type);
    cdp.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
  });
  cdp.timeoutMs = 30000; // every call below ends in an error after 30 s, and a segment that throws records a FAIL and the next one goes on
  await cdp.send("Network.enable");
  await cdp.send("Page.enable");
  const probes = {};
  let tokenA = null, tokenB = null, wfA = null, mark = 0;
  const since = (from) => requests.slice(from);
  const state = async () => cdp.evaluate(`(() => {
    const store = window.app.nodeOutputs ?? {};
    const wf = window.app.extensionManager?.workflow;
    return { path: wf?.activeWorkflow?.path ?? null, open: (wf?.openWorkflows ?? []).map((w) => w.path), keys: Object.keys(store), target: store[${T_ID}]?.filmhouse_preview?.[0]?.token ?? null };
  })()`);
  // Probes, never assertions: what A's workflow object and the output store hold at a given moment (the questions of scenario 08c).
  const wfProbe = () => cdp.evaluate(`(() => {
    const wf = window.app.extensionManager?.workflow, a = window.__wfA, tracked = a?.changeTracker?.nodeOutputs ?? null, live = window.app.nodeOutputs ?? {};
    const token = (output) => output?.filmhouse_preview?.[0]?.token ?? null, file = (output) => output?.images?.[0]?.filename ?? null;
    const node = window.app.graph?.getNodeById(${T_ID}) ?? null;
    return { active: wf?.activeWorkflow?.path ?? null, activeIsA: wf?.activeWorkflow === a, trackerKeys: tracked ? Object.keys(tracked) : null,
      trackerToken: token(tracked?.[${T_ID}]), trackerFile804: file(tracked?.[804]), appToken: token(live[${T_ID}]), appFile804: file(live[804]), appKeys: Object.keys(live),
      nodeIsA: node !== null && node === window.__a803, nodeIsB: node !== null && node === window.__b803, nodeToken: node?.__filmhousePreviewToken ?? null, nodeSourcesToken: node?.__filmhousePreviewSources?.token ?? null };
  })()`);
  const probe = async (name) => { probes[name] = await wfProbe().catch((error) => ({ error: String(error.message).split("\n")[0] })); console.log(`08 probe ${name}:`, JSON.stringify(probes[name])); writeProbes(); };
  const writeProbes = () => writeFileSync(join(out, "08-probes.json"), JSON.stringify({ tokenA, tokenB, dialogs, probes, requests: requests.filter((url) => url.includes("/filmhouse/")) }, null, 2));
  const segment = async (name, run) => {
    try { await run(); } catch (error) { record(`${name}: the driver stalled or threw`, false, String(error.message).split("\n")[0]); }
    writeProbes();
  };

  const A = { nodes: [["a", "LoadImage", { image: HOST_IMAGE }, 801], ["i", "ImageInvert", {}, 802], ["t", "FilmHouse_Sharpness", {}, T_ID], ["s", "SaveImage", {}, 804]],
    links: [["a", 0, "i", 0], ["i", 0, "t", 0], ["t", 0, "s", 0]] };
  const B_UNRUN = { nodes: [["d", "VAEDecode", {}, 801], ["t", "FilmHouse_Sharpness", {}, T_ID]], links: [["d", 0, "t", 0]] };
  const B_RUN = { nodes: [["a", "LoadImage", { image: HOST_IMAGE }, 801], ["t", "FilmHouse_Sharpness", {}, T_ID], ["s", "SaveImage", {}, 804]], links: [["a", 0, "t", 0], ["t", 0, "s", 0]] };

  // 08a. Workflow A runs its target; workflow B, a new tab with the same ids, has not run.
  await segment("08a", async () => {
    await cdp.evaluate(`for (const key of Object.keys(window.app.nodeOutputs ?? {})) delete window.app.nodeOutputs[key]`);
    const builtA = await buildWorkflowJson(cdp, A);
    wfA = await openGraphAsTab(cdp, builtA, "m2-08-A.json");
    await cdp.evaluate(`window.__wfA = window.app.extensionManager.workflow.activeWorkflow, true`);
    record("08a: workflow A's target has the id both workflows share", builtA.id === T_ID, `id ${T_ID}`);
    tokenA = await queueAndWait(cdp, "08a workflow A");
    probes.A = await state();
    await cdp.evaluate(`window.__a803 = window.app.graph.getNodeById(${T_ID}), true`);
    record("08a: workflow A ran and holds a 22-character token", /^[\w-]{22}$/.test(tokenA ?? ""), String(tokenA));
    await probe("A-ran");

    // Workflow B is a real second tab: loadGraphData with a name makes a new workflow and clears the output store.
    const builtB = await buildWorkflowJson(cdp, B_UNRUN);
    await openGraphAsTab(cdp, builtB, "m2-08-B.json");
    record("08a: workflow B's target has the same id", builtB.id === T_ID, `id ${T_ID}`);
    await sleep(800);
    probes.B = await state();
    await probe("A-tracker-after-B-created");
    record("08a: workflow B is another tab than workflow A", probes.B.path !== null && probes.B.path !== wfA, `A ${wfA}, B ${probes.B.path}`);
    // What the frontend's output store holds for B's target while B is the active tab.
    record("08a: the output store of B holds no token for B's target (the frontend keeps the store per workflow)", !probes.B.keys.includes(String(T_ID)), JSON.stringify(probes.B.keys));

    mark = requests.length;
    await openTargetApp(cdp, "08a workflow B");
    const unrun = await textsOf(cdp);
    const asked = since(mark);
    record("08a: B's unrun node says it waits for a run", /^Waiting for a run$/.test(unrun.chip ?? ""), JSON.stringify(unrun));
    record("08a: B's unrun node shows no frame (source chip)", /^No preview$/.test(unrun.source ?? ""), JSON.stringify(unrun));
    record("08a: B's unrun node says no frame was cached", /^No cached frame yet$/.test(unrun.resolution ?? ""), JSON.stringify(unrun));
    record("08a: B's page made no request to a node-id route", !asked.some((url) => ID_ROUTE.test(url)), JSON.stringify(asked.filter((url) => ID_ROUTE.test(url))));
    record("08a: B's page never read workflow A's run", !asked.some((url) => url.includes(tokenA)), asked.filter((url) => url.includes(tokenA)).join(" "));
    writeFileSync(join(out, "08a-requests.json"), JSON.stringify({ tokenA, since: asked }, null, 2));
    await panelShot(cdp, "B08a-unrun-node-of-workflow-B.png", "08", "an unrun node shows no frame of another workflow");
  });

  // 08b. B runs: its node reads its own run, whose frame is not A's (A inverted its input).
  await segment("08b", async () => {
    const builtR = await buildWorkflowJson(cdp, B_RUN);
    await openGraphAsTab(cdp, builtR, "m2-08-B-run.json");
    tokenB = await queueAndWait(cdp, "08b workflow B", tokenA);
    await cdp.evaluate(`window.__b803 = window.app.graph.getNodeById(${T_ID}), true`);
    await probe("B-ran");
    record("08b: B's run has its own token", tokenB && tokenB !== tokenA, `${tokenA} / ${tokenB}`);
    mark = requests.length;
    await openTargetApp(cdp, "08b workflow B");
    const ranB = await textsOf(cdp);
    const askedB = since(mark);
    record("08b: B's node shows its exact preview", /^Exact 1:\d(\.\d)?$/.test(ranB.chip ?? ""), JSON.stringify(ranB));
    record("08b: B read its own run", askedB.some((url) => url.includes(`/preview/${tokenB}`)), askedB.join(" "));
    record("08b: B made no request to a node-id route, and none to A's run", !askedB.some((url) => ID_ROUTE.test(url) || url.includes(tokenA)), askedB.join(" "));
    const inverse = await cdp.evaluate(`(async () => {
      const load = async (token) => { const blob = await (await fetch("/api/filmhouse/preview/" + token + "?kind=original")).blob(); const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext("2d"); ctx.drawImage(bitmap, 0, 0); return ctx.getImageData(0, 0, bitmap.width, bitmap.height); };
      const a = await load(${JSON.stringify(tokenA)}), b = await load(${JSON.stringify(tokenB)});
      if (a.width !== b.width || a.height !== b.height) return { ok: false, why: "sizes differ" };
      let worst = 0;
      for (let i = 0; i < a.data.length; i += 4) for (let k = 0; k < 3; k += 1) worst = Math.max(worst, Math.abs(a.data[i + k] + b.data[i + k] - 255));
      return { ok: worst <= 2, worst, width: a.width, height: a.height };
    })()`);
    record("08b: the two runs hold different frames (A's is B's input inverted)", inverse.ok === true, JSON.stringify(inverse));
  });

  // The tab switch of the UI: Workspace.Next/PreviousOpenedWorkflow call the workflow service's openWorkflow with initiator "user", as a click
  // on a tab does, and that loads the target's graph. One hop at a time toward the target tab.
  const switchTo = async (path) => {
    const hops = [];
    for (let i = 0; i < 6; i += 1) {
      const at = await cdp.evaluate(`(() => { const w = window.app.extensionManager.workflow, paths = w.openWorkflows.map((x) => x.path);
        return { now: w.activeWorkflow?.path ?? null, from: paths.indexOf(w.activeWorkflow?.path), to: paths.indexOf(${JSON.stringify(path)}) }; })()`);
      if (at.now === path) return hops;
      if (at.from < 0 || at.to < 0) throw new Error(`cannot switch from ${at.now} to ${path}: not among the open tabs`);
      const command = at.to < at.from ? "Workspace.PreviousOpenedWorkflow" : "Workspace.NextOpenedWorkflow";
      hops.push(`${command} from ${at.now}`);
      await cdp.evaluate(`window.app.extensionManager.command.execute(${JSON.stringify(command)})`);
      await sleep(1000);
    }
    throw new Error(`did not reach ${path} in 6 tab switches: ${hops.join("; ")}`);
  };

  // 08c. Back to A's tab: its node reads A's run again, from the store the frontend restored for that workflow.
  await segment("08c", async () => {
    await cdp.evaluate(`document.querySelector(".ppx-overlay")?.remove()`);
    probes.hops = await switchTo(wfA);
    await probe("A-after-tab-switch");
    await untilIn(cdp, `window.app.extensionManager.workflow.activeWorkflow?.path === ${JSON.stringify(wfA)} && Boolean(window.app.graph.getNodeById(${T_ID}))`, "workflow A's tab", 30);
    await probe("A-active-0s");
    await sleep(1500);
    probes.backToA = await state();
    const restored = probes.backToA.target ?? null;
    record("08c: the frontend gives workflow A's tab its own token back", restored === tokenA, `expected ${tokenA}, store has ${restored}`);
    await sleep(1500);
    await probe("A-active-3s");
    // Setup records: unless A's tab really shows A's graph and A's outputs, the 08c assertions below test nothing and do not count.
    const setup = await cdp.evaluate(`(() => {
      const w = window.app.extensionManager.workflow, g = window.app.graph, node = g.getNodeById(${T_ID});
      return { active: w.activeWorkflow?.path ?? null, notBsNode: node !== null && node !== window.__b803, rebuilt: node !== null && node !== window.__a803,
        t801: g.getNodeById(801)?.type ?? null, t802: g.getNodeById(802)?.type ?? null, t804: g.getNodeById(804)?.type ?? null,
        file804: window.app.nodeOutputs?.[804]?.images?.[0]?.filename ?? null };
    })()`);
    probes.setup = setup;
    record("08c setup: workflow A's tab is the active workflow", setup.active === wfA, `active ${setup.active}, A ${wfA}`);
    record("08c setup: A's tab shows A's graph, not B's", setup.notBsNode && setup.t801 === "LoadImage" && setup.t802 === "ImageInvert" && setup.t804 === "SaveImage", JSON.stringify(setup));
    record("08c setup: A's output store holds A's own SaveImage file", Boolean(setup.file804) && setup.file804 === probes["A-ran"]?.appFile804 && setup.file804 !== probes["B-ran"]?.appFile804,
      `store ${setup.file804}, A ran ${probes["A-ran"]?.appFile804}, B ran ${probes["B-ran"]?.appFile804}`);
    await probe("A-before-app-open");
    mark = requests.length;
    await openTargetApp(cdp, "08c workflow A");
    await probe("A-after-app-open");
    const backA = await textsOf(cdp);
    const askedA = since(mark);
    record("08c: A's node shows its exact preview again", /^Exact 1:\d(\.\d)?$/.test(backA.chip ?? ""), JSON.stringify(backA));
    record("08c: A read its own run, not B's", askedA.some((url) => url.includes(`/preview/${tokenA}`)) && !askedA.some((url) => url.includes(tokenB)), askedA.join(" "));
    record("08c: A made no request to a node-id route", !askedA.some((url) => ID_ROUTE.test(url)), askedA.filter((url) => ID_ROUTE.test(url)).join(" "));
  });

  // A probe and not a check: what the output store holds after the page is loaded again.
  await segment("08d", async () => {
    await cdp.evaluate(`document.querySelector(".ppx-overlay")?.remove(); window.__m208Marker = 1`);
    await cdp.send("Page.reload");
    await sleep(1500);
    await untilIn(cdp, `window.__m208Marker === undefined && Boolean(window.app?.graph && window.LiteGraph)`, "the frontend after a reload", 60);
    await sleep(3000);
    probes.afterReload = await state();
    console.log("08 probes:", JSON.stringify(probes));
    record("08d: the output store after a page reload was recorded (probe, see 08-probes.json)", true, `keys ${JSON.stringify(probes.afterReload.keys)}`);
  });
  cdp.timeoutMs = 0;
}

async function runScenarios(cdp, base) {
  const only = options.scenario && options.scenario !== "true" ? options.scenario.split(",") : null;
  for (const scenario of SCENARIOS) {
    if (only && !only.includes(scenario.id)) continue;
    try { await runScenario(cdp, base, scenario); } catch (error) { record(`${scenario.id}: ${scenario.name}`, false, String(error.message).split("\n")[0]); }
  }
  // The two-workflow scenarios need the real frontend's workflow tabs, so they run in host mode only, and last (08d reloads the page).
  if (mode === "host" && (!only || only.some((id) => id.startsWith("08")))) {
    try { await scenario08(cdp); } catch (error) { record("08: two workflows share a node id", false, String(error.message).split("\n")[0]); }
  }
}

// The native select is the list control. Its drawn result must still match the Main board's closed control.
async function listGeometry(cdp) {
  const m = await cdp.evaluate(`(() => {
    const box = document.querySelector(".ppx-selectbox");
    const select = box.querySelector("select");
    const chevron = box.querySelector(".ppx-icon");
    const s = select.getBoundingClientRect(), c = chevron.getBoundingClientRect();
    return { right: s.right - c.right, padding: parseFloat(getComputedStyle(select).paddingRight), width: c.width, center: (c.y + c.height / 2) - (s.y + s.height / 2) };
  })()`);
  record("choiceList chevron right inset 10 +-0.5", Math.abs(m.right - 10) <= 0.5, JSON.stringify(m));
  record("choiceList padding-right >= chevron + 10 + 8", m.padding >= m.width + 18, JSON.stringify(m));
  record("choiceList chevron vertically centered +-0.5", Math.abs(m.center) <= 0.5, JSON.stringify(m));
}

// The section `general` is an always-open, title-only group card: an h2, no disclosure button, no chevron, no meta,
// and the face of a group card.
async function generalCard(cdp) {
  const m = await cdp.evaluate(`(() => {
    const title = document.querySelector("h2.ppx-group-title");
    const card = title?.closest(".ppx-section");
    if (!card) return null;
    const preset = getComputedStyle(document.querySelector(".ppx-preset"));
    const s = getComputedStyle(card), t = getComputedStyle(title);
    return {
      head: card.querySelectorAll(".ppx-section-head").length, chevron: card.querySelectorAll(".ppx-section-head .ppx-icon, .ppx-section-title ~ .ppx-icon").length,
      meta: card.querySelectorAll(".ppx-section-meta").length, hidden: card.querySelector(".ppx-section-body").hidden,
      font: [t.fontSize, t.lineHeight, t.fontWeight], face: [s.backgroundColor, s.borderTopLeftRadius, s.paddingTop, s.paddingLeft], presetFace: [preset.backgroundColor, preset.borderTopLeftRadius, preset.paddingTop, preset.paddingLeft],
    };
  })()`);
  const g = (id, ok, detail) => record(`general card.${id}`, ok, detail);
  g("exists as an h2 group card", m !== null, JSON.stringify(m));
  if (!m) return;
  g("no disclosure button, chevron or meta", m.head === 0 && m.chevron === 0 && m.meta === 0, JSON.stringify(m));
  g("always open", m.hidden === false, JSON.stringify(m));
  g("title 14 / 20 / 600", m.font.join(" ") === "14px 20px 600", JSON.stringify(m.font));
  g("face equals the preset group card", JSON.stringify(m.face) === JSON.stringify(m.presetFace), JSON.stringify([m.face, m.presetFace]));
}

// The geometry the spec names: measured on the real elements, in CSS pixels.
async function geometry(cdp, tag = "") {
  const m = await cdp.evaluate(`(() => {
    const q = (selector) => document.querySelector(selector);
    const r = (selector) => { const e = q(selector); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
    const widths = (selector) => [...document.querySelectorAll(selector)].map((e) => { const b = e.getBoundingClientRect(); return { w: b.width, y: b.y }; });
    const panel = r(".ppx-panel"), main = r(".ppx-main"), footer = q(".ppx-footer");
    const footerStyle = getComputedStyle(footer);
    const glass = [...document.querySelectorAll(".ppx-overlay *")].filter((e) => { const s = getComputedStyle(e); return (s.backdropFilter && s.backdropFilter !== "none") || (s.webkitBackdropFilter && s.webkitBackdropFilter !== "none"); }).map((e) => e.className);
    const small = [...document.querySelectorAll(".ppx-overlay *")].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).filter((e) => parseFloat(getComputedStyle(e).fontSize) < 11 || getComputedStyle(e).textTransform === "uppercase").map((e) => e.className + ":" + e.textContent.slice(0, 20));
    return {
      panel, header: r(".ppx-header"), sidebar: r(".ppx-sidebar"), main, toolbar: r(".ppx-toolbar"), stage: r(".ppx-stage"), status: r(".ppx-status"),
      primary: r(".ppx-primary"), footerRight: footer.getBoundingClientRect().right - parseFloat(footerStyle.paddingRight),
      manage: widths(".ppx-manage .ppx-secondary"), label: r(".ppx-row-label"), field: (() => { const e = [...document.querySelectorAll(".ppx-num")].find((x) => x.getClientRects().length); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; })(), glass, small,
      family: getComputedStyle(q(".ppx-panel")).fontFamily, statusLines: q(".ppx-status").scrollHeight <= q(".ppx-status").clientHeight + 1,
      toolbarCenter: (() => { const t = r(".ppx-toolbar"), s = r(".ppx-stage"); return Math.abs((t.x + t.w / 2) - (s.x + s.w / 2)); })(),
      scrolls: (() => { const e = q(".ppx-scroll"); return e.scrollHeight > e.clientHeight; })(),
      fadeMask: getComputedStyle(q(".ppx-scroll")).maskImage,
    };
  })()`);
  const near = (a, b, tolerance = 1) => Math.abs(a - b) <= tolerance;
  const g = (id, ok, detail) => record(tag ? `${tag}: geometry.${id}` : `geometry.${id}`, ok, detail);
  g("title bar 48 high at an 8 px inset", near(m.header.y - m.panel.y, 8) && near(m.header.x - m.panel.x, 8) && near(m.panel.right - m.header.right, 8) && near(m.header.h, 48), JSON.stringify(m.header));
  g("sidebar 400 wide from 64 to the bottom", near(m.sidebar.w, 400) && near(m.sidebar.y - m.panel.y, 64) && near(m.panel.bottom - m.sidebar.bottom, 0), JSON.stringify(m.sidebar));
  g("preview well at 400, 72, insets 16", near(m.main.x - m.panel.x, 400) && near(m.main.y - m.panel.y, 72) && near(m.panel.right - m.main.right, 16) && near(m.panel.bottom - m.main.bottom, 16), JSON.stringify(m.main));
  g("toolbar 12 px from the stage top, centered", near(m.toolbar.y - m.stage.y, 12) && m.toolbarCenter <= 1, `top ${m.toolbar.y - m.stage.y}, off center ${m.toolbarCenter}`);
  g("status bar 44 high, one line", near(m.status.h, 44) && m.statusLines, JSON.stringify(m.status));
  g("a single button's right edge is its container's content edge", near(m.primary.right, m.footerRight), `${m.primary.right} vs ${m.footerRight}`);
  g("New, Save, Delete: one row of equal widths", m.manage.length === 3 && m.manage.every((c) => near(c.w, m.manage[0].w) && near(c.y, m.manage[0].y)), JSON.stringify(m.manage));
  if (m.label) g("setting label column is 104", near(m.label.w, 104), `${m.label.w}`);
  if (m.field) g("number field is 84 x 32", near(m.field.w, 84) && near(m.field.h, 32), JSON.stringify(m.field));
  g("backdrop filter only on the glass roles", m.glass.every((c) => /ppx-(header|toolbar|compare|split-handle)/.test(c)) && m.glass.length >= 2, JSON.stringify(m.glass));
  g("a system font first, no Inter", /^-apple-system/.test(m.family) && !/Inter/.test(m.family), m.family);
  g("no text under 11 px or in capitals", m.small.length === 0, JSON.stringify(m.small));
  g("the sidebar keeps its bottom fade", /linear-gradient/.test(m.fadeMask), m.fadeMask);
}

main().catch((error) => { console.error(error); process.exit(2); });
