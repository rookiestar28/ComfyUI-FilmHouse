// Smoke test: the real APP source opens for every node type and its controls run, against a minimal
// fake DOM. It catches broken references and wiring. Layout, focus and drawing are the host checklist's.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (name) => readFile(new URL(`../../web/${name}`, import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(await read("fxmax_ui_core.js"))}`);
const source = (await read("orion4d_fxmax.js")).replace(/\r\n/g, "\n").replace(/^import\s[\s\S]*?from\s+"[^"]+";\n/gm, "");

const settle = () => new Promise((resolve) => setImmediate(resolve));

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

// A preset the stand-in server does not have: it answers with another one and says so.
const GONE = { success: true, name: "Gone", fallback: true, substituted: "Soft Portrait", settings: {} };

async function open(comfyClass, options = {}) {
  const { cachedFrame = true, preset = "Soft Portrait", raw = "", token, stored = true } = options;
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
      images.push(url.replace(/[?&]t=\d+/g, ""));
      queueMicrotask(() => (cachedFrame && url.includes("original") ? this.onload?.() : this.onerror?.(new Error("404"))));
    }
  };
  const ImageData = class {
    constructor(data, width, height) {
      Object.assign(this, typeof data === "number" ? { width: data, height: width, data: new Uint8ClampedArray(data * width * 4) }
        : { data, width, height });
    }
  };
  const requests = [];
  const fetch = async (url, options = {}) => {
    requests.push(`${options.method || "GET"} ${url}`);
    if (url.includes("/preview/") && !stored) return { ok: false, status: 404, text: async () => "Not found" };
    const reply = url.includes("/preset/") && url.includes("/Gone?")
      ? GONE : { success: true, name: "Soft Portrait", presets: ["Soft Portrait"], settings: {} };
    return { ok: true, status: 200, json: async () => reply, text: async () => JSON.stringify(reply) };
  };
  const names = {
    ...core, document, window, Image, ImageData, fetch,
    app: {
      canvas: {}, graph: { setDirtyCanvas() {}, change() {}, getNodeById: () => null, links: {} },
      registerExtension(value) { extension = value; },
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    confirm: () => true,
    prompt: () => "Mine",
    console: { ...console, warn: () => {} },
  };
  const [openApp, syncFromPreset] = new Function(...Object.keys(names),
    `${source}\nreturn [openSharpnessApp, syncEmbeddedSettingsFromSelectedPreset];`)(...Object.values(names));
  const node = {
    id: 7, comfyClass, inputs: [], setDirtyCanvas() {},
    widgets: [{ name: "preset", value: preset, options: { values: [] } }, { name: "raw_settings", value: raw }],
  };
  if (token) node.__o4dPreviewToken = token;
  await openApp(node);
  await settle();
  const overlay = body.one("ppx-overlay");
  return {
    body, overlay, window, node, requests, images, extension, syncFromPreset,
    message: () => overlay.one("ppx-message").textContent,
  };
}

const classes = [...source.matchAll(/^ {2}(Orion4D_FXMax\w*): \{ nodeType: "(\w+)" \}/gm)].map(([, name, type]) => [name, type]);

test("the APP opens for every node type and every control applies", async () => {
  assert.equal(classes.length, 16);
  for (const [comfyClass, type] of classes) {
    const { overlay, node, message } = await open(comfyClass);
    const layout = core.APP_LAYOUTS[type];
    assert.equal(overlay.one("ppx-title").textContent, layout.appName, type);
    assert.equal(overlay.one("ppx-parity").hidden, false, type);
    assert.equal(overlay.one("ppx-empty").hidden, true, type);
    assert.equal(overlay.one("ppx-resolution").textContent, "preview 4 × 3", type);
    assert.equal(message(), "Local preview updated", type);

    const sections = overlay.all("ppx-section");
    assert.equal(sections.length, layout.sections.length, type);
    sections.forEach((section, index) => {
      const { id, open: startsOpen, controls } = layout.sections[index];
      const [head, content] = section.children;
      assert.equal(head.attributes["aria-expanded"], String(startsOpen), `${type} ${id}`);
      head.click();
      assert.equal(content.hidden, startsOpen, `${type} ${id}`);
      head.click();
      for (const [at, control] of controls.entries()) {
        const row = content.children[at];
        if (control.kind === "number") {
          const input = row.one("ppx-num");
          input.value = "1e99";
          input.fire("input");
          input.fire("keydown", { key: "Enter" });
          input.value = "999999999";
          input.fire("input");
          input.fire("keydown", { key: "Enter" });
          const max = core.numericSpec(type, control.key).max;
          assert.equal(content.one("ppx-notice").textContent, core.clampNotice(control.name ?? control.label, max),
            `${type} ${control.key}`);
        } else if (control.kind === "switch") {
          row.all("ppx-switch-option")[1].click();
          assert.equal(JSON.parse(node.widgets[1].value).settings[control.key], true, `${type} ${control.key}`);
        } else if (control.kind === "select") {
          const select = [...row.walk()].find((el) => el.tagName === "SELECT");
          select.value = control.options.at(-1)[0];
          select.fire("change");
          assert.equal(JSON.parse(node.widgets[1].value).settings[control.key], select.value, `${type} ${control.key}`);
        }
        assert.equal(message(), "Local preview updated", `${type} ${control.key}`);
      }
    });
    assert.equal(overlay.one("ppx-preset-state").textContent, "Modified", type);
  }
});

test("toolbar, keyboard, presets and close", async () => {
  const { body, overlay, window, requests, message } = await open("Orion4D_FXMax_FilmGrain");
  const pressed = () => overlay.all("ppx-segment").filter((b) => b.attributes["aria-pressed"] === "true")
    .map((b) => b.textContent);
  assert.deepEqual(pressed(), ["Pan", "Split"]);
  for (const button of overlay.all("ppx-segment")) button.click();
  assert.deepEqual(pressed(), ["Zoom", "Side by side"]);
  for (const button of overlay.all("ppx-ghost")) button.click();
  assert.match(overlay.one("ppx-zoom").textContent, /^\d+%$/);

  const canvas = overlay.one("ppx-stage").children[0];
  const button = overlay.one("ppx-section-head");
  window.fire("keydown", { code: "Space", target: button });
  assert.ok(canvas.classes.has("space-pan"), "after a click, Space pans");
  window.fire("keyup", { code: "Space", target: button });
  window.fire("keydown", { key: "Tab", target: button });
  window.fire("keydown", { code: "Space", target: button });
  assert.ok(!canvas.classes.has("space-pan"), "after Tab, Space is the button's");

  const [newBtn, saveBtn, deleteBtn] = overlay.all("ppx-secondary");
  const run = async (element) => { element.click(); for (let i = 0; i < 20; i += 1) await settle(); };
  await run(newBtn);
  assert.equal(message(), "Preset created: Soft Portrait");
  await run(saveBtn);
  assert.match(message(), /^Preset saved: /);
  await run(deleteBtn);
  assert.equal(message(), "Preset deleted.");
  assert.ok(requests.some((r) => r.startsWith("DELETE ")));
  await run(overlay.one("ppx-primary"));
  assert.equal(body.one("ppx-overlay"), undefined);
});

test("without a frame the APP shows the empty card and no preview badge", async () => {
  const { overlay, message } = await open("Orion4D_FXMax", { cachedFrame: false });
  assert.equal(overlay.one("ppx-empty").hidden, false);
  assert.equal(overlay.one("ppx-empty").children[1].textContent, "No input connected");
  assert.equal(overlay.one("ppx-resolution").textContent, "No cached frame yet");
  assert.equal(overlay.one("ppx-parity").hidden, true);
  assert.equal(message(), "Waiting for an input");
});

const NOTICE = "Preset \u201cGone\u201d was not found. Showing \u201cSoft Portrait\u201d instead.";

test("a missing preset is named when another one takes its place", async () => {
  const { overlay, node } = await open("Orion4D_FXMax_Clarity", { preset: "Gone" });
  assert.equal(overlay.all("ppx-notice")[0].textContent, NOTICE);
  assert.equal(node.widgets[0].value, "Soft Portrait");
  assert.equal(JSON.parse(node.widgets[1].value).preset, "Soft Portrait");
});

test("embedded settings stay, and nothing is replaced, when their preset is missing here", async () => {
  const embedded = JSON.stringify({ version: 6, node_type: "clarity", preset: "Gone", settings: { clarity_strength: 0.8 } });
  const { overlay, node } = await open("Orion4D_FXMax_Clarity", { preset: "Gone", raw: embedded });
  assert.equal(overlay.all("ppx-notice")[0].textContent, "");
  assert.equal(node.widgets[0].value, "Gone");
  assert.equal(node.widgets[1].value, embedded);
});

// Embedding a substitute under the missing name would get past the queue's refusal.
test("picking a missing preset on the node embeds nothing", async () => {
  const { node, syncFromPreset } = await open("Orion4D_FXMax_Clarity");
  const before = node.widgets[1].value;
  await syncFromPreset(node, { nodeType: "clarity" }, "Gone");
  assert.equal(node.widgets[1].value, before);
});

const cacheReads = async (options) => {
  const { images } = await open("Orion4D_FXMax_Clarity", options);
  for (let i = 0; i < 5; i += 1) await settle();
  return images.map((url) => url.replace(/^.*\/orion4d_fxmax\//, ""));
};

test("the APP reads the frame and its mask from the node's own run", async () => {
  assert.deepEqual(await cacheReads({ token: "abc" }), ["preview/abc?kind=original", "preview/abc?kind=mask"]);
});

test("an evicted token, or none, reads the node id for both", async () => {
  const legacy = ["image/7?kind=original", "image/7?kind=mask"];
  assert.deepEqual(await cacheReads({ token: "abc", stored: false }), legacy);
  assert.deepEqual(await cacheReads({}), legacy);
});

test("an executed node keeps the token of its run", async () => {
  const { extension } = await open("Orion4D_FXMax_Clarity");
  const nodeType = { prototype: {} };
  await extension.beforeRegisterNodeDef(nodeType, { name: "Orion4D_FXMax_Clarity" });
  const node = {};
  nodeType.prototype.onExecuted.call(node, { orion4d_fxmax_preview: [{ token: "abc" }] });
  nodeType.prototype.onExecuted.call(node, {});
  assert.equal(node.__o4dPreviewToken, "abc");
});
