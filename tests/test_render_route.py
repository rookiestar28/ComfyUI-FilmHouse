"""M3-03: the exact preview is the render, run on the stored preview frame."""

from __future__ import annotations

import asyncio
import io
import threading

import fixtures
import golden_cases
import numpy as np
import pytest
import torch
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

BASE = "/orion4d_fxmax"
MASKED = {"invert_mask": "Yes", "mask_blur": 4.0, "mask_opacity": 0.8}


def serve(loaded, scenario):
    async def run():
        app = web.Application()
        app.add_routes(loaded.routes)
        async with TestClient(TestServer(app)) as client:
            return await scenario(client)

    return asyncio.run(run())


def post(loaded, token: str, body, **kwargs):
    """(status, body) of one render request."""

    async def scenario(client):
        response = await client.post(f"{BASE}/render/{token}", **({"json": body} if body is not None else kwargs))
        return response.status, await response.read()

    return serve(loaded, scenario)


def eight_bit(image: torch.Tensor) -> torch.Tensor:
    return (image * 255.0 + 0.5).clamp(0, 255).to(torch.uint8)


def pixels(body: bytes) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(body)))


def run(loaded, node_type: str, settings: dict, image: torch.Tensor, mask=None, unique_id="9"):
    """(token or None, resolved settings, IMAGE) of one execution."""
    preset, payload = golden_cases.node_inputs(loaded, node_type, settings)
    response = loaded.node_class(node_type)().apply(image.clone(), preset, payload, mask=mask, unique_id=unique_id)
    resolved = loaded.core.resolve_node_settings(preset, payload, node_type)
    token = response["ui"]["orion4d_fxmax_preview"][0]["token"] if response["ui"] else None
    return token, resolved, response["result"][0]


def frame() -> torch.Tensor:
    # Values the 8-bit cache holds without loss, so the run and the route see the same numbers.
    return eight_bit(fixtures.tensor("rgb_basic")[:1]).float() / 255.0


def half_mask(image: torch.Tensor) -> torch.Tensor:
    mask = torch.zeros(image.shape[:3])
    mask[:, :, image.shape[2] // 2 :] = 1.0
    return mask


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_the_route_returns_what_the_node_renders(loaded, presets_dir, preview_cache, node_type):
    image = frame()
    token, resolved, rendered = run(loaded, node_type, MASKED, image, half_mask(image))
    status, body = post(loaded, token, {"node_type": node_type, "settings": resolved})
    assert status == 200, body
    assert np.array_equal(pixels(body), eight_bit(rendered)[0].numpy())


@pytest.mark.parametrize(
    "node_type, settings, halved",
    [
        ("clarity", {"clarity_radius": 24.0, **MASKED}, {"clarity_radius": 12.0, **MASKED, "mask_blur": 2.0}),
        (
            "color_fx_film_grain",
            {"grain_amount": 0.8, "grain_size": 4.0, "grain_softness": 1.0, "chromatic_aberration": 2.0},
            {"grain_amount": 0.8, "grain_size": 2.0, "grain_softness": 0.5, "chromatic_aberration": 1.0},
        ),
    ],
)
def test_a_downscaled_frame_is_rendered_with_the_pixel_settings_scaled(
    loaded, presets_dir, preview_cache, node_type, settings, halved
):
    wide = torch.from_numpy(np.random.default_rng(3).random((1, 32, 2048, 3), dtype=np.float32))
    mask = half_mask(wide)
    token, resolved, _ = run(loaded, node_type, settings, wide, mask)
    entry = preview_cache[token]
    assert entry["width"] == 2048 and entry["original"].shape[2] == 1024
    # The oracle: a run on the stored plane itself with the pixel settings halved by hand.
    _, _, expected = run(
        loaded, node_type, halved, entry["original"].float() / 255.0, entry["mask"][:, 0].float() / 255.0, None
    )
    status, body = post(loaded, token, {"node_type": node_type, "settings": resolved})
    assert status == 200, body
    assert np.array_equal(pixels(body), eight_bit(expected)[0].numpy())


def test_a_scaled_radius_below_its_range_is_not_clamped_back(loaded):
    core = loaded.core
    base = core.ensure_tensor_bchw(frame())
    settings = {"texture_radius": 0.8, "texture_strength": 1.0}
    luma_only = core.normalize_settings(settings, "texture")["mode_color"] == "Luma"

    def at(radius):
        return core.clamp01(core._texture(base, radius, 1.0, luma_only))

    got = core.apply_settings_for_type(base, settings, "texture", 0, 0.25)
    assert torch.equal(got, at(0.2))
    assert not torch.equal(got, at(0.3))


def test_the_entry_keeps_the_node_type(loaded, presets_dir, preview_cache):
    token, _, _ = run(loaded, "texture", {}, frame())
    assert preview_cache[token]["node_type"] == "texture"


@pytest.fixture
def token(loaded, presets_dir, preview_cache):
    return run(loaded, "clarity", {}, frame())[0]


GOOD = {"node_type": "clarity", "settings": {}}


@pytest.mark.parametrize(
    "status, body",
    [
        (200, GOOD),
        (404, {"node_type": "nothing", "settings": {}}),
        (404, {"settings": {}}),
        (404, {"node_type": ["clarity"], "settings": {}}),
        (409, {"node_type": "texture", "settings": {}}),
        (400, {"node_type": "clarity"}),
        (400, {"node_type": "clarity", "settings": [1]}),
        (400, [1, 2]),
        (413, {"node_type": "clarity", "settings": {"filler": "x" * 70_000}}),
    ],
)
def test_the_route_answers_each_request_with_its_status(loaded, token, status, body):
    assert post(loaded, token, body)[0] == status


def test_a_token_that_holds_nothing_is_not_found(loaded, preview_cache):
    for token in ("A" * 22, "short"):
        assert post(loaded, token, GOOD)[0] == 404
    assert post(loaded, "A" * 22, None, data=b"not json")[0] == 404


def test_a_failed_render_is_a_500_and_frees_its_slot(loaded, token, monkeypatch):
    def fail(*_):
        raise RuntimeError("secret detail")

    real = loaded.core._render_preview_png
    monkeypatch.setattr(loaded.core, "_render_preview_png", fail)
    for _ in range(loaded.core.RENDER_WORKERS + 1):
        status, body = post(loaded, token, GOOD)
        assert status == 500 and b"secret detail" not in body
    monkeypatch.setattr(loaded.core, "_render_preview_png", real)
    assert post(loaded, token, GOOD)[0] == 200


class Held:
    """A render stand-in that stays in its thread until released."""

    def __init__(self):
        self.entered = threading.Semaphore(0)
        self.release = threading.Event()

    def __call__(self, *_) -> bytes:
        self.entered.release()
        assert self.release.wait(30)
        return b"done"

    async def running(self):
        assert await asyncio.to_thread(self.entered.acquire, True, 30)


def test_two_renders_at_most_and_neither_holds_up_the_server(loaded, token, monkeypatch):
    held = Held()
    monkeypatch.setattr(loaded.core, "_render_preview_png", held)

    async def scenario(client):
        def render():
            return client.post(f"{BASE}/render/{token}", json=GOOD)

        first = [asyncio.create_task(render()) for _ in range(2)]
        try:
            for _ in first:
                await held.running()
            third = (await render()).status
            # Both renders are still blocked, and another request is answered: the event loop is free.
            other = (await client.get(f"{BASE}/preview/{token}/status")).status
        finally:
            held.release.set()
        done = [response.status for response in await asyncio.gather(*first)]
        return third, other, done, (await render()).status

    assert serve(loaded, scenario) == (429, 200, [200, 200], 200)


def test_a_dropped_request_keeps_its_slot_until_the_render_ends(loaded, token, monkeypatch):
    held = Held()
    monkeypatch.setattr(loaded.core, "_render_preview_png", held)
    slots = loaded.core._RENDER_SLOTS

    async def scenario():
        task = asyncio.create_task(loaded.core._render_preview({}, {}, "clarity"))
        try:
            await held.running()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            taken = [slots.acquire(blocking=False), slots.acquire(blocking=False)]
            slots.release()
        finally:
            held.release.set()
        # Both are free once the thread has ended.
        freed = [await asyncio.to_thread(slots.acquire, True, 30) for _ in range(2)]
        for _ in freed:
            slots.release()
        return taken, freed

    assert asyncio.run(scenario()) == ([True, False], [True, True])
