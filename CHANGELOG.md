# Changelog

## 1.0.0 (2026-12-17)

### Changes that affect saved workflows or presets

- **New identity, version 1.0.0.** Every node has a new ID, a new name and a new category: the nodes are `FilmHouse_Sharpness`, `FilmHouse_Clarity`
  and so on, shown as "FilmHouse · Clarity", in the categories `FilmHouse/Sharpness` and `FilmHouse/Color`
  (Film Grain moved from `filters` to `FilmHouse/Color`). The routes are under `/filmhouse/`, the settings
  key of the Sharpness node is `sharpness`, and its preset folder is `Sharpness_Sharpness`. Saved workflows
  and presets of the earlier names are **not converted**: they open with the "missing nodes" report, and
  [NOTICE.md](NOTICE.md) lists the old and new name of each node and how to copy presets.
- Every node keeps alpha: an RGBA input returns RGBA with the alpha unchanged (before: RGB). One- and
  two-channel inputs are processed as gray; five or more channels are refused.
- With no mask connected, the `mask` output is all white (before: all black). This changes workflows that use
  the `mask` output of a node that has no mask input.
- Film Grain: frames 2 onward of a batch now get their own grain (before: the first frame's grain repeated).
  Single images and first frames are unchanged. `Motion: Static` gives the old result.
- Curves in `Linear` mode follow every control point (before: only the first two).
- CSS Filters, Curves and Film Grain work in float32, without 8-bit rounding: outputs differ slightly, more on
  steep curves. CSS blur and halation blur are true Gaussians; strong blur on small images differs near the
  borders. Film Grain patterns with Poisson grain of size above 1 differ.
- A node whose preset does not exist and that carries no settings is now refused (before: the first preset was
  rendered silently). Wrong link types are refused when you queue.
- A preset file that cannot be read is refused with a message (before: default settings, silently). The bundled
  Curves preset `New Preset` is removed.
- Presets you added or changed in the package folder are copied to the user directory on first use; the
  originals stay. A file that cannot be read as JSON is copied as it is and refused when used; one named like a
  Windows device is copied as `<name> (migrated)`. Saves over 64 KiB, more than 500 presets per node type and
  invalid requests are refused.
- The sharpness nodes now compute on ComfyUI's device (before: on the CPU in a default ComfyUI), so on a GPU
  they share its memory with loaded models.

### New

- All effects are PyTorch and run on ComfyUI's device, a whole batch at a time, in chunks sized from free
  memory. When memory runs out, the chunk is halved; a single frame that does not fit is computed on the CPU.
- Channel Mixer, Color Balance, DCTL Tone Mapper, HSL, Matrix 3x3, Photo Filter and Vibrance give the same
  results as before within 1e-5 for RGB input, far below one 8-bit step.
- Film Grain: `Noise` (`Legacy` or `Fast`), and the grain types `uniform` and `laplacian`. An older version
  renders these two types as `poisson` without a warning.
- A redesigned APP: a sidebar of cards with collapsible sections (a closed section shows how many settings it
  holds and a Changed mark), segmented controls for choices of up to three options, on/off switches, number
  fields with their ranges, a preset card that says whether the preset is bundled or yours, a status bar, and
  Before, After, Split and Side by side views.
- The APP previews the first frame of video inputs before a run.
- The APP shows the server's own render after a run, and a full-resolution view when you zoom in. The full
  view works for sources up to 4096 x 4096 pixels of area. The server keeps at most 384 MiB of these frames in
  memory, never on disk, and a render needs about 128 bytes a pixel while it runs (about 1.1 GB at
  3840 x 2160). After the server has released a node's stored frame, only a run that executes the node stores
  it again; a queue in which nothing changed reuses ComfyUI's cache and does not.
- On a CPU, a batch is processed in chunks of at most about 256 MiB of working data (one frame at 2048 x 2048,
  two at 1024 x 1024), no longer all frames at once. A whole batch is far larger than the processor caches, so
  the work had become memory-bound: a batch of 16 had cost up to 7.7x more per frame than a batch of 1. Film
  Grain with `Legacy` noise keeps 8 frames per chunk, one per noise thread. Rendered output is identical.
- Measured speed-ups over the previous version are in
  [README.md](README.md#devices-and-performance).
- The zoom readout and `100%` count source pixels.
- The APP works when ComfyUI is served under a path prefix, finds the connected image inside a subgraph, and
  marks an edited preset in the Nodes 2.0 frontend too. An input connected from outside a subgraph is named
  as such.
- The preview cache holds 32 runs and 128 MB (before: 8 and 512 MB).
- Your presets are stored in the ComfyUI user directory; the shipped presets are read only.

### Fixed

- The browser preview computes the same math as the render for every effect except Film Grain, uses the same
  mask (before, a mask could be inverted or ignored) and scales pixel settings with the preview size.
- After a run, a node shows only its own workflow's preview, even when another workflow has a node with the
  same id. A node that has not run in its workflow shows no preview frame and says "Waiting for a run", even
  when another workflow has run a node with the same id. After the page is reloaded, a node waits for a run
  again until the workflow is queued once. The older per-node preview addresses are removed: a preview is read
  only with the token of its own run.
- Film Grain with a grain size just above 1 no longer fails for the gaussian, uniform and laplacian types.
- Images smaller than a filter radius no longer raise an error.
- The APP reads and writes settings exactly as the render does. A hand-edited preset or workflow with an unknown
  choice or color now shows the default, a curve stored short of the edges previews as it renders, and the
  workflow holds only the node type's own settings.

### Known limitations

- On a CPU-only machine, a large CSS Filters blur is slower than the 8-bit blur it replaced (2048 x 2048, blur 20:
  0.76 s against 0.22 s). On a GPU the node takes a few hundredths of a second.
- Film Grain with `Legacy` noise and the optics settings on 16 frames of 2048 x 2048 needs about 13 GB on a
  CPU-only machine.

### Removed

- Unused internal helper functions of the color module. No node, input or setting changes.

### Going back to an older version

An older version reads presets from the package folder only. Presets saved since are in the user directory
and have to be copied back by hand. Nothing is deleted either way. A preset file that appears in the package
folder after the first copy is not listed by this version: copy it to the user directory by hand. A shipped
preset file that was edited in place shows its edited values again once your own version of it is deleted.
