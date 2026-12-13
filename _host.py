"""Where the sharpness engine runs: ComfyUI's devices and free memory, and batch chunking around them.

ComfyUI is imported on use, so the package and its tests work without it: everything then stays on the
CPU, in one chunk. No effect math lives here.
"""

from __future__ import annotations

import logging
from typing import Callable

import torch

log = logging.getLogger(__name__)
CPU = torch.device("cpu")
# float32 planes per pixel that one frame may hold on the compute device (effect and mask blend).
# Measured peak: 25 (SharpnessMax, Maximum Stack), plus 3 for the input moved there.
PLANES_PER_PIXEL = 32
MEMORY_FRACTION = 0.8


def model_management():
    try:
        import comfy.model_management as management
    except ImportError:
        return None
    return management


def compute_device() -> torch.device:
    """ComfyUI's torch device (the CPU under `--cpu`)."""
    management = model_management()
    return CPU if management is None else management.get_torch_device()


def intermediate_device() -> torch.device:
    """Where ComfyUI expects IMAGE and MASK results."""
    management = model_management()
    return CPU if management is None else management.intermediate_device()


def frames_per_chunk(device: torch.device, height: int, width: int, frames: int) -> int:
    """How many frames of this size fit in the device's free memory; at least 1."""
    management = model_management()
    if management is None:
        return max(1, frames)
    frame_bytes = max(1, height * width * 4 * PLANES_PER_PIXEL)
    fitting = int(management.get_free_memory(device) * MEMORY_FRACTION) // frame_bytes
    return max(1, min(frames, fitting))


def is_out_of_memory(error: BaseException) -> bool:
    management = model_management()
    if management is not None and hasattr(management, "is_oom"):
        return bool(management.is_oom(error))
    return isinstance(error, torch.cuda.OutOfMemoryError)


def release_cached_memory() -> None:
    """Return cached blocks to the device. Loaded models stay loaded."""
    management = model_management()
    if management is not None:
        management.soft_empty_cache()


def map_frames(
    render: Callable[[int, int, torch.device], torch.Tensor],
    frames: int,
    chunk: int,
    device: torch.device,
    out_device: torch.device,
) -> torch.Tensor:
    """`render(start, stop, device)` over the frame range in chunks, joined in order on `out_device`.

    Out of memory on a device halves the chunk and retries; a single frame that still does not fit is
    rendered on the CPU. Any other error, and any error on the CPU, propagates.
    """
    result = None
    start = 0
    warned = False
    while True:
        stop = min(start + chunk, frames)
        part = None
        try:
            part = render(start, stop, device).to(out_device)
        except Exception as error:
            if device.type == "cpu" or not is_out_of_memory(error):
                raise
        # Retry out here, not in the except block: its traceback still holds the failed tensors.
        if part is None:
            release_cached_memory()
            if stop - start > 1:
                chunk = (stop - start) // 2
                continue
            if not warned:
                log.warning("Out of memory on %s for one frame; rendering it on the CPU instead.", device)
                warned = True
            part = render(start, stop, CPU).to(out_device)
        if start == 0 and stop >= frames:
            return part
        if result is None:
            # Allocated once: collecting parts and concatenating them would double the peak.
            result = part.new_empty((frames, *part.shape[1:]))
        result[start:stop] = part
        start = stop
        if start >= frames:
            return result
