// The real APP source of a web directory, opened against a minimal fake DOM and server. Used by
// app_open.test.mjs, and by app_urls.mjs for the host's path-prefix check.
import { readFile } from "node:fs/promises";

// The schema the server sends, as scripts/export_schema.py wrote it; test_settings_schema.py holds it equal
// to the module.
export const SCHEMA = JSON.parse(await readFile(new URL("../schema_snapshot.json", import.meta.url), "utf8"));

// A preset the stand-in server does not have: it answers with another one and says so.
const GONE = { success: true, name: "Gone", fallback: true, substituted: "Soft Portrait", settings: {} };

export const settle = () => new Promise((resolve) => setImmediate(resolve));

class Events {
  listeners = {};
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== listener); }
  fire(type, event = {}) {
    const full = { target: this, preventDefault() {}, stopPropagation() {}, ...event };
    return (this.listeners[type] ?? []).map((listener) => listener(full));
  }
}

const context2d = () => new Proxy({
  getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(128), width: w, height: h }),
  measureText: (text) => ({ width: text.length * 6 }),
}, { get: (target, name) => (name in target ? target[name] : () => {}), set: () => true });

class Element extends Events {
  children = [];
  attributes = {};
  dataset = {};
  classes = new Set();
  style = { setProperty() {} };
  value = "";
  hidden = false;
  parent = null;
  text = "";
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); }
  get className() { return [...this.classes].join(" "); }
  set className(value) { this.classes = new Set(value.split(" ").filter(Boolean)); }
  get classList() {
    const set = this.classes;
    const toggle = (name, on = !set.has(name)) => { if (on) set.add(name); else set.delete(name); return on; };
    return {
      add: (...names) => names.forEach((name) => set.add(name)),
      remove: (...names) => names.forEach((name) => set.delete(name)),
      contains: (name) => set.has(name), toggle,
    };
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent ?? c).join("") : this.text; }
  set textContent(value) { this.children = []; this.text = String(value); }
  set innerHTML(value) { this.textContent = ""; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) { if (node instanceof Element) node.parent = this; this.children.push(node); return node; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  *walk() { yield this; for (const child of this.children) if (child instanceof Element) yield* child.walk(); }
  all(className) { return [...this.walk()].filter((el) => el.classes.has(className)); }
  one(className) { return this.all(className)[0]; }
  contains(node) { return [...this.walk()].includes(node); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  getContext() { return context2d(); }
  click() { return this.fire("click"); }
  blur() {}
}

const moduleUrl = (text) => `data:text/javascript;charset=utf-8,${encodeURIComponent(text)}`;

// The two modules without ComfyUI in them. A data: URL resolves no relative import, so the preview
// core's is pointed at the same URL as the UI core: one instance of it, as in the browser.
export async function loadModules(web = new URL("../../web/", import.meta.url)) {
  const read = (name) => readFile(new URL(name, web), "utf8");
  const coreUrl = moduleUrl(await read("filmhouse_ui_core.js"));
  const preview = (await read("filmhouse_preview_core.js")).replace('"./filmhouse_ui_core.js"', JSON.stringify(coreUrl));
  return { core: await import(coreUrl), preview: await import(moduleUrl(preview)), read };
}

// The APP's source without its import statements, and the names it takes from the package's own modules.
export function splitImports(text) {
  const lines = text.replace(/\r\n/g, "\n");
  const lists = [...lines.matchAll(/^import\s+\{([^}]*)\}\s+from\s+"\.\/[^"]+";/gm)];
  return {
    imported: new Set(lists.flatMap(([, list]) => list.split(",").map((name) => name.trim()).filter(Boolean))),
    source: lines.replace(/^import\s[\s\S]*?from\s+"[^"]+";\n/gm, ""),
  };
}

export async function loadApp(web = new URL("../../web/", import.meta.url)) {
  const { core, preview, read } = await loadModules(web);
  const { imported, source } = splitImports(await read("filmhouse.js"));
  // Bind only what the APP imports from the two cores. Handing it every export lets a missing import pass every
  // test here and throw only in the browser: that lost the missing-preset notice, and the APP then replaced a
  // preset without saying so.
  const bound = Object.fromEntries(Object.entries({ ...core, ...preview }).filter(([name]) => imported.has(name)));

  async function open(comfyClass, options = {}) {
    const { cachedFrame = true, preset = "Soft Portrait", raw = "", token, stored = true } = options;
    // listed: the preset the server has. echoNames: it answers each preset request with the name asked.
    // fetch, and loadImage(url) -> loaded: a real server in place of the stand-in one.
    // settings: what the server's preset reply holds.
    const { listed = "Soft Portrait", echoNames = false, apiBase = "", inputs = [], graph, appGraph, sources, size } = options;
    const saved = new Set([listed]);
    const calls = [];
    const images = [];
    let extension;
    const body = new Element("body");
    const window = new Events();
    const document = {
      body, head: new Element("head"), activeElement: null,
      createElement: (tag) => new Element(tag),
      querySelector: (selector) => body.one(selector.slice(1)) ?? null,
    };
    const Image = class {
      naturalWidth = 4;
      naturalHeight = 3;
      set src(url) {
        // A blob: URL is a picture the APP already holds, not a request to the server.
        if (!url.startsWith("blob:")) images.push(url.replace(/[?&]t=\d+/g, ""));
        const settled = (found) => (found ? this.onload?.() : this.onerror?.(new Error("404")));
        if (options.loadImage) options.loadImage(url).then(settled);
        else queueMicrotask(() => settled(cachedFrame && (url.includes("original") || url.includes("/view?") || url.startsWith("blob:"))));
      }
    };
    const ImageData = class {
      constructor(data, width, height) {
        Object.assign(this, typeof data === "number" ? { width: data, height: width, data: new Uint8ClampedArray(data * width * 4) }
          : { data, width, height });
      }
    };
    const requests = [];
    const delays = [];
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      requests.push(`${method} ${url}`);
      calls.push({ method, url, body: init.body ?? null });
      // schemaReply(): the schema route's answer in place of the schema.
      if (url.includes("/filmhouse/schema")) {
        return options.schemaReply?.() ?? { ok: true, status: 200, json: async () => SCHEMA, text: async () => JSON.stringify(SCHEMA) };
      }
      if (url.includes("/preview/") && !stored) return { ok: false, status: 404, text: async () => "Not found" };
      const asked = echoNames ? /\/preset\/[^/]+\/([^/?]+)/.exec(url)?.[1] : undefined;
      const name = asked === undefined ? listed : decodeURIComponent(asked);
      if (method === "POST") saved.add(name);
      if (method === "DELETE") saved.delete(name);
      const reply = url.includes("/preset/") && url.includes("/Gone?")
        ? GONE : { success: true, name, presets: echoNames ? [...saved] : [listed], sources, settings: options.settings ?? {} };
      // render(body): the render route's answer in place of a picture.
      if (url.includes("/render/")) return options.render?.(init.body) ?? { ok: true, status: 200, blob: async () => new Blob(["png"]) };
      // The original's region is a picture too.
      if (url.includes("region=")) return { ok: true, status: 200, blob: async () => new Blob(["png"]) };
      // size: what a status route says about the frame it stores.
      if (url.includes("/status")) Object.assign(reply, size);
      return { ok: true, status: 200, json: async () => reply, text: async () => JSON.stringify(reply) };
    };
    // The frontend's API client, as far as the APP uses it: every route gets the prefix and /api.
    const apiURL = (route) => `${apiBase}${route.startsWith("/api") ? "" : "/api"}${route}`;
    const names = {
      ...bound, document, window, Image, ImageData, fetch: options.fetch ?? fetch,
      api: { api_base: apiBase, apiURL, fetchApi: (route, init) => (options.fetch ?? fetch)(apiURL(route), init) },
      app: {
        // outputs: the frontend's own store of node outputs, by node locator id.
        nodeOutputs: options.outputs,
        canvas: {}, graph: appGraph ?? { setDirtyCanvas() {}, change() {}, getNodeById: () => null, links: {} },
        registerExtension(value) { extension = value; },
      },
      ResizeObserver: class { observe() {} disconnect() {} },
      setTimeout: (fn, ms) => { delays.push(ms); fn(); return 0; },
      clearTimeout: () => {},
      confirm: () => true,
      prompt: () => "Mine",
      console: { ...console, warn: () => {} },
    };
    // To see what the APP hands to the preview math.
    if (options.applyPreviewEffect) names.applyPreviewEffect = options.applyPreviewEffect;
    const [openApp, syncFromPreset] = new Function(...Object.keys(names),
      `${source}\nreturn [openSharpnessApp, syncEmbeddedSettingsFromSelectedPreset];`)(...Object.values(names));
    const node = {
      id: 7, comfyClass, inputs, graph, setDirtyCanvas() {},
      widgets: [{ name: "preset", value: preset, options: { values: [] } }, { name: "raw_settings", value: raw }],
    };
    if (token) node.__filmhousePreviewToken = token;
    // ran: the node ran with this token before the APP opens; afterRun then changes the graph.
    if (options.ran) {
      class NodeType {}
      await extension.beforeRegisterNodeDef(NodeType, { name: comfyClass });
      NodeType.prototype.onExecuted.call(node, { filmhouse_preview: [{ token: options.ran }] });
      options.afterRun?.(node);
    }
    await openApp(node);
    await settle();
    const overlay = body.one("ppx-overlay");
    return {
      body: document.body, overlay, window, node, requests, calls, images, extension, openApp, syncFromPreset, delays,
      message: () => overlay.one("ppx-message").textContent,
    };
  }

  return { core, source, open };
}
