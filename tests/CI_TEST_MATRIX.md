# CI and test matrix

## Environments

| Environment | Role | State |
| --- | --- | --- |
| Windows, local `.venv`, CPU | acceptance (Full Gate) | active |
| Linux or WSL, `.venv-wsl` | supplemental diagnostics | not run; the pins and reference outputs are not yet verified there |
| Hosted CI | supplemental diagnostics | `.github/workflows/ci.yml` runs the Full Gate without the host stage on `windows-latest` for every push and pull request to `main`; the stage `names` reports SKIPPED there because its pattern file is local |

## Coverage

| Area | Where | State |
| --- | --- | --- |
| Effect invariants: shape, range, identity, mask, batch, determinism | `test_effects_sharpness.py`, `test_effects_color.py` | covered |
| Characterization reference outputs, all 16 node types | `test_goldens.py`, gate stage `goldens` | covered |
| Settings, `raw_settings`, fingerprints, `IS_CHANGED`, preset names | `test_settings.py` | covered |
| HTTP routes and preview cache | `test_routes.py` | covered with a fake `server` module |
| Settings schema: normalized output unchanged (digests over 20,000 seeded payloads); Python and APP normalization alike on those and on every BMP code point's edge forms listed; snapshot, hash, layouts, pixel flags; the APP without a schema | `test_settings_schema.py`, `schema_snapshot.json`, `js/schema_app.test.mjs`; checks H2 and H6 | covered; the checks need a window |
| Preview per execution: `ui` token, token routes, trimming with the node index, 8-bit entries, the limits; the APP's token, eviction and no-token fallbacks | `test_node_preview.py`, `test_routes.py`, `js/preview_token.test.mjs`, `js/app_open.test.mjs` | covered |
| Path prefix: the APP's request and image URLs; no root-absolute request in `web/` | `js/host_compat.test.mjs`, check H6 (`scripts/run_comfyui_e2e.py`) | covered against the fake host; the real host needs a window |
| Preview core: the two modules import without ComfyUI or a DOM; pure preview functions | `js/preview_core.test.mjs` | covered |
| Preview parity: max and mean error per node type and case against the Python render; Film Grain statistics | `scripts/export_parity_fixtures.py`, `js/preview_parity.test.mjs` (gate stage `js`) | enforced for 15 types: max 2/255, mean 0.25/255; Film Grain statistics only: its exact preview is the server's (next rows) |
| Preview scale of pixel-unit settings; half size while a control is dragged; the cached frame's source size; the cached input mask | `js/preview_scale.test.mjs`, `test_node_preview.py` | covered with a stand-in DOM; the scale-equivalence figures are a report (`scripts/report_preview_scale.py`) |
| Exact preview route: the node's render for every type, scaled pixel settings on a downscaled frame, status codes, two renders at most, off the event loop | `test_render_route.py`; check H8 | covered; H8 runs with the host checks |
| Full-resolution view: region byte identity for every type, region validation, store caps and eviction, one full render at a time; the APP's region, tiles and refusals | `test_full_preview.py`, `js/detail_view.test.mjs`; check H8 | covered with a stand-in DOM; the drawn picture and memory use need a window |
| Zoom readout and "100%" in render pixels, the zoom limits, tiles on whole pixels at 100% | `js/zoom.test.mjs` | covered with a stand-in DOM; the 1:1 comparison needs a window |
| APP exact preview: only for the frame on screen, one request in flight, stale answers dropped, badge and reasons | `js/exact_preview.test.mjs` | covered with a stand-in DOM; browser checklist E2E SOP 8 item 13 |
| Preview mask of LoadImage, LoadImageOutput and LoadImageMask; input from outside a subgraph | `js/mask_source.test.mjs` | covered with a stand-in DOM |
| Subgraph source lookup; modified mark on the preset widget | `js/host_compat.test.mjs`; `tests/E2E_TESTING_SOP.md` section 8, items 6 and 10 | covered with a stand-in DOM; the renderers are manual |
| Preset layers, precedence, delete rule, copy-only migration (matrix, interruption, concurrency), name and path refusals, caps, unreadable presets, manifest equality | `test_node_presets.py`, `test_routes.py`, `test_deploy_runtime.py`, `js/preset_sources.test.mjs` | covered |
| Presets in an isolated `--user-directory` on a real host | check H7 (`scripts/run_comfyui_e2e.py`) | needs a host window; the check itself is tested against the fake host |
| Two clients with one node id on a real host | check H5 (`scripts/run_comfyui_e2e.py`) | needs a host window; the check itself is tested against the fake host |
| Import without ComfyUI, public node contract | `test_import.py`, gate stage `import` | covered |
| Former known defects (no open pin) | `test_known_defects.py` | covered |
| Web script syntax | gate stage `web` | syntax only |
| APP numeric fields: parsing, clamping, arrow steps, labels | gate stage `js` (`tests/js/`) | covered; needs Node.js |
| JS settings normalization against Python (ranges, fallbacks, integer keys), no slider left | `test_ui_core.py` | covered; needs Node.js |
| APP preview source: resolution, exact/approximate verdict, frame extraction, file-before-cache order | gate stage `js` (`preview_source.test.mjs`) | covered with stand-in nodes and video element |
| Video fixtures and the VideoHelperSuite copy of `--serve` | `test_video_fixtures.py` | covered with a stand-in encoder and host; real encoding only in a heavy run |
| APP layout: controls, names and order as built from sliders, accessible names, notices, token contrast, scoped styles, no upstream name or external URL | gate stage `js` (`app_layout.test.mjs`) | covered; needs Node.js |
| APP opens for all 16 node types and its controls, presets and close run | gate stage `js` (`app_open.test.mjs`) | covered with a stand-in DOM; not a browser |
| Benchmark script: case matrix, worker protocol, time cap, budget, estimate, two-run comparison | `test_benchmark.py`; gate stage `bench` (smoke mode) | covered; no timing is asserted |
| Sharpness engine devices: reflect padding, separable filters, chunking, out-of-memory fallback, batch and mask frames | `test_node_device.py` | covered on the CPU with a stand-in host |
| Performance baseline figures | `scripts/benchmark.py` in a booked Strict window | manual; not part of any gate |
| Alpha and channel counts: 1, 2, 3 and 4 channels through every node type, preview cache | `test_node_channels.py` | covered |
| Per-frame film grain: repeatable, frame 0 and `Static` as before, same distribution | `test_node_grain.py` | covered |
| Grain types: statistics of the uniform and Laplacian maps, one choice list in Python and JS, preview noise of the new types | `test_node_grain.py`, `test_ui_core.py`, `js/ui_core.test.mjs` | covered |
| Float precision of CSS Filters, Curves, grain noise maps and halation: float64 reference, legacy equivalence with the reference outputs of the first PyTorch version (needs that commit in the clone), grain statistics | `test_node_color_precision.py`, `color_reference.py`, `legacy_film_grain.py` | covered |
| The PyTorch Color FX against the NumPy implementation they replaced (every reference output case, large batches), within 1e-5; Film Grain's frame index across chunks | `test_node_color_parity.py`, `color_fx_numpy.py` | covered |
| Film Grain noise: `Legacy` maps equal to the NumPy generators, from worker threads too, and their errors; `Fast` seeds, frames, chunks, thread count, per-type statistics, Poisson table; grain sizes just above 1 | `test_node_grain.py` | covered |
| `Fast` grain on a GPU equal to the CPU bit for bit | `scripts/check_gpu_goldens.py` in a booked window | manual |
| Every reference output on a GPU, within 1e-4 | `scripts/check_gpu_goldens.py` in a booked window | manual; its CPU self-check is in `test_node_device.py` |
| APP behavior in a browser | `tests/E2E_TESTING_SOP.md` section 8, on a `--serve` host | manual |
| Input validation: signature, the three preset outcomes, the message and its titles, `apply`, `IS_CHANGED`, the routes' `fallback` flag, the APP notice | `test_node_validation.py`, `js/preset_fallback.test.mjs` | covered |
| The host refuses a wrong link type and a missing preset at queue time | check H4 (`scripts/run_comfyui_e2e.py`) | needs a host window; the check itself is tested against the fake host |
| Registry publish guard: the registry decides, a first publication only for an unknown node, every anomaly fails closed, outputs cannot be injected | `test_registry_guard.py` (no network: a stand-in opener) | covered; the real registry is read only by the workflow |
| The hosted CI workflow: triggers, read-only permissions, pinned actions, no secrets, the pinned environment, no host stage, the environment kept out of the secret scan | `test_ci_workflow.py` (a mutated copy breaks each rule) | covered; the real run is the first hosted run |
| Registry metadata and the publish workflow: identity, license form, pinned actions, permissions, step order | `test_registry_metadata.py`, `scripts/validate_registry_metadata.py` | covered |
| No name of the original project outside `LICENSE` and `NOTICE.md`; public documents free of internal terms; README structure and images | gate stages `names` and `docs`; `test_full_gate_names.py`, `test_full_gate_docs.py` | covered; `names` needs the git-ignored local pattern file |
| Browser preview against the Python render | none | not covered |
| Real ComfyUI host: registration, one workflow per node type, preset and preview routes | `scripts/run_comfyui_e2e.py`, gate option `--with-host` | covered on CPU, one approved host revision; not part of the default gate |
| Harness logic without a host | `test_e2e_harness.py` | covered against a stand-in host |
| GPU execution | `run_comfyui_e2e.py --gpu-lane` | check implemented, not yet run |
