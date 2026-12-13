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


def export(loaded, directory: Path) -> int:
    writer, cases = Writer(directory), []
    for node_type in golden_cases.PRESET_FOLDERS:
        node = loaded.node_class(node_type)()
        for case in golden_cases.cases_for(loaded, node_type):
            preset, payload = golden_cases.node_inputs(loaded, node_type, case.settings, case.preset)
            source = eight_bit(fixtures.array(case.fixture)[:1])
            for variant in case.variants:
                mask = eight_bit(fixtures.array(case.mask)[:1]) if variant == "mask" else None
                image = node.apply(
                    torch.from_numpy(source.copy()),
                    preset,
                    payload,
                    mask=None if mask is None else torch.from_numpy(mask.copy()),
                )["result"][0]
                height, width = source.shape[1:3]
                cases.append(
                    {
                        "node_type": node_type,
                        "name": case.name,
                        "variant": variant,
                        "settings": loaded.core.resolve_node_settings(preset, payload, node_type),
                        "width": width,
                        "height": height,
                        "stochastic": node_type in STOCHASTIC,
                        "input": writer.add(f"input {case.fixture}", as_rgb(source[0])),
                        "mask": None if mask is None else writer.add(f"mask {case.mask}", mask[0]),
                        "output": writer.add(
                            f"output {node_type} {case.name} {variant}", as_rgb(image[0].cpu().numpy())
                        ),
                    }
                )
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
