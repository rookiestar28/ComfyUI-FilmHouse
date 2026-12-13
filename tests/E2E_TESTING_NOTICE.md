# Host E2E: read before running

`scripts/run_comfyui_e2e.py` and `full_gate.ps1 --with-host` start a real ComfyUI server.

- **It is a heavy run.** Other projects share this host. Agree a time window with them first, then
  check the host load. Do not start before the granted time, and finish by its end.
- **It needs an approved host.** The harness refuses any checkout revision other than the one in
  `tests/E2E_TESTING_SOP.md`. A new revision needs a new approval from the repository owner.
- **It does not touch your ComfyUI.** The host runs from a temporary base directory with a copy of
  the package, its own user, input, output and temp directories and database, on a free loopback
  port that is never 8188. Your custom nodes, presets, models and outputs are not read or written
  (one opt-in exception for reading, below), and a ComfyUI that is already running is left alone.
- **One opt-in reads a custom node.** Only with `--serve --vhs-dir <checkout> --vhs-revision <commit>`
  does the harness read your VideoHelperSuite checkout: it puts the files of that one commit, without
  `.git`, into the temporary `custom_nodes`, and the isolated host loads and runs that code. The
  checkout is only read, nothing is written into your installation or installed, and the port is
  still never 8188. Without the flag no custom node of yours is read. Use it only when the repository
  owner has allowed it.
- **It does not install or update anything.** The checkout and the host environment are only read.
  The harness never starts if the checkout has an `extra_model_paths.yaml`, because that file would
  load other node packs.
