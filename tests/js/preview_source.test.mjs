// Preview-source resolution, frame verdicts, video frame extraction and the load order of
// web/filmhouse_ui_core.js, with plain objects standing in for graph nodes and the <video> element.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../../web/filmhouse_ui_core.js", import.meta.url), "utf8");
const core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);

const node = (type, { id = 1, title, widgets = {}, linked = [], feeds = {}, imgs } = {}) => ({
  id,
  type,
  title,
  imgs,
  feeds,
  widgets: Object.entries(widgets).map(([name, value]) => ({ name, value })),
  inputs: linked.map((name) => ({ name, link: 7 })),
});
const graph = { originOf: (target, name) => target.feeds[name] ?? null };
const resolve = (origin) => core.resolvePreviewSource(node("App", { feeds: { image: origin } }), graph);
const query = (url) => Object.fromEntries(new URL(url, "http://host").searchParams);
const vhs = (widgets = {}, extra = {}) =>
  node("VHS_LoadVideo", { widgets: { video: "clip.mp4", ...widgets }, ...extra });

test("nothing connected gives no source", () => {
  assert.equal(core.resolvePreviewSource(node("App"), graph), null);
});

test("a node showing an image gives that image", () => {
  const url = "/view?filename=a%20b.png&type=output&subfolder=";
  assert.deepEqual(resolve(node("PreviewThing", { imgs: [{ src: url }] })), {
    kind: "image", url, name: "a b.png", origin: { id: 1, title: "PreviewThing" },
  });
});

test("LoadImage gives the input file, split into subfolder and type", () => {
  const got = resolve(node("LoadImage", { widgets: { image: "shots/land.png" } }));
  assert.equal(got.kind, "image");
  assert.deepEqual(query(got.url), { filename: "land.png", type: "input", subfolder: "shots" });
  assert.deepEqual(query(resolve(node("LoadImage", { widgets: { image: "x.png [temp]" } })).url), {
    filename: "x.png", type: "temp", subfolder: "",
  });
  const object = { filename: "y.png", type: "output", subfolder: "s" };
  assert.deepEqual(query(resolve(node("Other", { widgets: { image: object } })).url), object);
});

test("the VHS loaders give the selected file and their settings", () => {
  const got = resolve(vhs({ skip_first_frames: 5, custom_width: 512, custom_height: 0 }, { id: 4 }));
  assert.equal(got.kind, "video");
  assert.equal(got.loader, "VHS Load Video");
  assert.equal(got.asImage, false);
  assert.deepEqual(query(got.url), { filename: "clip.mp4", type: "input", subfolder: "" });
  assert.deepEqual(got.params, { skipFirstFrames: 5, startTime: 0, customWidth: 512, customHeight: 0, linked: [] });

  const ffmpeg = resolve(node("VHS_LoadVideoFFmpeg", { widgets: { video: "clip.webm", start_time: 1.5 } }));
  assert.equal(ffmpeg.params.startTime, 1.5);
  assert.equal(resolve(node("VHS_LoadVideo", { widgets: { video: "loop.GIF" } })).asImage, true);
});

test("core Load Video is followed through Get Video Components", () => {
  const loader = node("LoadVideo", { widgets: { file: "take.mov" } });
  const got = resolve(node("GetVideoComponents", { id: 9, feeds: { video: loader } }));
  assert.equal(got.kind, "video");
  assert.equal(got.name, "take.mov");
  assert.equal(got.loader, "Load Video");
  assert.equal(got.origin.id, 9);
});

test("everything else falls to the server cache", () => {
  const kinds = [
    node("VHS_LoadVideoPath", { widgets: { video: "X:/clip.mp4" } }),
    node("VAEDecode", { id: 31, title: "VAE Decode" }),
    node("GetVideoComponents", { feeds: { video: node("CreateVideo") } }),
    node("GetVideoComponents"),
    vhs({}, { linked: ["video"] }),
    node("GetVideoComponents", { feeds: { video: node("LoadVideo", { widgets: { file: "a.mp4" }, linked: ["file"] }) } }),
  ];
  for (const origin of kinds) assert.equal(resolve(origin).kind, "cache", origin.type);
  assert.deepEqual(resolve(kinds[1]).origin, { id: 31, title: "VAE Decode" });
});

test("a frame is exact unless the loader skips, starts later or changes the aspect", () => {
  const verdict = (widgets, extra, width = 1920, height = 1080) =>
    core.describeVideoFrame(resolve(vhs(widgets, extra)).params, width, height);
  assert.deepEqual(verdict({}), { exact: true, note: "" });
  assert.equal(verdict({ custom_width: 512 }).exact, true);
  assert.equal(verdict({ custom_width: 1280, custom_height: 720 }).exact, true);
  assert.equal(verdict({ custom_width: 512, custom_height: 512 }).note, "loader crops to 512×512");
  assert.equal(verdict({ skip_first_frames: 5 }).note, "loader skips 5 frames");
  assert.equal(verdict({ skip_first_frames: 1 }).note, "loader skips 1 frame");
  assert.equal(verdict({ start_time: 2 }).note, "loader starts at 2 s");
  assert.equal(verdict({}, { linked: ["skip_first_frames"] }).note, "loader skip is set by a link");
  assert.equal(verdict({}, { linked: ["start_time"] }).note, "loader start is set by a link");
  assert.equal(verdict({}, { linked: ["custom_height"] }).note, "loader size is set by a link");
});

// ---------------------------------------------------------------- load order

const frame = { data: "pixels", width: 640, height: 360 };
function loaders({ image = frame, video = frame, cache = frame } = {}) {
  const calls = [];
  const loader = (name, result) => async (...args) => {
    calls.push([name, ...args]);
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, loadImage: loader("image", image), loadVideo: loader("video", video), loadCache: loader("cache", cache) };
}
const failed = (reason) => Object.assign(new Error(reason), { reason });

test("the selected file wins over the cache, exact or approximate", async () => {
  for (const [widgets, row] of [
    [{}, { tone: "exact", label: "First frame · clip.mp4 (VHS Load Video)", badge: "" }],
    [{ skip_first_frames: 5 }, { tone: "approximate", label: "First frame · clip.mp4 · loader skips 5 frames", badge: "Approximate" }],
  ]) {
    const io = loaders();
    assert.deepEqual(await core.loadPreviewFrame(resolve(vhs(widgets)), io), { frame, row });
    assert.deepEqual(io.calls.map((call) => call[0]), ["video"]);
  }
});

test("an image source and a GIF are loaded as images", async () => {
  const io = loaders();
  const image = await core.loadPreviewFrame(resolve(node("LoadImage", { widgets: { image: "a.png" } })), io);
  assert.equal(image.row.label, "Connected image · a.png");
  const gif = await core.loadPreviewFrame(resolve(node("VHS_LoadVideo", { widgets: { video: "a.gif" } })), io);
  assert.equal(gif.row.tone, "exact");
  assert.deepEqual(io.calls.map((call) => call[0]), ["image", "image"]);
});

test("the start time reaches the video loader", async () => {
  const io = loaders();
  await core.loadPreviewFrame(resolve(node("VHS_LoadVideoFFmpeg", { widgets: { video: "c.mp4", start_time: 3 } })), io);
  assert.equal(io.calls[0][2], 3);
});

test("the cache serves when there is no file source", async () => {
  const decoder = resolve(node("VAEDecode", { id: 31, title: "VAE Decode" }));
  assert.deepEqual((await core.loadPreviewFrame(decoder, loaders())).row, {
    tone: "cached", label: "Frame 0 from last run · VAE Decode (#31)", badge: "Cached",
  });
  assert.equal((await core.loadPreviewFrame(null, loaders())).row.label, "Frame 0 from last run");
});

test("a file that fails falls back to the cache and names the reason", async () => {
  for (const [reason, text] of [["codec", "cannot be decoded here (codec)"], ["timeout", "took too long to decode"]]) {
    const got = await core.loadPreviewFrame(resolve(vhs()), loaders({ video: failed(reason) }));
    assert.deepEqual(got, {
      frame, row: { tone: "fallback", label: `clip.mp4 ${text} · frame 0 from last run`, badge: "Fallback" },
    });
  }
  const image = await core.loadPreviewFrame(
    resolve(node("LoadImage", { widgets: { image: "a.png" } })), loaders({ image: new Error("404") }));
  assert.equal(image.row.label, "a.png cannot be loaded here · frame 0 from last run");
});

test("with no cache the row says what to do", async () => {
  const none = () => loaders({ video: failed("codec"), cache: new Error("404") });
  for (const [origin, label] of [
    [null, "No input connected"],
    [resolve(node("VAEDecode")), "Video decoder output · queue the workflow once"],
    [resolve(vhs()), "clip.mp4 cannot be decoded here (codec) · queue the workflow once"],
  ]) {
    assert.deepEqual(await core.loadPreviewFrame(origin, none()), {
      frame: null, row: { tone: "none", label, badge: "No preview" },
    });
  }
});

// ---------------------------------------------------------------- frame extraction

function fakeVideo({ width = 640, height = 360, duration = 4 } = {}) {
  const listeners = {};
  const video = {
    videoWidth: width, videoHeight: height, duration, released: false, seeks: [], timers: [],
    addEventListener: (name, listener) => { listeners[name] = listener; },
    removeEventListener: (name) => { delete listeners[name]; },
    removeAttribute: (name) => { if (name === "src") video.released = true; },
    load: () => {},
    set currentTime(value) { video.seeks.push(value); },
    emit: (name) => listeners[name]?.(),
    listening: () => Object.keys(listeners).length,
  };
  return video;
}

function extract(video, options = {}, capture = () => "captured") {
  let cleared = false;
  const promise = core.extractFirstVideoFrame("/view?filename=a.mp4", capture, {
    document: { createElement: () => video },
    setTimeout: (callback) => { video.timers.push(callback); return 1; },
    clearTimeout: () => { cleared = true; },
    ...options,
  });
  return { promise, cleared: () => cleared };
}

const released = (video, run) => {
  assert.equal(video.released, true);
  assert.equal(video.listening(), 0);
  assert.equal(run.cleared(), true);
};

test("frame 0 is captured at loadeddata without a seek", async () => {
  const video = fakeVideo();
  const run = extract(video);
  assert.equal(video.muted && video.playsInline, true);
  video.emit("loadeddata");
  assert.equal(await run.promise, "captured");
  assert.deepEqual(video.seeks, []);
  released(video, run);
});

test("a start time seeks, inside the duration, and captures at seeked", async () => {
  for (const [startTime, position] of [[2, 2], [99, 3.999]]) {
    const video = fakeVideo();
    const run = extract(video, { startTime });
    video.emit("loadeddata");
    assert.deepEqual(video.seeks, [position]);
    assert.equal(video.released, false);
    video.emit("seeked");
    assert.equal(await run.promise, "captured");
    released(video, run);
  }
});

test("errors, a missing video track and the timeout reject with a reason", async () => {
  for (const [reason, options, trigger] of [
    ["codec", {}, (video) => video.emit("error")],
    ["codec", { width: 0, height: 0 }, (video) => video.emit("loadeddata")],
    ["timeout", {}, (video) => video.timers[0]()],
  ]) {
    const video = fakeVideo(options);
    const run = extract(video);
    trigger(video);
    await assert.rejects(run.promise, { reason });
    released(video, run);
  }
});

test("a failing capture rejects and still releases the element", async () => {
  const video = fakeVideo();
  const run = extract(video, {}, () => { throw new Error("tainted"); });
  video.emit("loadeddata");
  await assert.rejects(run.promise, /tainted/);
  released(video, run);
});
