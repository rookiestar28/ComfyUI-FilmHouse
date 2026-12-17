# Test SOP

The Windows Full Gate is the repository's acceptance result. `tests/CI_TEST_MATRIX.md` lists what it
covers and what it does not. Hosted CI (`.github/workflows/ci.yml`) runs the same gate without the host
stage on every push and pull request to `main`; it supports the Windows Full Gate and never replaces it.

## 1. Environment

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
```

Use this one interpreter for a whole run. Node.js is optional; without it the `web` and `js` stages
are recorded as skipped and the tests that compare JS with Python are skipped.

## 2. Commands

| Purpose | Command |
| --- | --- |
| Full Gate | `powershell -File scripts\full_gate.ps1` |
| Some gate stages (not a Full Gate) | `powershell -File scripts\full_gate.ps1 --only lint web` |
| One test file | `.venv\Scripts\python.exe -B -m pytest tests/test_settings.py` |
| JavaScript unit tests | `node --test tests/js/*.test.mjs` (the parity test skips unless `FILMHOUSE_PARITY_DIR` names an export of `scripts/export_parity_fixtures.py`) |
| Reference-output check | `.venv\Scripts\python.exe -B scripts/generate_goldens.py --check` |
| Benchmark estimate (light) | `.venv\Scripts\python.exe -B scripts/benchmark.py --estimate` |
| GPU reference outputs (Strict, booked, ComfyUI's interpreter) | `<COMFYUI_PYTHON> -B scripts/check_gpu_goldens.py` |
| Benchmark, full (Strict, booked) | `.venv\Scripts\python.exe -B scripts/benchmark.py`, twice, then `--compare` on the two `results.json` |
| Full Gate plus the real host checks | `powershell -File scripts\full_gate.ps1 --with-host` (see `tests/E2E_TESTING_SOP.md`) |

Two rules keep test runs from writing into the source tree:

- Run pytest as `python -m pytest`. A bare `pytest` cannot load `tests/pytest_isolation.py` and stops.
- Never import the package from the repository. Tests change and plant preset files next to the
  sources they load, so they load a temporary copy (`tests/harness.py`), and they give the preset
  routes a user directory of their own (the `presets_dir` fixture).

## 3. Full Gate stages

The gate stops at the first failing stage, and fails if a file in the tree changed while it ran.

| Stage | Checks |
| --- | --- |
| `hygiene` | `git diff --check`; no tracked file matches `.gitignore`; secret scan of tracked and new files |
| `names` | no name of the original project in any tracked or new file or path, outside `LICENSE` and `NOTICE.md`; the names come from a git-ignored local file, and the stage is skipped, not passed, without it |
| `docs` | the prose of the public documents has no internal term or item code (code spans and fenced blocks are exempt); the README starts with its contents, opens each core chapter with its screenshot, has a hero image, uses every image of `docs/images/` within its size caps and carries no "last update" heading |
| `lint` | `ruff check`: errors and unused imports on production modules, default rules on `tests/` and `scripts/`; `ruff format --check` on `tests/` and `scripts/` |
| `web` | `node --check` on an `.mjs` copy of every `web/` script |
| `js` | exports the parity fixtures to a temporary directory, then `node --test` on `tests/js/*.test.mjs` (dependency-free `node:test`); the preview parity test holds the 15 deterministic types to a maximum of 2/255 and a mean of 0.25/255 against the Python render (Film Grain: statistics only) and fails the stage on a miss, an export or harness error, or a skip |
| `tests` | pytest with a coverage report (no threshold) |
| `goldens` | every node type against `tests/goldens/` |
| `import` | the package imports without a ComfyUI `server` module |
| `bench` | `scripts/benchmark.py --quick`: every benchmark case runs once at 256x256; no time is checked |
| `host` (only with `--with-host`) | the real ComfyUI host checks of `tests/E2E_TESTING_SOP.md` |

## 4. Heavy runs

Reference-output generation, every Full Gate, installs, host E2E and measurements are heavy runs. Editing,
reading, `git`, single test files and lint are not.

Before each heavy run, and again before a relaunch, sample the host read-only for about 40 seconds.
Start only when every limit of the run's tier holds.

| Limit | Relaxed | Medium | Strict |
| --- | --- | --- | --- |
| CPU, average % processor time | at most 60 | at most 40 | at most 25 |
| Hypervisor, average % total run time | at most 60 | at most 40 | at most 25 |
| GPU 3D utilization, average % | not checked | at most 70 | at most 50 |
| Free physical memory | at least 32 GB | at least 32 GB | at least 32 GB |
| Another project's running container | blocks Docker runs | blocks Docker runs | blocks |

- **Relaxed:** installs, builds, asset generation.
- **Medium:** browser or Docker integration runs that measure no time, layout or pixels.
- **Strict:** measurements, GPU jobs, reference-output generation and every Full Gate.

Record at the start and at the end of each heavy step: the tier, the readings, and the `HOSTGUARD
level=` line with the top three memory holders from the machine's `host_guard.py`. Run unattended or
large-data work under a memory and time cap (`guarded_run.py`). A guard finding is reported; no process of another project is ever
stopped, paused or reprioritized, and WSL is never restarted.

Other projects share the host: agree a time window with their maintainers before a heavy run, and
start only when it is granted.

A timing failure while another project's job runs is rerun once on a fresh sample that passes the
Strict limits. A second failure is real.

## 5. Reference outputs

`tests/goldens/*.npz` records what the code does today, defects included, on CPU in float32. The
thresholds are a maximum absolute error of `1e-5` for the sharpness nodes and `1e-6` for the Color FX
nodes. Each file holds a manifest with the case settings, library versions and platform. A masked
output is stored only for each node type's `neutral` case and for the mask-control cases, because
mask compositing is one shared path.

- A reference output changes only in the change that intends the output change.
- That change runs `scripts/generate_goldens.py --write`, and its implementation record lists every
  changed reference output with the printed old-to-new error figures and the reason.
- Never rewrite reference outputs to make an unexplained failure pass.
- A case that raises on the current code is not a reference output; pin it instead.

## 5a. Settings schema snapshot and digests

`filmhouse_schema.py` is the only definition of settings. Two records hold it:

- `tests/schema_snapshot.json` is the schema as the route sends it, without the hash; the Node tests load
  it. After a deliberate change run `scripts/export_schema.py` and review the diff.
- `BASE_DIGESTS` in `tests/test_settings_schema.py` digests the normalized output over seeded random
  payloads. It changes only when a change is meant to alter what a stored workflow renders or writes,
  with the reason in its implementation record.

## 6. Known-defect pins

`tests/test_known_defects.py` holds strict `xfail` tests that state the intended behavior and name the
exact exception. The change that fixes a defect makes its pin XPASS, which fails the run; that change
removes the marker.

## 7. Bug fixes: Reproduce, Pin, Sweep

1. Reproduce the failure before changing code.
2. Add a targeted regression test that fails on the broken behavior.
3. Run the full applicable gate after the targeted test passes.

## 8. Documentation-only changes

A change limited to documentation text, a version-field-only update in `pyproject.toml`, or both,
needs no Full Gate. Check it with `git diff --check` and, for `pyproject.toml`, a TOML parse. A
version change pushed to `main` publishes to the Comfy Registry, so it needs the maintainer's instruction.
