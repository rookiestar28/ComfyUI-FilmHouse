# Host E2E SOP

Read `tests/E2E_TESTING_NOTICE.md` first.

## 1. Approved host

Approved host revision: `8211077f111dec73ff98be20e77e88b928072f1b`

The harness reads the line above. Change it only after the maintainer approves a new revision.
Local paths and machine details are not recorded in this file.

## 2. Environment variables

| Name | Meaning |
| --- | --- |
| `COMFYUI_ROOT` | the ComfyUI checkout (read only) |
| `COMFYUI_PYTHON` | the interpreter of the host environment; it runs only the host process |

Run the harness itself with the repository `.venv` (see `tests/TEST_SOP.md`).

### Numba's cache and the checkout's `__pycache__`

Numba writes its compiled-code cache next to the source file, which for the host's own modules is the checkout's
`__pycache__`; `PYTHONDONTWRITEBYTECODE` does not stop that. The harness therefore gives the host process and the video
fixture generator its own `NUMBA_CACHE_DIR`, a `numba-cache` folder inside the run's temporary directory that is deleted
with it. A `NUMBA_CACHE_DIR` the caller already exports is kept as it is, and the report says which one applied
(`numba_cache`: `dir` and `source`, `run` or `caller`).

The harness also records the modification time of every `__pycache__` directory under `COMFYUI_ROOT` before the run
and after it (links and junctions are not entered, `.git` is skipped) and writes the result as `host_pycache` in
`evidence.json`. A directory that was added, removed or touched fails the run (exit 1), unless an earlier failure
already ended it. The report also gives the time of the two walks (`walk_seconds`).

The harness does not check where a caller's `NUMBA_CACHE_DIR` points. Numba writes there in folders of its own, not in
`__pycache__`, so a value inside the checkout is caught only if it lies in a `__pycache__` directory. Do not point it
into the checkout.

## 3. Before a run

1. Book a window with every active project on the machine, and send a START note when it begins.
2. Sample the host: the CPU run is **Medium**, the GPU run is **Strict** (limits in
   `tests/TEST_SOP.md`). A run of `full_gate.ps1 --with-host` is Strict.
3. Record the readings and the `host_guard.py` level and top memory holders.
4. Run under a memory and time cap: `guarded_run.py --max-gb 16 --timeout-sec 600 -- <command>`.
5. After the run, record the end readings and send an END note.

## 4. Commands

| Purpose | Command |
| --- | --- |
| Host checks H0 to H8 | `.venv\Scripts\python.exe -B scripts/run_comfyui_e2e.py` |
| Negative control (must fail H0, exit code 1) | the same with `--negative-control` |
| GPU run (H0, H1 and H3) | the same with `--gpu-lane` |
| Full Gate with host | `powershell -File scripts\full_gate.ps1 --with-host` |
| Host kept up for the browser checklist | `... scripts/run_comfyui_e2e.py --serve --evidence-dir <dir>` (below) |

Exit codes: 0 pass, 1 check failure, 2 environment or approval failure.

The package under test is a copy of the working tree's package files. Each run records their SHA-256;
`--expect-commit <hash>` also fails the run (exit 2) unless they are the files of that commit.

## Runtime deployment

`scripts/deploy_runtime.py` writes the runtime files of an accepted commit (one on `dev/filmhouse`)
into a folder directly inside `<COMFYUI_ROOT>\custom_nodes`. It is light work, but writing into an
installation is done only by whoever the maintainer named for it.

| Purpose | Command |
| --- | --- |
| Preview | `.venv\Scripts\python.exe -B scripts/deploy_runtime.py --commit <hash> --target <dir> --dry-run` |
| First deployment, copying your own presets from an old install | add `--migrate-from <old install>`, drop `--dry-run` |
| Later commits | the same command without `--migrate-from` |
| H2b: deployed files equal the deployed commit (read-only) | `... scripts/deploy_runtime.py --verify --target <dir>` |

A redeployment replaces or removes only files that are unchanged since the script wrote them, and
lists the rest.

### `--serve`

Starts the same isolated CPU host, runs no check, prints `SERVING <url>` and puts `filmhouse_rgb_basic.png`
into its input folder. It stops when the file `<evidence dir>/stop` appears, or after `--serve-cap`
seconds (default and maximum 1800), then checks for leftover processes. Use a new evidence directory:
an old `stop` file stops the host at once. Run it under
`guarded_run.py --max-gb 16 --timeout-sec 2100`, and state that cap in the start record.

`--video-fixtures` (with `--serve`) writes test videos into the input folder with the host
interpreter's PyAV before the host starts: `filmhouse_h264.mp4`, `filmhouse_vp9.webm` and one that a browser
cannot decode (ProRes `filmhouse_undecodable.mov`, or `filmhouse_truncated.mp4` when the build has no ProRes
encoder). Each has 24 frames of its own color with the frame number; frame 0 is red.

`--vhs-dir <checkout> --vhs-revision <commit>` (with `--serve`) also writes a VideoHelperSuite
checkout's files into the temporary `custom_nodes`, so that host loads it. The checkout is only read
and must have that commit as HEAD; the files come from the commit, so local edits and untracked files
are left out (the evidence lists the local edits). It loads code from outside this repository, so use
it only when the maintainer has allowed it for the run.

## 5. Host checks

| Check | What it verifies |
| --- | --- |
| H0 | no import error; the log does not name the checkout's `custom_nodes`; `/object_info` lists all 16 nodes with the input names, order, types, combo choices and outputs of this source tree; every script of `web/` is served |
| H1 | per node type, `LoadImage -> node -> SaveImage` with `neutral` and one bundled preset; the saved PNG is within 1/255 of `floor(255 * golden)` (`SaveImage` truncates). `neutral` has no settings, so it renders the type's first default preset |
| H2 | the schema route sends the package's schema; preset list, save, get and delete for every node type, in the isolated user directory; preview status and images, by each run's token, of the last 8 nodes H1 ran |
| H2b | not part of the harness: `deploy_runtime.py --verify` on a deployed folder (below) |
| H3 | a node whose `mask` input is the MASK output of an unmasked node still shows its full effect (one chain per engine) |
| H4 | `/prompt` refuses a LATENT linked into `image` with `return_type_mismatch`, and a missing preset without embedded settings with the message that names it; the same preset with embedded settings renders its reference output. Not part of the GPU run |
| H5 | two prompts with node id 5 and different inputs: each run's token reads its own preview, a cached run reports the same token, an unknown token is 404, the two removed per-node addresses (`/image/{node_id}`, `/status/{node_id}`) answer 404, and a third run with the first input again reports a token that reads the first input, never the second's. Not part of the GPU run |
| H6 | behind a reverse proxy that serves the host only under `/comfy/`: the APP of the package, run by `tests/js/app_prefix.mjs` with Node, takes the settings schema, shows a run's preview and a connected input image and does New, Save and Delete, with every URL under the prefix and answered; `/comfy/scripts/api.js` and the extension's scripts are served. The APP runs against a stand-in DOM, and the prefix is given to its API client, not derived by the frontend. Not part of the GPU run |
| H7 | a preset planted in the package before the host starts is copied to the isolated user directory, byte for byte, and stays where it was; a user override of a built-in preset changes the render of an unchanged prompt and deleting it restores it; a built-in preset cannot be deleted (409), and a bad body (400), a large one (413) and a save to an unknown node type (404) are refused. Not part of the GPU run |
| H8 | per node type, `LoadImage -> node -> SaveImage` with the default preset, then `POST /render/{token}` with the same settings: the PNG is within 1/255 of the saved image (`SaveImage` truncates, the preview rounds); an unknown token answers 404 and another node type 409. One run on a 1248-wide picture then asks for a region of the render (within 1/255 of the saved image) and of the original (the input's bytes), and an out-of-frame region answers 400 on both routes. Not part of the GPU run |

The GPU run starts the host without `--cpu` and runs H0, H1 and H3. Without CUDA in the host
environment it is reported as unavailable, not failed. It records the GPU model and driver.

## 6. Evidence

Each run writes `evidence.json` (revision, library versions, command, port, check results, durations,
leftover processes) and `host.log` to `.planning/evidence/<date>-M0-02/<time>/`, which Git ignores.
`--evidence-dir` changes the place.

A run is not evidence unless `leftover_processes` is empty.

## 7. Timeouts

A timeout counts as a product failure only after the host-load rule: keep the log, take a sample
that passes the Strict limits, and rerun once.

## 8. Browser APP: manual checklist

The harness does not drive a browser. When a change touches the web extension, check by hand in a
running ComfyUI and record the result, the frontend version and the renderer (canvas or Nodes 2.0):

1. **Open APP** opens from each affected node, and closes with the close button.
2. The preview shows the connected input; after queueing once it also works behind other nodes.
3. Each control changes the preview; zoom (wheel, zoom tool), pan and the split divider work. Numeric
   fields: Enter and leaving the field apply; an out-of-range value is clamped and a note under the
   field's section says so (the status bar does not repeat it); invalid text shows the error state
   and a red note there, and the old value returns; Escape restores; arrows step, Shift by ten; the
   wheel over the sidebar changes no value.
4. **New**, **Save**, **Delete** and **Save & close** change the preset list and the node's
   `preset` value as named.
5. Save the workflow, reload the page, open it again: the settings are still there.
6. The hidden `raw_settings` widget does not appear. After a control changes, the node's preset widget
   reads `preset • modified`; Save, or choosing a preset on the node, removes the mark. Check once with
   the canvas renderer and once with Nodes 2.0 (setting `Comfy.VueNodes.Enabled`), with a screenshot
   of each.
7. The browser console at APP open shows no error from a file of this package.
8. The preview source row of the status bar, with `--video-fixtures`: a `LoadImage` input shows
   "Connected image"; core `Load Video` -> `Get Video Components` shows the red frame 0 as "First
   frame"; with VideoHelperSuite, `VHS_LoadVideo` shows frame 0 before any run and is labelled
   "Approximate" when `skip_first_frames` is 5; a node behind `RepeatImageBatch` asks for one run and
   then shows "Frame 0 from last run"; the undecodable video falls back and names the reason.
9. Layout: sections open and close and stay as left while the APP is open (all start open except
   Mask); on/off settings are two-option switches; a badge (`Fast`, `Exact 1:n` or `Approximate`) sits at the
   right of the status bar while a preview is shown; no upstream name appears anywhere in the APP.
10. Subgraph: convert a `LoadImage` and an affected node into a subgraph, open the subgraph and open
    the APP: the preview shows that image; before its first run a node inside a subgraph never shows a
    stored preview; after queueing once, the node's own run preview loads
    (for example with the image input removed from `LoadImage` and fed by `RepeatImageBatch`). Known
    limit: a source outside the subgraph is not followed, so before a run the APP shows no input.
11. Presets: a saved preset is listed as "(user)", one saved under a built-in name as "(user
    override)"; **Delete** is off for a built-in preset; deleting an override shows the built-in preset
    of that name again. The files appear under `<user directory>/default/filmhouse/presets`, and none
    in the package folder.

12. Preview math (every node type): the AFTER side reacts to each control and, after queueing, looks
    like the node's output. Dragging a curve point or the color picker keeps the APP responsive and
    the picture sharpens when the control is let go. With a mask from a node the APP cannot read (for
    example through `InvertMask`), `invert_mask` and `mask_blur` act as in the output. With an input
    over 1024 px, a large radius covers the same share of the picture as in the output.
13. Exact preview: after queueing, the badge at the right of the status bar turns from `Fast` to
    `Exact 1:n` shortly after a change (Film Grain: from `Approximate`), with `1:n` the reduction of a
    source larger than 1024 px. Holding an arrow key or dragging sends nothing until release. Without a
    run it says "Run once for exact preview"; after choosing another file in `LoadImage` (or in the mask
    loader) without queueing it says "Run again for exact preview" and the picture stays the new file.
    Changing controls quickly never shows an older setting's picture afterwards. On a source over 1024 px,
    after the server has released the node's frame (for example once 9 other nodes of this suite have run),
    "100%" shows "Full resolution no longer stored" (never "Run again"), and the status line says that a queue
    that changes nothing does not execute the node.

The frontend these rules were read from and the checklist is run with: `comfyui-frontend-package`
1.60.3, which the approved host pins in `requirements.txt`. Record the version the browser reports.
