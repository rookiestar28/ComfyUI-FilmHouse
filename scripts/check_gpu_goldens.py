"""Every golden, computed on a GPU, within 1e-4 of the stored CPU result (roadmap M1-05 and M1-06).

The Color FX goldens are NumPy results, so for them this is also the GPU parity with that reference.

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


def split_types(device: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """(node types compared on `device`, node types left out because they only run on the CPU)."""
    import golden_cases

    skipped = () if device == "cpu" else golden_cases.CPU_ONLY_TYPES
    return tuple(t for t in golden_cases.NODE_TYPES if t not in skipped), skipped


def check(device: str) -> tuple[list[str], float, int]:
    """(problems, largest error, arrays compared) for every node type that runs on `device`."""
    import golden_cases
    import numpy as np
    from harness import load_package, stand_in_model_management

    threshold = GPU_THRESHOLD if device != "cpu" else None
    problems: list[str] = []
    worst, compared = 0.0, 0
    saved = {name: sys.modules.get(name) for name in ("comfy", "comfy.model_management")}
    try:
        stand_in_model_management(device)
        with tempfile.TemporaryDirectory(prefix="fxmax-gpu-") as tmp:
            loaded = load_package(Path(tmp), fake_server=False)
            computed_on: set[str] = set()
            apply_settings = loaded.core.apply_settings_for_type

            def recorded(base, *args):
                computed_on.add(base.device.type)
                return apply_settings(base, *args)

            loaded.core.apply_settings_for_type = recorded
            for node_type in split_types(device)[0]:
                limit = threshold or golden_cases.THRESHOLDS[node_type]
                stored = golden_cases.read_golden(golden_cases.golden_path(node_type))[1]
                for key, value in golden_cases.compute_outputs(loaded, node_type).items():
                    error = float(np.abs(value.astype(np.float64) - stored[key]).max())
                    worst, compared = max(worst, error), compared + 1
                    if value.shape != stored[key].shape or error > limit:
                        problems.append(f"{node_type}:{key}: shape {value.shape}, max |d|={error:.3e}")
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
    for node_type in split_types(device)[1]:
        print(f"{node_type}: CPU-only until M1-06 C2, not compared on {device}")
    for problem in problems:
        print(problem)
    print(f"{device}: {compared} arrays compared, largest error {worst:.3e}, {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
