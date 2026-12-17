"""Write the video fixtures of the preview checklist into one directory.

`run_comfyui_e2e.py --serve --video-fixtures` runs this with the host interpreter, which has PyAV;
the repository `.venv` does not. The last output line is a JSON summary.
"""

from __future__ import annotations

import colorsys
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

WIDTH, HEIGHT, FRAMES, RATE = 320, 192, 24, 8
# (file name, encoder, pixel format)
PLAYABLE = (("filmhouse_h264.mp4", "libx264", "yuv420p"), ("filmhouse_vp9.webm", "libvpx-vp9", "yuv420p"))
# ProRes first: a browser may decode HEVC in hardware, and then nothing would fall back.
UNDECODABLE = "filmhouse_undecodable.mov"
TRUNCATED = "filmhouse_truncated.mp4"


def frame_pixels(index: int, width: int = WIDTH, height: int = HEIGHT) -> np.ndarray:
    """A solid color of its own for each frame (frame 0 is red) with the frame number on it."""
    color = tuple(round(255 * value) for value in colorsys.hsv_to_rgb(index / FRAMES, 0.8, 0.85))
    label = Image.new("L", (16, 12), 0)
    draw = ImageDraw.Draw(label)
    draw.fontmode = "1"  # no anti-aliasing: the digits stay pure white when scaled
    draw.text((2, 0), str(index), fill=255)
    image = Image.new("RGB", (width, height), color)
    image.paste((255, 255, 255), (0, 0), label.resize((width // 3, height // 3), Image.NEAREST))
    return np.asarray(image, dtype=np.uint8)


def encode(av, path: Path, codec: str, pixel_format: str) -> None:
    with av.open(str(path), "w") as container:
        stream = container.add_stream(codec, rate=RATE)
        stream.width, stream.height, stream.pix_fmt = WIDTH, HEIGHT, pixel_format
        for index in range(FRAMES):
            frame = av.VideoFrame.from_ndarray(frame_pixels(index), format="rgb24")
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


def write_fixtures(av, directory: Path) -> dict:
    for name, codec, pixel_format in PLAYABLE:
        encode(av, directory / name, codec, pixel_format)
    files = [name for name, _, _ in PLAYABLE]
    try:
        encode(av, directory / UNDECODABLE, "prores_ks", "yuv422p10le")
        name, kind = UNDECODABLE, "prores"
    except (OSError, ValueError) as error:  # PyAV's errors: no ProRes encoder in this build
        (directory / UNDECODABLE).unlink(missing_ok=True)
        data = (directory / PLAYABLE[0][0]).read_bytes()
        (directory / TRUNCATED).write_bytes(data[: len(data) // 8])
        name, kind = TRUNCATED, f"truncated mp4 ({type(error).__name__})"
    return {"files": [*files, name], "undecodable": kind}


def main(argv: list[str]) -> int:
    import av

    print(json.dumps(write_fixtures(av, Path(argv[0]))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
