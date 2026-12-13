"""How far a preview computed on a downscaled frame is from the downscaled render (REF-03 V8).

    .venv/Scripts/python.exe -B scripts/report_preview_scale.py

For each spatial effect: `downscale(render(full, r))` against `render(downscale(full), r * scale)`, both
by the Python render, in 1/255 units. A report, not a test: the two differ by nature.
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tests"))
sys.dont_write_bytecode = True  # importing the test helpers must not add files to the tree

import fixtures
import golden_cases
import torch
from export_parity_fixtures import PIXEL_SETTINGS
from harness import load_package

FIXTURE, MASK = "rgb_large", "mask_large"
SCALES = (0.5, 0.25)
# (node type, settings, masked)
CASES = [
    ("sharpnessmax", {}, False),
    ("texture", {"texture_radius": 8.0, "texture_strength": 0.8}, False),
    ("clarity", {"clarity_radius": 40.0, "clarity_strength": 0.8}, False),
    ("unsharp_mask", {"sharpen_radius": 8.0, "sharpen_amount": 2.0}, False),
    ("smart_sharpen", {"smart_radius": 8.0, "smart_amount": 2.0}, False),
    ("high_pass", {"highpass_radius": 12.0, "highpass_amount": 1.5}, False),
    ("color_fx_css_filters", {"blur": 8.0}, False),
    ("texture", {"texture_strength": 1.0, "mask_blur": 16.0}, True),
]


def report(loaded) -> list[str]:
    core = loaded.core
    lines = [f"{FIXTURE}: downscale(render) against render(downscale), 1/255 units"]
    for node_type, settings, masked in CASES:
        node = loaded.node_class(node_type)()
        preset, payload = golden_cases.node_inputs(loaded, node_type, settings)
        resolved = core.resolve_node_settings(preset, payload, node_type)
        frame = fixtures.tensor(FIXTURE)[:1]
        mask = fixtures.tensor(MASK)[:1] if masked else None
        full = node.apply(frame.clone(), preset, payload, mask=mask)["result"][0]
        for scale in SCALES:
            edge = round(max(frame.shape[1:3]) * scale)
            scaled = {k: v * scale if k in PIXEL_SETTINGS else v for k, v in resolved.items()}
            small = node.apply(
                core._downscale_bhwc_for_preview(frame, edge),
                *golden_cases.node_inputs(loaded, node_type, scaled),
                mask=None if mask is None else core._downscale_mask_for_preview(mask, edge)[:, 0],
            )["result"][0]
            error = 255.0 * torch.abs(small - core._downscale_bhwc_for_preview(full, edge))
            name = f"{node_type}{' masked' if masked else ''}"
            lines.append(f"  {name:28} scale {scale:<4}  max {error.max():7.2f}  mean {error.mean():6.3f}")
    return lines


def main() -> None:
    with tempfile.TemporaryDirectory() as package:
        print("\n".join(report(load_package(Path(package), fake_server=False))))


if __name__ == "__main__":
    main()
