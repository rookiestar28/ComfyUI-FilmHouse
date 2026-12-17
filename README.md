# ComfyUI-FilmHouse

Pro-grade cinematic finishing for ComfyUI. 16 GPU-accelerated nodes for sharpening, color grading, tone mapping and film grain, each with a built-in live-preview editor and presets.
Every node saves its settings inside the workflow, so a saved workflow keeps its settings, even on a machine without your preset files.

![The APP of the Sharpness node in Split view: the original on the left, the sharpened picture on the right](docs/images/app-sharpness-split.png)

## Contents

- [Installation](#installation)
- [Nodes](#nodes)
  - [Sharpness nodes](#sharpness-nodes)
  - [Color and film nodes](#color-and-film-nodes)
- [Nodes 2.0](#nodes-20)
- [The APP](#the-app)
  - [What the preview shows](#what-the-preview-shows)
- [Presets](#presets)
- [Sharpness](#sharpness)
- [Color and film](#color-and-film)
- [Film Grain](#film-grain)
- [Inputs and outputs](#inputs-and-outputs)
- [Devices and performance](#devices-and-performance)
  - [Measured speed-ups](#measured-speed-ups)
- [Known limitations](#known-limitations)
- [Credits and license](#credits-and-license)

## Installation

1. Clone this repository into `ComfyUI/custom_nodes/`:
   `git clone https://github.com/rookiestar28/ComfyUI-FilmHouse`
2. Restart ComfyUI.

The only listed dependency is Pillow. PyTorch, NumPy and aiohttp come with ComfyUI.

The nodes appear in the **Add Node** menu under **FilmHouse**, in the groups **Sharpness** and **Color**.

**Upgrading from the upstream package.** Node names, routes and preset folders differ, and
saved workflows are not converted: they open with ComfyUI's "missing nodes" report, and you replace each node by
hand. [NOTICE.md](NOTICE.md) lists the old and the new name of every node, and how to copy your presets.

## Nodes

![A Load Image node, a FilmHouse node and a Save Image node on ComfyUI's canvas](docs/images/nodes-classic.png)

Connect **Load Image**, a FilmHouse node and **Save Image**. Each FilmHouse node has an **Open APP** button on its body that opens its editor.
The 16 nodes are in two groups. Sharpness holds six nodes and Color holds ten, Film Grain among them.

### Sharpness nodes

| Node | ID | What it does |
| --- | --- | --- |
| Sharpness | `FilmHouse_Sharpness` | The five effects below in one node, with a choice of pipeline |
| Clarity | `FilmHouse_Clarity` | Local contrast in the midtones |
| Texture | `FilmHouse_Texture` | Fine detail, up or down |
| Smart Sharpen | `FilmHouse_SmartSharpen` | Edge-aware sharpening with noise reduction and shadow and highlight fade |
| Unsharp Mask | `FilmHouse_UnsharpMask` | Amount, radius and threshold |
| High Pass | `FilmHouse_HighPass` | High pass sharpening with an Overlay or Soft Light blend |

The sharpness nodes work on luminance or on RGB.

### Color and film nodes

| Node | ID | What it does |
| --- | --- | --- |
| Channel Mixer | `FilmHouse_ChannelMixer` | Each output channel from the three source channels, or monochrome |
| Color Balance | `FilmHouse_ColorBalance` | Cyan/Red, Magenta/Green and Yellow/Blue for shadows, midtones or highlights |
| CSS Filters | `FilmHouse_CSSFilters` | Blur, brightness, contrast, saturate, grayscale, sepia, hue rotate and invert |
| DCTL Tone Mapper | `FilmHouse_DCTLToneMapper` | Filmic Soft, Filmic Strong, ACES Approx, Reinhard or Cineon-ish, with exposure, contrast and roll-off |
| HSL | `FilmHouse_HSL` | Hue, saturation and lightness for the whole image or one color range; colorize |
| Matrix 3x3 | `FilmHouse_Matrix3x3` | A color matrix with offsets |
| Photo Filter | `FilmHouse_PhotoFilter` | A color filter with a density |
| Vibrance | `FilmHouse_Vibrance` | Vibrance and saturation, with skin tone protection |
| Curves | `FilmHouse_Curves` | RGB and per-channel curves, smooth or linear |
| Film Grain | `FilmHouse_FilmGrain` | Grain, halation, vignette, chromatic aberration and lens distortion |

## Nodes 2.0

![The same graph in the Nodes 2.0 frontend, with the Open APP button on the FilmHouse node](docs/images/nodes-v2.png)

The nodes work the same in ComfyUI's Nodes 2.0 frontend. The **Open APP** button sits on the node body in
both frontends, and the editor, the presets and the preview behave the same. The preset widget marks edited
settings in both.

## The APP

![The APP of the Sharpness node in Split view: the original on the left, the sharpened picture on the right](docs/images/app-sharpness-split.png)

Click **Open APP** on a node.

- **Settings** are grouped in sections in a sidebar. A section can be opened or closed; a closed section lists
  its number of settings and shows a **Changed** mark when one of them differs from the selected preset.
  A choice of up to three options is a segmented control, a longer choice is a list, and an on/off setting is
  a switch.
- **Number fields** show the accepted range. Enter, or leaving the field, applies. Escape restores. The arrow
  keys step, ten steps with Shift. A value outside the range is set to the nearest limit, with a note.
- **Views:** Before, After, Split and Side by side. Pan, the zoom tool or the mouse wheel, `Fit` and `100%`.
- **Zoom** is counted in source pixels: `100%` shows one source pixel per screen pixel.
- **Presets:** New, Save and Delete. The preset card says whether the preset is bundled or yours and shows
  **Modified** when the settings differ from it. **Save & close** saves the preset and updates the node.

### What the preview shows

The status bar names the source of the picture:

- the connected image;
- the first frame of a video, before any run, for the VideoHelperSuite load nodes and the core Load Video node.
  It is labeled **Approximate** when the loader's settings (skipped frames, start time, custom size) can make the
  run's first frame differ;
- the first frame of the last run, for other batch sources and for video the browser cannot decode.

The badge says how the picture was made:

| Badge | Meaning |
| --- | --- |
| Fast | Computed in the browser, at preview size (long edge at most 1024 px) |
| Approximate | The browser preview of Film Grain |
| Exact 1:n | Rendered by the server at preview size, shortly after a change, once the node has run |
| Exact · full resolution | The visible part of the first frame, rendered at source size, when you zoom in past fit on a source larger than 1024 px |

- The browser preview follows the same math as the render and is tested to within 2/255 per pixel at preview
  size, for every effect except Film Grain.
- A source larger than 1024 px is shown downscaled, so sharpening looks different at full size. Zoom in to see
  the full-resolution view. It works for sources up to 4096 x 4096 pixels of area. It is kept in memory only
  (at most 384 MiB), one full-resolution render runs at a time, and a render needs extra memory while it runs
  (see [Devices and performance](#devices-and-performance)).
- The exact views need a run. If you choose another input file without queueing, they are off until you queue.
  A file overwritten under the same name is not noticed. After the server has released a node's stored frame,
  only a run that executes the node stores it again: a queue in which nothing changed reuses ComfyUI's cache
  and does not.
- While you drag a curve point or the color picker, or hold an arrow key, the preview is computed at half size,
  and in full when you let go. In a timing of the preview code (see below), the half-size computation took at most
  0.87 of the time that the previous version needed for the preview at full size, for every one of the 16 nodes.

## Presets

![The preset list of the Sharpness node, opened on ComfyUI's canvas](docs/images/presets.png)

- Your presets are stored in `<ComfyUI user directory>/default/filmhouse/presets/`, one folder per node type.
- The presets that ship with the package are read only. Saving under one of their names makes your own version;
  deleting it brings the shipped one back.
- On first use, presets you had added or changed in the package folder are copied to the user directory. The
  originals stay.
- A workflow carries its settings, so it renders the same on a machine without your preset files. A node whose
  preset is missing and that carries no settings is refused with a message.
- Limits: 500 presets per node type, 64 KiB per save. Names that Windows reserves for devices are refused.

## Sharpness

The six sharpness nodes share the mask controls and the APP, and work on luminance or on RGB. They differ in what they do:

- **Sharpness** is the all-in-one node. It chains the five effects below and lets you choose the pipeline, so one node can replace a small stack.
- **Clarity** changes local contrast in the midtones.
- **Texture** works on fine detail, up or down.
- **Smart Sharpen** is edge-aware. It adds noise reduction and a fade in shadows and highlights.
- **Unsharp Mask** is the classic control set: amount, radius and threshold.
- **High Pass** sharpens with a high pass layer blended by Overlay or Soft Light.

## Color and film

The ten color nodes cover the usual grading tasks. Pick by the kind of change:

- **Primary balance:** Color Balance moves cyan/red, magenta/green and yellow/blue in shadows, midtones or highlights. Photo Filter adds a color filter with a density. Channel Mixer rebuilds each output channel from the three source channels, or makes a monochrome picture.
- **Saturation and hue:** Vibrance changes vibrance and saturation, with skin tone protection. HSL changes hue, saturation and lightness for the whole image or one color range, and can colorize.
- **Tone:** Curves draws RGB and per-channel curves, smooth or linear. DCTL Tone Mapper offers Filmic Soft, Filmic Strong, ACES Approx, Reinhard and Cineon-ish tone mapping, with exposure, contrast and roll-off.
- **Math and utility:** Matrix 3x3 applies a color matrix with offsets. CSS Filters offers the familiar web filters: blur, brightness, contrast, saturate, grayscale, sepia, hue rotate and invert.
- **Finish:** Film Grain adds grain, halation, vignette, chromatic aberration and lens distortion (next chapter).

## Film Grain

- **Grain types:** gaussian, poisson (default), perlin, uniform and laplacian.
- **Motion:** `Per frame` (default) gives every frame of a batch its own grain. `Static` repeats the first
  frame's grain. The frame number is the position in the batch of one node call, so a video processed in chunks
  restarts the sequence at each chunk.
- **Noise:** `Legacy` (default) makes the noise on the CPU. `Fast` computes it on the device: a different grain
  pattern, the same on CPU and GPU. The browser preview does not imitate it; the exact preview is rendered with it.
  With `Fast`, Poisson grain takes each cell's brightness from its center pixel.
- The same settings, seed and input give the same grain. Grain finer than one preview pixel is drawn at one
  pixel in the preview.

## Inputs and outputs

| Name | Meaning |
| --- | --- |
| `image` | The image or batch to process |
| `preset` | The preset to use |
| `mask` (optional) | White: the effect applies. Black: the original stays |
| `image` output | The result, at the input's size |
| `mask` output | The mask as applied, after invert and blur. All white when no mask is connected |

**Channels.** RGB in, RGB out. With RGBA, the alpha passes through unchanged. A one- or two-channel input is
processed as gray and returns RGB, or RGB plus alpha. Five or more channels are refused.

**Masks.** A mask of another size is resized to the image. One mask frame applies to every frame of a batch;
otherwise the mask needs as many frames as the image. Invert, blur and opacity are in the APP's Mask section.

## Devices and performance

- Both engines are PyTorch and run on the ComfyUI device: the GPU when there is one, otherwise the CPU. Results
  return on ComfyUI's intermediate device, which is normally system memory. Loaded models are not unloaded, so
  on a GPU these nodes share its memory with them.
- A batch is processed in chunks. On the GPU a chunk is sized from the free device memory (at most 80 % of it)
  and halved when memory runs out; a single frame that still does not fit is computed on the CPU.
- On the CPU a chunk holds at most about 256 MiB of working data: one frame at 2048 x 2048, two at 1024 x 1024.
  A smaller frame still batches. Free memory bounds a chunk too.
- Film Grain's `Legacy` noise is made on CPU worker threads, one frame per thread, so with `Legacy` and a grain
  amount above 0 a CPU chunk keeps 8 frames. `Fast` noise, and every other node, use the 256 MiB bound.
- **Memory.** On a CPU-only machine, Film Grain `Legacy` with the optics settings on 16 frames of 2048 x 2048
  peaked at about 13 GB in the benchmark (12.88 GB for that case; the next highest case, Film Grain with
  default settings on the same frames, 8.23 GB). Plan for it on a machine with little memory; a batch of fewer
  than 8 frames holds fewer frames per chunk.
- **Full resolution view.** At 3840 x 2160, on the CPU, one full-resolution render of the first frame took 2.01 s
  for Sharpness, 0.17 s for Curves and 1.64 s for Film Grain. The process's working set rose from about 339 MB
  to a peak of 1439 MB, 846 MB and 1199 MB.
- **CSS Filters blur** is a true Gaussian. On a CPU-only machine a large blur is slower than the 8-bit blur it
  replaced: on a 2048 x 2048 frame, blur 10 took 0.41 s (0.23 s before) and blur 20 took 0.76 s (0.22 s before).
  On the GPU, the node with all filters on took 0.049 s for one frame of 2048 x 2048.

### Measured speed-ups

Every figure is the speed-up over the previous version of these nodes, which computed on the CPU in ComfyUI
(a node worked on the device its input arrived on, and ComfyUI hands nodes CPU images). Each is the median of
7 runs after 2 warm-ups. They are not speed-ups over an earlier GPU version, and they are measured on one machine
(below); another machine gives other figures. Some CPU cells ran while another process made a light load, so
their speed-ups are lower bounds.

On the CPU, the best and worst case of each group, default settings and a few heavier ones (Smart Sharpen
radius 50, Clarity radius 36, the Sharpness node's maximum stack, CSS Filters with all filters, Film Grain with
the optics settings):

| Group | 1024 x 1024, 1 frame | 1024 x 1024, 16 frames | 2048 x 2048, 1 frame | 2048 x 2048, 16 frames |
| --- | --- | --- | --- | --- |
| Sharpness nodes | 1.41x to 15.87x | 2.05x to 21.46x | 1.21x to 15.29x | 1.43x to 19.45x |
| Color effects other than Film Grain | 2.30x to 5.29x | 2.51x to 5.46x | 1.13x to 3.66x | 1.94x to 4.26x |
| Film Grain | 1.33x to 1.41x | 1.92x to 3.16x | 1.33x to 1.37x | 2.94x with default settings |

The largest figures, 15x to 21x, are Smart Sharpen with radius 50. Two cases are not quoted as a speed-up
because they show no slowdown only: CSS Filters with all filters, and Film Grain with the optics settings, both on
16 frames of 2048 x 2048. The baseline of each case is the faster of two runs of the previous version.

On the GPU, 2048 x 2048 pixels, 16 frames, default settings:

| Sharpness node | Speed-up |
| --- | --- |
| Sharpness | 33.24x |
| Clarity | 18.75x |
| Texture | 15.86x |
| Smart Sharpen | 17.19x |
| Unsharp Mask | 17.15x |
| High Pass | 17.35x |

On the GPU, 1024 x 1024 pixels, 16 frames, default settings:

| Color node | Speed-up |
| --- | --- |
| Channel Mixer | 9.64x |
| Color Balance | 16.64x |
| CSS Filters | 9.04x (17.23x with all filters) |
| DCTL Tone Mapper | 15.93x |
| HSL | 36.10x |
| Matrix 3x3 | 12.30x |
| Photo Filter | 16.30x |
| Vibrance | 34.80x |
| Curves | 13.36x |
| Film Grain | 4.79x (4.89x with the optics settings) |

Film Grain gains least; its `Legacy` noise is still made on the CPU.

**Preview speed.** The browser preview code was timed in Node at 1024 x 1024 (median of 20 runs). While you drag,
the half-size computation of each of the 16 nodes took 9.3 ms to 106.4 ms. The full-size computation when you
let go took 35.7 ms (Channel Mixer) to 424.2 ms (Sharpness); Clarity took 141.4 ms. That is up to 3.0x the
previous version's time for the sharpness nodes, which the preview now computes with the render's own math.

**Host of the measurements.** A 16-core desktop CPU (32 logical cores, 16 torch threads), Windows 11. CPU figures:
Python 3.13.9, PyTorch 2.10.0+cpu. GPU figures: an NVIDIA Blackwell workstation GPU, Python 3.12.12,
PyTorch 2.10.0+cu130, ComfyUI revision 8211077f.

## Known limitations

- The exact preview needs a run (see [What the preview shows](#what-the-preview-shows)).

## Credits and license

Derived from an MIT-licensed project by Philippe Joye. See [NOTICE.md](NOTICE.md) and [LICENSE](LICENSE).
