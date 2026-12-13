"""Write what the preview parity test compares: for every golden case the input, mask and resolved
settings the APP's preview gets, and the output the Python node renders from the same input.

    .venv/Scripts/python.exe -B scripts/export_parity_fixtures.py <directory>

Both sides start from 8-bit values, which is all a canvas can hold, and from the first frame of a
batch. Arrays are raw little-endian float32; `manifest.json` names them. Nothing here belongs in the tree.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tests"))
sys.dont_write_bytecode = True  # importing the test helpers must not add files to the tree

import fixtures
import golden_cases
import numpy as np
import torch
from harness import load_package

MANIFEST = "manifest.json"
# Their noise generators differ from the preview's, so only statistics of them can be compared.
STOCHASTIC = frozenset({"color_fx_film_grain"})
# The settings measured in pixels: a preview of another size multiplies them by its scale.
PIXEL_SETTINGS = frozenset(
    {"texture_radius", "clarity_radius", "sharpen_radius", "smart_radius", "highpass_radius", "mask_blur", "blur"}
)


def eight_bit(values: np.ndarray) -> np.ndarray:
    """The nearest of the 256 values an 8-bit image can hold, as float32 in [0, 1]."""
    return (np.floor(np.clip(values, 0.0, 1.0) * 255.0 + 0.5) / 255.0).astype(np.float32)


def as_rgb(frame: np.ndarray) -> np.ndarray:
    """[H,W,C] as the three channels a preview shows: gray repeated, alpha left out."""
    return np.repeat(frame, 3, axis=-1) if frame.shape[-1] == 1 else frame[..., :3]


class Writer:
    def __init__(self, directory: Path):
        self.directory = directory
        self.written: dict[str, str] = {}

    def add(self, name: str, values: np.ndarray) -> str:
        if name not in self.written:
            file = f"{len(self.written):04d}.f32"
            np.ascontiguousarray(values, dtype="<f4").tofile(self.directory / file)
            self.written[name] = file
        return self.written[name]


def curves(mode: str) -> dict:
    """Channel curves and an RGB curve that stop short of both ends: order and tangents show."""
    points = {
        "rgb": [[0.1, 0.2], [0.5, 0.7], [0.9, 0.8]],
        "r": [[0.0, 0.0], [0.5, 0.3], [1.0, 1.0]],
        "g": [[0.0, 0.2], [1.0, 0.8]],
        "b": [[0.2, 0.0], [0.4, 0.6], [0.6, 0.5], [1.0, 1.0]],
    }
    return {"all_curves_json": json.dumps(points), "curve_mode": mode}


# What the golden cases do not reach, for the preview only: (node type, name, settings, masked, scale).
EXTRA_CASES = [
    (
        "color_fx_photo_filter",
        "zero channel",
        {"color_hex": "#FF8000", "density": 80.0, "preserve_luminosity": False},
        False,
        1.0,
    ),
    ("color_fx_photo_filter", "zero channel kept luma", {"color_hex": "#00A0FF", "density": 70.0}, False, 1.0),
    ("color_fx_curves", "all channels smooth", curves("Smooth"), False, 1.0),
    ("color_fx_curves", "all channels linear", curves("Linear"), False, 1.0),
    (
        "smart_sharpen",
        "mask blurred and inverted",
        {"smart_amount": 3.0, "mask_blur": 3.0, "invert_mask": "Yes"},
        True,
        1.0,
    ),
    (
        "color_fx_color_balance",
        "mask blurred and inverted",
        {"cyan_red": 80.0, "mask_blur": 3.0, "invert_mask": "Yes"},
        True,
        1.0,
    ),
    (
        "sharpnessmax",
        "maximum stack at half",
        {
            "pipeline": "Maximum Stack",
            "texture_radius": 4.0,
            "clarity_radius": 40.0,
            "sharpen_radius": 6.0,
            "smart_radius": 6.0,
            "highpass_radius": 12.0,
            "highpass_amount": 0.8,
        },
        False,
        0.5,
    ),
    ("texture", "at half", {"texture_radius": 6.0, "texture_strength": 0.8}, False, 0.5),
    ("clarity", "at half", {"clarity_radius": 40.0, "clarity_strength": 0.8}, False, 0.5),
    ("unsharp_mask", "at half", {"sharpen_radius": 8.0, "sharpen_amount": 2.0}, False, 0.5),
    ("smart_sharpen", "at half", {"smart_radius": 8.0, "smart_amount": 2.0}, False, 0.5),
    ("high_pass", "at half", {"highpass_radius": 10.0, "highpass_amount": 1.5}, False, 0.5),
    ("color_fx_css_filters", "blur at half", {"blur": 6.0}, False, 0.5),
    ("texture", "mask blur at half", {"texture_strength": 1.0, "mask_blur": 8.0}, True, 0.5),
]


def export(loaded, directory: Path) -> int:
    writer, cases = Writer(directory), []

    def record(node_type, name, variant, settings, preset, fixture, mask_name, scale=1.0):
        """One case: the APP gets `settings`; Python renders them with the pixel settings scaled."""
        given = golden_cases.node_inputs(loaded, node_type, settings, preset)
        resolved = loaded.core.resolve_node_settings(*given, node_type)
        rendered = given
        if scale != 1.0:
            # Every pixel setting, the defaults too: the APP scales the resolved settings.
            scaled = {k: v * scale if k in PIXEL_SETTINGS else v for k, v in resolved.items()}
            rendered = golden_cases.node_inputs(loaded, node_type, scaled, preset)
            if loaded.core.resolve_node_settings(*rendered, node_type) != scaled:
                raise ValueError(f"{node_type} {name}: a range clamps a setting scaled by {scale}")
        source = eight_bit(fixtures.array(fixture)[:1])
        mask = eight_bit(fixtures.array(mask_name)[:1]) if variant == "mask" else None
        response = loaded.node_class(node_type)().apply(
            torch.from_numpy(source.copy()),
            *rendered,
            mask=None if mask is None else torch.from_numpy(mask.copy()),
            unique_id="parity",
        )
        image = response["result"][0]
        # The APP gets the mask the preview cache holds, so a wrong one shows in the figures.
        if mask is not None:
            token = response["ui"]["orion4d_fxmax_preview"][0]["token"]
            mask = loaded.core._PREVIEW_CACHE[token]["mask"][0].numpy().astype(np.float32) / 255.0
        height, width = source.shape[1:3]
        cases.append(
            {
                "node_type": node_type,
                "name": name,
                "variant": variant,
                "settings": resolved,
                "scale": scale,
                "width": width,
                "height": height,
                "stochastic": node_type in STOCHASTIC,
                "input": writer.add(f"input {fixture}", as_rgb(source[0])),
                "mask": None if mask is None else writer.add(f"mask {node_type} {name}", mask[0]),
                "output": writer.add(f"output {node_type} {name} {variant}", as_rgb(image[0].cpu().numpy())),
            }
        )

    for node_type in golden_cases.PRESET_FOLDERS:
        for case in golden_cases.cases_for(loaded, node_type):
            for variant in case.variants:
                record(node_type, case.name, variant, case.settings, case.preset, case.fixture, case.mask)
    for node_type, name, settings, masked, scale in EXTRA_CASES:
        variant = "mask" if masked else "nomask"
        record(node_type, name, variant, settings, "golden", "rgb_large", "mask_large", scale)
    (directory / MANIFEST).write_text(json.dumps({"cases": cases}, indent=1), encoding="utf-8")
    return len(cases)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("directory", type=Path, help="an empty or new directory outside the tree")
    options = parser.parse_args(argv)
    directory = options.directory.resolve()
    if directory.is_relative_to(REPO_ROOT):
        parser.error("the export does not belong in the tree")
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as package:
        count = export(load_package(Path(package), fake_server=False), directory)
    print(f"{count} parity case(s) written")


if __name__ == "__main__":
    main()
