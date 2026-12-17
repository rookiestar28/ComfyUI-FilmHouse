"""Every golden, computed on a GPU, within 1e-4 of the stored CPU result (the device-resident engines).

The Color FX goldens are NumPy results, so for them this is also the GPU parity with that reference
(Film Grain's `Fast` cases excepted: they are also computed on the CPU here and must match exactly).

Run with an interpreter whose torch has CUDA, for example ComfyUI's; no ComfyUI host is started.
`--device cpu` checks the script itself against the CPU threshold.
"""

from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests"))

GPU_THRESHOLD = 1e-4


def fast_grain_differences(loaded, stand_in, device: str) -> list[str]:
    """The `Fast` golden cases whose output on `device` is not bit for bit the CPU's."""
    import golden_cases

    node_type = "color_fx_film_grain"
    cases = [c for c in golden_cases.cases_for(loaded, node_type) if c.settings.get("grain_noise") == "Fast"]
    images = {}
    for target in ("cpu", device):
        stand_in(target)
        images[target] = [golden_cases.run_case(loaded, node_type, case, "nomask")[0] for case in cases]
    return [c.name for c, a, b in zip(cases, images["cpu"], images[device], strict=True) if (a != b).any()]


def check(device: str) -> tuple[list[str], float, int]:
    """(problems, largest error, arrays compared) for every node type."""
    import golden_cases
    import numpy as np
    from harness import load_package, stand_in_model_management

    threshold = GPU_THRESHOLD if device != "cpu" else None
    problems: list[str] = []
    worst, compared = 0.0, 0
    saved = {name: sys.modules.get(name) for name in ("comfy", "comfy.model_management")}
    try:
        stand_in_model_management(device)
        with tempfile.TemporaryDirectory(prefix="filmhouse-gpu-") as tmp:
            loaded = load_package(Path(tmp), fake_server=False)
            computed_on: set[str] = set()
            apply_settings = loaded.core.apply_settings_for_type

            def recorded(base, *args):
                computed_on.add(base.device.type)
                return apply_settings(base, *args)

            loaded.core.apply_settings_for_type = recorded
            for node_type in golden_cases.NODE_TYPES:
                limit = threshold or golden_cases.THRESHOLDS[node_type]
                stored = golden_cases.read_golden(golden_cases.golden_path(node_type))[1]
                for key, value in golden_cases.compute_outputs(loaded, node_type).items():
                    error = float(np.abs(value.astype(np.float64) - stored[key]).max())
                    worst, compared = max(worst, error), compared + 1
                    if value.shape != stored[key].shape or error > limit:
                        problems.append(f"{node_type}:{key}: shape {value.shape}, max |d|={error:.3e}")
            for name in fast_grain_differences(loaded, stand_in_model_management, device):
                problems.append(f"color_fx_film_grain:{name}: Fast grain differs from the CPU's")
            computed_on.discard("cpu")  # the CPU side of that comparison
            if device == "cpu":
                computed_on.add("cpu")
            if computed_on != {device.split(":")[0]}:
                problems.append(f"computed on {sorted(computed_on)}, not on {device}")
    finally:
        for name, module in saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
    return problems, worst, compared


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--device", default="cuda")
    device = parser.parse_args(argv).device
    problems, worst, compared = check(device)
    for problem in problems:
        print(problem)
    print(f"{device}: {compared} arrays compared, largest error {worst:.3e}, {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
