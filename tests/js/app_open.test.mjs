// Smoke test: the real APP source opens for every node type and its controls run, against a minimal
// fake DOM. It catches broken references and wiring. Layout, focus and drawing are the host checklist's.
import assert from "node:assert/strict";
import { test } from "node:test";

import { loadApp, loadModules, SCHEMA, settle, splitImports } from "./app_stand_in.mjs";

const { core, source, open } = await loadApp();

// The tests below run only some paths; a name the APP forgot to import throws on the others, in the browser.
test("every core export the APP uses is imported", async () => {
  const modules = await loadModules();
  const app = splitImports(await modules.read("orion4d_fxmax.js"));
  const used = (name) => new RegExp(`(?<![\\w$])(?<!(?<!\\.)\\.)${name}(?![\\w$])`).test(app.source);
  const declared = (name) => new RegExp(`(?:function|const|let|class)\\s+${name}(?![\\w$])`).test(app.source);
  const exported = [...Object.keys(modules.core), ...Object.keys(modules.preview)];
  assert.deepEqual(exported.filter((name) => used(name) && !declared(name) && !app.imported.has(name)), []);
});

// An input a file feeds: the frame the node shows comes from the file, as the APP's own smoke tests need one, and the
// node has not run, so the preview stays the local one.
function fileFed() {
  const nodes = [{ id: 3, type: "LoadImage", inputs: [], widgets: [{ name: "image", value: "a.png" }] }];
  const graph = { links: { 1: { origin_id: 3 } }, getNodeById: (id) => nodes.find((n) => n.id === id) ?? null, setDirtyCanvas() {}, change() {} };
  return { graph, appGraph: graph, inputs: [{ name: "image", link: 1 }] };
}

const classes = [...source.matchAll(/^ {2}(Orion4D_FXMax\w*): \{ nodeType: "(\w+)" \}/gm)].map(([, name, type]) => [name, type]);

test("the APP opens for every node type and every control applies", async () => {
  assert.equal(classes.length, 16);
  for (const [comfyClass, type] of classes) {
    const { overlay, node, message } = await open(comfyClass, fileFed());
    const layout = core.appLayout(SCHEMA, type);
    assert.equal(overlay.one("ppx-title").textContent, layout.appName, type);
    assert.equal(overlay.one("ppx-parity").hidden, false, type);
    assert.equal(overlay.one("ppx-empty").hidden, true, type);
    assert.equal(overlay.one("ppx-resolution").textContent, "4 × 3 → preview 4 × 3", type);
    assert.equal(message(), "Local preview updated", type);

    const sections = overlay.all("ppx-section");
    assert.equal(sections.length, layout.sections.length, type);
    sections.forEach((section, index) => {
      const { id, open: startsOpen, controls } = layout.sections[index];
      const [head, content] = section.children;
      if (id === "general") {
        // R28: the group card of the general controls is always open and has no disclosure button, chevron or meta.
        assert.equal(head.tagName, "H2", `${type} ${id}`);
        assert.equal(head.attributes["aria-expanded"], undefined, `${type} ${id}`);
        assert.equal(content.hidden, false, `${type} ${id}`);
        assert.equal(section.all("ppx-section-meta").length, 0, `${type} ${id}`);
      } else {
        assert.equal(head.attributes["aria-expanded"], String(startsOpen), `${type} ${id}`);
        head.click();
        assert.equal(content.hidden, startsOpen, `${type} ${id}`);
        head.click();
      }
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
          const max = core.numericSpec(SCHEMA, type, control.key).max;
          assert.equal(content.one("ppx-notice").textContent, core.clampNotice(control.name ?? control.label, max),
            `${type} ${control.key}`);
        } else if (control.kind === "switch") {
          const toggle = row.one("ppx-toggle");
          if (toggle.attributes["aria-checked"] === "true") toggle.click();
          toggle.click();
          assert.equal(toggle.attributes["aria-checked"], "true", `${type} ${control.key}`);
          assert.equal(JSON.parse(node.widgets[1].value).settings[control.key], true, `${type} ${control.key}`);
        } else if (control.kind === "select" && core.controlKind(control) === "segmented") {
          row.all("ppx-key").at(-1).click();
          assert.equal(JSON.parse(node.widgets[1].value).settings[control.key], control.options.at(-1)[0], `${type} ${control.key}`);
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
  const { body, overlay, window, requests, message } = await open("Orion4D_FXMax_FilmGrain", fileFed());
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

test("without a frame the APP shows the empty card and a waiting chip, and no message", async () => {
  const { overlay, message } = await open("Orion4D_FXMax", { cachedFrame: false });
  assert.equal(overlay.one("ppx-empty").hidden, false);
  assert.equal(overlay.one("ppx-empty").children[1].textContent, "No input connected");
  assert.equal(overlay.one("ppx-resolution").textContent, "No cached frame yet");
  // R10 and R25: the chip says what is awaited, in the information tone, and the status message stays empty.
  assert.equal(overlay.one("ppx-parity").hidden, false);
  assert.equal(overlay.one("ppx-parity").textContent, "Waiting for an input");
  assert.equal(overlay.one("ppx-parity").dataset.tone, "info");
  assert.equal(message(), "");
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

// M2-08: the server's node-id routes answer with the latest run of an id, which may be another workflow's. Not asked, ever.
const NODE_ID_ROUTE = /\/orion4d_fxmax\/(?:image|status)\//;

test("an evicted token, or none, reads nothing, and asks no node-id route", async () => {
  for (const options of [{ token: "abc", stored: false }, {}]) {
    const app = await open("Orion4D_FXMax_Clarity", options);
    for (let i = 0; i < 5; i += 1) await settle();
    assert.deepEqual(app.images, [], JSON.stringify(options));
    assert.deepEqual(app.requests.filter((request) => NODE_ID_ROUTE.test(request)), [], JSON.stringify(options));
  }
});

test("a node that never ran shows the waiting card, whatever the server holds for its id", async () => {
  const { overlay, message } = await open("Orion4D_FXMax_Clarity", { cachedFrame: true });
  assert.equal(overlay.one("ppx-empty").hidden, false);
  assert.equal(overlay.one("ppx-parity").textContent, "Waiting for an input");
  assert.equal(message(), "");
});

const ran = (token) => ({ orion4d_fxmax_preview: [{ token }] });
const ownRun = ["preview/own?kind=original", "preview/own?kind=mask"];

test("a node rebuilt by the frontend takes its token back from the output store", async () => {
  assert.deepEqual(await cacheReads({ outputs: { 7: ran("own") } }), ownRun);
  assert.deepEqual(await cacheReads({ token: "own", outputs: { 7: ran("older") } }), ownRun);
});

test("inside a subgraph the store is read under the qualified id", async () => {
  const graph = { id: "0b6c2f9e-1111-4222-8333-944445555666", links: {}, getNodeById: () => null };
  const outputs = { 7: ran("another"), [`${graph.id}:7`]: ran("own") };
  assert.deepEqual(await cacheReads({ graph, outputs }), ownRun);
});

test("a cached run records what a recovered token's run read", async () => {
  const { extension, node } = await open("Orion4D_FXMax_Clarity", { outputs: { 7: ran("own") } });
  assert.equal(node.__o4dPreviewToken, "own");
  const nodeType = { prototype: {} };
  await extension.beforeRegisterNodeDef(nodeType, { name: "Orion4D_FXMax_Clarity" });
  nodeType.prototype.onExecuted.call(node, ran("own"));
  assert.equal(node.__o4dPreviewSources?.token, "own");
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
