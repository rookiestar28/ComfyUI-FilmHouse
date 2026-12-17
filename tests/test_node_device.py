"""Device-resident sharpness engine: any-size reflect padding, separable filters, chunking.

CUDA is not needed: ComfyUI's `model_management` is stood in for, and a second CPU device name
exercises the out-of-memory path. The file name sorts after test_import on purpose (F-ORDER).
"""

from __future__ import annotations

import subprocess
import sys
import types

import fixtures
import golden_cases
import harness
import numpy as np
import pytest
import torch
import torch.nn.functional as F

ACCELERATOR = torch.device("meta")  # any device whose type is not "cpu"


def run(loaded, node_type, image, mask=None, settings=None):
    node = loaded.node_class(node_type)()
    preset, payload = golden_cases.node_inputs(loaded, node_type, settings or {})
    return node.apply(image, preset, payload, mask=mask)["result"]


def batch(frames: int = 5) -> torch.Tensor:
    base = fixtures.tensor("rgb_basic")
    return torch.cat([base.roll(index * 7, dims=2) for index in range(frames)])


def host_module(loaded):
    return sys.modules[f"{loaded.package.__name__}._host"]


@pytest.fixture
def management(monkeypatch):
    """A stand-in `comfy.model_management` on the CPU, with a settable amount of free memory."""
    fake = types.ModuleType("comfy.model_management")
    fake.free = 1 << 40
    fake.released = 0
    fake.get_torch_device = lambda: torch.device("cpu")
    fake.intermediate_device = lambda: torch.device("cpu")
    fake.get_free_memory = lambda device: fake.free

    def soft_empty_cache():
        fake.released += 1

    fake.soft_empty_cache = soft_empty_cache
    comfy = types.ModuleType("comfy")
    comfy.model_management = fake
    monkeypatch.setitem(sys.modules, "comfy", comfy)
    monkeypatch.setitem(sys.modules, "comfy.model_management", fake)
    return fake


def dense_guided_float64(loaded):
    """The guided filter with dense windows, wholly in float64: a reference for the float32 one."""

    def guided(img_bchw: torch.Tensor, radius: float, eps: float = 1e-4) -> torch.Tensor:
        size = int(max(1, round(radius)))
        size += 1 - size % 2
        pad = (size // 2,) * 4
        kernel = torch.full((1, 1, size, size), 1.0 / (size * size), dtype=torch.float64)

        def mean(x):
            return F.conv2d(F.pad(x, pad, mode="reflect"), kernel)

        luma = loaded.utils.rgb_to_luma(img_bchw.double())
        mean_luma = mean(luma)
        variance = mean(luma * luma) - mean_luma * mean_luma
        a = variance / (variance + eps)
        return (mean(a) * luma + mean((1 - a) * mean_luma)).float()

    return guided


def test_the_wide_window_golden_is_near_the_float64_reference(loaded, monkeypatch):
    # The dense float32 window left this array 1.9e-05 from the reference; the current window replaced it.
    case = next(c for c in golden_cases.cases_for(loaded, "smart_sharpen") if c.name == "smart_radius=50")
    stored = golden_cases.read_golden(golden_cases.golden_path("smart_sharpen"))[1][f"{case.name}|nomask|image"]
    monkeypatch.setattr(loaded.core, "guided_smooth", dense_guided_float64(loaded))
    reference = golden_cases.run_case(loaded, "smart_sharpen", case, "nomask")[0]
    np.testing.assert_allclose(stored, reference, atol=2e-6, rtol=0)


# ---------------------------------------------------------------- reflect padding and filters


def test_reflect_pad_equals_torch_inside_its_range(loaded):
    for size in range(1, 65):
        x = torch.arange(size, dtype=torch.float32).reshape(1, 1, size)
        for pad in range(3 * size + 1):
            ours = loaded.utils.reflect_pad(x, pad, 2)
            assert ours.shape[-1] == size + 2 * pad
            if pad < size:
                assert torch.equal(ours, F.pad(x, (pad, pad), mode="reflect") if pad else x), (size, pad)
            elif size > 1:  # beyond torch's limit the mirror repeats, without repeating the edge
                period = 2 * size - 2
                expected = [(size - 1) - abs((i % period) - (size - 1)) for i in range(-pad, size + pad)]
                assert ours.flatten().tolist() == expected, (size, pad)
            else:
                assert torch.all(ours == 0)


@pytest.mark.parametrize("size", range(1, 102, 2))
def test_box_mean_equals_the_dense_window(loaded, size):
    x = torch.rand(2, 1, 60, 55, dtype=torch.float64, generator=torch.Generator().manual_seed(size))
    pad = size // 2
    padded = loaded.utils.reflect_pad(loaded.utils.reflect_pad(x, pad, 2), pad, 3)
    dense = F.conv2d(padded, torch.full((1, 1, size, size), 1.0 / (size * size), dtype=torch.float64))
    torch.testing.assert_close(loaded.utils.box_mean(x, size), dense, atol=1e-12, rtol=0)


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
def test_small_images_accept_large_radii(loaded, node_type):
    large = {"texture_radius": 200.0, "clarity_radius": 200.0, "smart_radius": 50.0, "sharpen_radius": 100.0,
             "highpass_radius": 100.0, "mask_blur": 200.0, "highpass_amount": 1.0}  # fmt: skip
    for shape in ((1, 1, 1, 3), (1, 2, 5, 3), (2, 16, 9, 3)):
        image = torch.rand(shape, generator=torch.Generator().manual_seed(1))
        out, mask = run(loaded, node_type, image, mask=torch.ones(shape[1:3]), settings=large)
        assert out.shape == shape and torch.isfinite(out).all() and torch.isfinite(mask).all()


# ---------------------------------------------------------------- batches


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
def test_a_batch_equals_its_single_frames(loaded, node_type):
    frames = batch(2)
    together = run(loaded, node_type, frames)[0]
    for index in range(2):
        assert torch.equal(together[index], run(loaded, node_type, frames[index : index + 1])[0][0])


def test_a_mask_with_the_wrong_frame_count_is_refused(loaded, management):
    management.free = 1  # one frame per chunk: without the check, frames would be blended by chance
    with pytest.raises(ValueError, match="mask has 3 frames and the image has 5"):
        run(loaded, "clarity", batch(5), mask=torch.ones(3, 64, 96))


def test_one_frame_with_several_masks_still_broadcasts(loaded):
    masks = torch.stack((torch.zeros(64, 96), torch.ones(64, 96)))
    image, out_mask = run(loaded, "clarity", batch(1), mask=masks)
    assert image.shape == (2, 64, 96, 3) and out_mask.shape == (2, 64, 96)


# ---------------------------------------------------------------- chunking and devices


@pytest.mark.parametrize("node_type", golden_cases.SHARPNESS_TYPES)
@pytest.mark.parametrize("mask_frames", [0, 1, 5])
def test_chunked_results_equal_unchunked(loaded, management, node_type, mask_frames):
    frames = batch(5)
    mask = None
    if mask_frames:
        mask = fixtures.tensor("mask_soft").repeat(mask_frames, 1, 1)
        if mask_frames > 1:
            mask = mask * torch.linspace(0.2, 1.0, mask_frames).view(-1, 1, 1)
    settings = {"mask_blur": 4.0, "invert_mask": "Yes", "mask_opacity": 0.7}
    whole = run(loaded, node_type, frames, mask=mask, settings=settings)
    host = host_module(loaded)
    management.free = 64 * 96 * 4 * host.PLANES_PER_PIXEL * 3  # two frames after the safety fraction
    assert host.frames_per_chunk(torch.device("cpu"), 64, 96, 5) == 2
    parts = run(loaded, node_type, frames, mask=mask, settings=settings)
    for before, after in zip(whole, parts, strict=True):
        assert before.shape == after.shape and torch.equal(before, after)


def test_frames_per_chunk(loaded, management):
    host = host_module(loaded)
    frame = 100 * 100 * 4 * host.PLANES_PER_PIXEL
    for free, expected in ((0, 1), (frame, 1), (10 * frame, 8), (1 << 50, 16)):
        management.free = free
        assert host.frames_per_chunk(torch.device("cpu"), 100, 100, 16) == expected


def test_cpu_chunks_stay_small(loaded, management):
    """FIX-5: a CPU batch is cut into chunks of about CPU_CHUNK_BYTES; the GPU and a tight memory are not changed."""
    host = host_module(loaded)
    cpu, gpu = torch.device("cpu"), torch.device("cuda")  # a device object only: nothing runs on it
    assert host.frames_per_chunk(cpu, 2048, 2048, 16) == 1  # 512 MiB a frame
    assert host.frames_per_chunk(cpu, 1024, 1024, 16) == 2  # 128 MiB a frame
    assert host.frames_per_chunk(cpu, 64, 64, 16) == 16  # a small frame still batches
    assert host.frames_per_chunk(cpu, 1024, 1024, 1) == 1
    assert host.CPU_CHUNK_BYTES == 256 * 1024 * 1024
    management.free = 0
    assert host.frames_per_chunk(cpu, 64, 64, 16) == 1  # free memory still bounds it
    management.free = 1 << 50
    assert host.frames_per_chunk(gpu, 2048, 2048, 16) == 16  # the GPU branch is unchanged
    management.free = 3 * 2048 * 2048 * 4 * host.PLANES_PER_PIXEL
    assert host.frames_per_chunk(gpu, 2048, 2048, 16) == 2  # and still bounded by free memory (80 %)


def test_a_caller_may_raise_the_cpu_chunk_to_a_minimum(loaded, management):
    """FIX-5b: `min_frames` raises the CPU bound (Film Grain's threads), never the free-memory or the GPU bound."""
    host = host_module(loaded)
    cpu, gpu = torch.device("cpu"), torch.device("cuda")
    assert host.frames_per_chunk(cpu, 2048, 2048, 16, 8) == 8  # was 1
    assert host.frames_per_chunk(cpu, 2048, 2048, 16, min_frames=1) == 1  # the default
    assert host.frames_per_chunk(cpu, 1024, 1024, 16, 8) == 8  # was 2
    assert host.frames_per_chunk(cpu, 2048, 2048, 3, 8) == 3  # never more than the frames
    assert host.frames_per_chunk(cpu, 64, 64, 16, 8) == 16  # a small frame batches as before
    management.free = 3 * 2048 * 2048 * 4 * host.PLANES_PER_PIXEL
    assert host.frames_per_chunk(cpu, 2048, 2048, 16, 8) == 2  # free memory (80 %) still bounds it
    management.free = 0
    assert host.frames_per_chunk(cpu, 2048, 2048, 16, 8) == 1
    management.free = 1 << 50
    assert host.frames_per_chunk(gpu, 2048, 2048, 16, 8) == 16  # the GPU branch ignores it


def rows(limit: int, calls: list):
    """A renderer that runs out of memory on the accelerator above `limit` frames."""

    def render(start: int, stop: int, device: torch.device) -> torch.Tensor:
        calls.append((start, stop, device.type))
        if device.type != "cpu" and stop - start > limit:
            raise torch.cuda.OutOfMemoryError("stand-in")
        return torch.arange(start, stop, dtype=torch.float32).reshape(-1, 1)

    return render


def test_out_of_memory_halves_the_chunk(loaded, management):
    host, calls = host_module(loaded), []
    result = host.map_frames(rows(2, calls), 8, 8, ACCELERATOR, torch.device("cpu"))
    assert result.flatten().tolist() == list(range(8))
    assert [stop - start for start, stop, _ in calls] == [8, 4, 2, 2, 2, 2]
    assert management.released == 2


def test_a_frame_that_never_fits_is_rendered_on_the_cpu(loaded, management, caplog):
    host, calls = host_module(loaded), []
    result = host.map_frames(rows(0, calls), 3, 2, ACCELERATOR, torch.device("cpu"))
    assert result.flatten().tolist() == [0, 1, 2]
    assert [device for *_, device in calls] == ["meta", "meta", "cpu", "meta", "cpu", "meta", "cpu"]
    assert sum("Out of memory" in record.message for record in caplog.records) == 1


@pytest.mark.parametrize("device", [ACCELERATOR, torch.device("cpu")])
def test_other_errors_propagate(loaded, management, device):
    def render(start, stop, target):
        raise KeyError("not a memory error")

    with pytest.raises(KeyError):
        host_module(loaded).map_frames(render, 4, 2, device, torch.device("cpu"))


def test_memory_errors_on_the_cpu_propagate(loaded, management):
    def render(start, stop, target):
        raise torch.cuda.OutOfMemoryError("stand-in")

    with pytest.raises(torch.cuda.OutOfMemoryError):
        host_module(loaded).map_frames(render, 4, 2, torch.device("cpu"), torch.device("cpu"))


def test_the_hosts_own_memory_test_is_used(loaded, management):
    management.is_oom = lambda error: isinstance(error, MemoryError)
    host = host_module(loaded)
    assert host.is_out_of_memory(MemoryError()) and not host.is_out_of_memory(torch.cuda.OutOfMemoryError("x"))


@pytest.mark.parametrize("node_type", ["clarity", "color_fx_hsl", "color_fx_film_grain"])
def test_both_engines_ask_comfyui_for_devices(loaded, management, node_type):
    asked = []
    management.get_torch_device = lambda: asked.append("compute") or torch.device("cpu")
    management.intermediate_device = lambda: asked.append("intermediate") or torch.device("cpu")
    run(loaded, node_type, batch(1))
    assert asked == ["compute", "intermediate"]


def test_without_comfyui_everything_is_on_the_cpu_in_small_chunks(loaded, monkeypatch):
    monkeypatch.setitem(sys.modules, "comfy", None)
    host = host_module(loaded)
    assert host.compute_device() == host.intermediate_device() == torch.device("cpu")
    assert host.frames_per_chunk(torch.device("cpu"), 64, 96, 5) == 5
    assert host.frames_per_chunk(torch.device("cpu"), 4096, 4096, 64) == 1  # the CPU bound holds here too (FIX-5)


def test_the_stand_in_answers_as_a_gpu_host(loaded, monkeypatch):
    for name in ("comfy", "comfy.model_management"):  # restored after the test
        monkeypatch.setitem(sys.modules, name, None)
    management = harness.stand_in_model_management("meta")
    host = host_module(loaded)
    assert host.compute_device() == torch.device("meta") and host.intermediate_device() == torch.device("cpu")
    assert host.frames_per_chunk(torch.device("cpu"), 64, 96, 5) == 5
    management.soft_empty_cache()


def test_the_gpu_golden_check_runs_on_the_cpu():
    script = harness.REPO_ROOT / "scripts" / "check_gpu_goldens.py"
    command = [sys.executable, "-B", str(script), "--device", "cpu"]  # its own process: it loads a package
    result = subprocess.run(command, capture_output=True, text=True, check=False, timeout=90)
    assert result.returncode == 0 and "472 arrays compared" in result.stdout, result.stdout + result.stderr


def test_every_root_module_is_packaged_and_deployed():
    sys.path.insert(0, str(harness.REPO_ROOT / "scripts"))
    import deploy_runtime as deploy

    modules = {path.name for path in harness.REPO_ROOT.glob("*.py")}
    assert modules <= set(harness.PACKAGE_FILES)
    assert modules <= set(deploy.RUNTIME_PATHS)
