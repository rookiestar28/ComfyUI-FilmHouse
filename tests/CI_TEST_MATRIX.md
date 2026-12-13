# CI and test matrix

## Environments

| Environment | Role | State |
| --- | --- | --- |
| Windows, local `.venv`, CPU | acceptance (Full Gate) | active |
| Linux or WSL, `.venv-wsl` | supplemental diagnostics | not run; the pins and goldens are not yet verified there |
| Hosted CI | supplemental diagnostics | none; the only workflow publishes to the Comfy Registry |

## Coverage

| Area | Where | State |
| --- | --- | --- |
| Effect invariants: shape, range, identity, mask, batch, determinism | `test_effects_sharpness.py`, `test_effects_color.py` | covered |
| Characterization goldens, all 16 node types | `test_goldens.py`, gate stage `goldens` | covered |
| Settings, `raw_settings`, fingerprints, `IS_CHANGED`, preset names | `test_settings.py` | covered |
| HTTP routes and preview cache | `test_routes.py` | covered with a fake `server` module |
| Import without ComfyUI, public node contract | `test_import.py`, gate stage `import` | covered |
| Known defects | `test_known_defects.py` | pinned |
| Web script syntax | gate stage `web` | syntax only |
| APP numeric fields: parsing, clamping, arrow steps, labels | gate stage `js` (`tests/js/`) | covered; needs Node.js |
| JS settings normalization against Python (ranges, fallbacks, integer keys), no slider left | `test_ui_core.py` | covered; needs Node.js |
| APP behavior in a browser | `tests/E2E_TESTING_SOP.md` section 8, on a `--serve` host | manual |
| Browser preview against the Python render | none | not covered |
| Real ComfyUI host: registration, one workflow per node type, preset and preview routes | `scripts/run_comfyui_e2e.py`, gate option `--with-host` | covered on CPU, one approved host revision; not part of the default gate |
| Harness logic without a host | `test_e2e_harness.py` | covered against a stand-in host |
| GPU execution | `run_comfyui_e2e.py --gpu-lane` | lane implemented, not yet run |
