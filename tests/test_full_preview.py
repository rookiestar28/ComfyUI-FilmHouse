"""M5-02: the full-resolution frame, its caps, and the region routes."""

from __future__ import annotations

import asyncio
import json
import re
import threading

import golden_cases
import numpy as np
import pytest
import torch
from harness import REPO_ROOT
from test_render_route import BASE, eight_bit, pixels, run, serve

W, H = 1536, 864
REGION = {"x": 201, "y": 97, "w": 645, "h": 483}
MASKED = {"invert_mask": "Yes", "mask_blur": 7.0, "mask_opacity": 0.8}
GRAIN = {
    "grain_amount": 0.4,
    "grain_size": 2.5,
    "halation_strength": 0.6,
    "lens_distortion": 0.1,
    "vignette": 0.4,
    "chromatic_aberration": 3.0,
    "seed": 7,
}
GONE = b"Full resolution no longer stored"


def picture(width=W, height=H, seed=261214) -> torch.Tensor:
    """A frame of 8-bit values, which the store holds without loss."""
    values = np.random.default_rng(seed).integers(0, 256, (1, height, width, 3), dtype=np.uint8)
    return torch.from_numpy(values).float() / 255.0


def soft_mask(width=W, height=H) -> torch.Tensor:
    return (torch.linspace(0, 1, width).repeat(1, height, 1) * 255.0).round() / 255.0


def store(loaded, image, unique_id="1", mask=None, node_type="clarity") -> str:
    """The token of a stored run, without running a node."""
    return loaded.core._store_preview(unique_id, image, image, mask, node_type)


def post(loaded, token, region, settings=None, node_type="clarity"):
    body = {"node_type": node_type, "settings": settings or {}, "region": region}

    async def scenario(client):
        response = await client.post(f"{BASE}/render/{token}", json=body)
        return response.status, await response.read()

    return serve(loaded, scenario)


def get(loaded, path):
    async def scenario(client):
        response = await client.get(f"{BASE}/{path}")
        return response.status, await response.read()

    return serve(loaded, scenario)


def crop(array: np.ndarray, region: dict) -> np.ndarray:
    x, y, w, h = (region[key] for key in "xywh")
    return array[y : y + h, x : x + w]


def strongest_settings(loaded, node_type: str) -> dict:
    defaults = loaded.core.normalize_settings({}, node_type)

    def changed(case):
        settings = loaded.core.normalize_settings(case.settings, node_type)
        return sum(1 for key, value in settings.items() if value != defaults[key])

    cases = [case for case in golden_cases.cases_for(loaded, node_type) if case.settings]
    return dict(max(cases, key=changed).settings, **MASKED)


IDENTITY_CASES = [(node_type, None) for node_type in golden_cases.NODE_TYPES] + [
    ("color_fx_film_grain", engine) for engine in ("Legacy", "Fast")
]


@pytest.mark.parametrize("node_type, grain_engine", IDENTITY_CASES)
def test_a_region_is_the_nodes_output_cropped(loaded, presets_dir, preview_cache, node_type, grain_engine):
    settings = strongest_settings(loaded, node_type)
    if grain_engine:
        settings.update(GRAIN, grain_engine=grain_engine)
    image = picture()
    token, resolved, rendered = run(loaded, node_type, settings, image, soft_mask())
    expected = eight_bit(rendered[0]).numpy()
    assert not np.array_equal(expected, eight_bit(image[0]).numpy()), "the case changes the frame"
    status, body = post(loaded, token, REGION, resolved, node_type)
    assert status == 200, body
    assert np.array_equal(pixels(body), crop(expected, REGION))


def test_the_originals_region_is_the_stored_frame_cropped(loaded, preview_cache):
    image = picture()
    token = store(loaded, image)
    status, body = get(loaded, f"preview/{token}?kind=original&region=201,97,645,483")
    assert status == 200, body
    assert np.array_equal(pixels(body), crop(eight_bit(image[0]).numpy(), REGION))
    # Without a region the route answers as before: the preview plane.
    assert pixels(get(loaded, f"preview/{token}?kind=original")[1]).shape == (576, 1024, 3)


@pytest.mark.parametrize(
    "region",
    [
        None,
        [0, 0, 1, 1],
        "0,0,1,1",
        {},
        {"x": 0, "y": 0, "w": 1},
        {"x": 0, "y": 0, "w": 1, "h": 1, "z": 1},
        {"x": 0.0, "y": 0, "w": 1, "h": 1},
        {"x": 0, "y": 0, "w": True, "h": 1},
        {"x": 0, "y": 0, "w": "1", "h": 1},
        {"x": -1, "y": 0, "w": 1, "h": 1},
        {"x": 0, "y": -1, "w": 1, "h": 1},
        {"x": 0, "y": 0, "w": 0, "h": 1},
        {"x": 0, "y": 0, "w": 1, "h": 0},
        {"x": W, "y": 0, "w": 1, "h": 1},
        {"x": 1, "y": 0, "w": W, "h": 1},
        {"x": 0, "y": 1, "w": 1, "h": H},
    ],
)
def test_a_region_that_is_not_inside_the_frame_is_refused(loaded, preview_cache, region):
    token = store(loaded, picture())
    assert post(loaded, token, region)[0] == 400


@pytest.mark.parametrize(
    "query",
    [
        "kind=original&region=",
        "kind=original&region=1,2,3",
        "kind=original&region=a,b,c,d",
        "kind=original&region=-1,0,1,1",
        "kind=original&region=0,0,0,1",
        "kind=original&region=0,0,1,1,1",
        f"kind=original&region=1,0,{W},1",
        "kind=processed&region=0,0,1,1",
        "kind=mask&region=0,0,1,1",
    ],
)
def test_the_originals_region_is_validated_alike(loaded, preview_cache, query):
    token = store(loaded, picture(), mask=soft_mask().unsqueeze(1))
    assert get(loaded, f"preview/{token}?{query}")[0] == 400


def test_a_region_over_the_area_cap_is_too_large(loaded, preview_cache, monkeypatch):
    token = store(loaded, picture())
    monkeypatch.setattr(loaded.core, "PREVIEW_REGION_MAX_AREA", 100)
    assert post(loaded, token, {"x": 0, "y": 0, "w": 10, "h": 10})[0] == 200
    assert post(loaded, token, {"x": 0, "y": 0, "w": 11, "h": 10})[0] == 413
    assert get(loaded, f"preview/{token}?kind=original&region=0,0,11,10")[0] == 413


def test_the_token_and_the_node_type_are_checked_before_the_region(loaded, preview_cache):
    token = store(loaded, picture())
    assert post(loaded, "A" * 22, None)[0] == 404
    assert post(loaded, token, None, node_type="nothing")[0] == 404
    assert post(loaded, token, None, node_type="texture")[0] == 409
    assert get(loaded, f"preview/{'A' * 22}?kind=original&region=x")[0] == 404


def test_a_frame_that_was_dropped_is_named_as_no_longer_stored(loaded, preview_cache, monkeypatch):
    monkeypatch.setattr(loaded.core, "PREVIEW_FULL_MAX_ITEMS", 1)
    first, second = store(loaded, picture()), store(loaded, picture(), "2")
    assert list(loaded.core._FULL_FRAMES) == [second]
    for status, body in (post(loaded, first, REGION), get(loaded, f"preview/{first}?kind=original&region=0,0,1,1")):
        assert status == 404 and GONE in body and b"Run again" not in body
    assert json.loads(get(loaded, f"preview/{first}/status")[1])["full_resolution"] is False
    assert json.loads(get(loaded, f"preview/{second}/status")[1])["full_resolution"] is True
    assert get(loaded, f"preview/{first}?kind=original")[0] == 200


def test_a_token_takes_its_frame_and_renders_with_it(loaded, preview_cache, monkeypatch):
    monkeypatch.setattr(loaded.core, "PREVIEW_CACHE_MAX_ITEMS", 1)
    first = store(loaded, picture())
    assert post(loaded, first, REGION)[0] == 200
    assert [token for token, _ in loaded.core._FULL_RENDERS] == [first]
    second = store(loaded, picture())
    assert list(loaded.core._FULL_FRAMES) == [second] and not loaded.core._FULL_RENDERS
    assert post(loaded, first, REGION)[0] == 404


def test_a_frame_over_the_pixel_cap_is_not_stored(loaded, preview_cache, monkeypatch):
    monkeypatch.setattr(loaded.core, "PREVIEW_FULL_MAX_PIXELS", W * H - 1)
    token = store(loaded, picture())
    assert not loaded.core._FULL_FRAMES
    status, body = post(loaded, token, REGION)
    assert status == 404 and b"Too large for full-resolution view" in body
    assert json.loads(get(loaded, f"preview/{token}/status")[1])["full_resolution"] is False


def test_a_small_source_is_served_from_its_preview_planes(loaded, preview_cache):
    image = picture(1024, 600)
    token = store(loaded, image)
    assert not loaded.core._FULL_FRAMES
    assert json.loads(get(loaded, f"preview/{token}/status")[1])["full_resolution"] is True
    region = {"x": 1000, "y": 500, "w": 24, "h": 100}
    status, body = get(loaded, f"preview/{token}?kind=original&region=1000,500,24,100")
    assert status == 200 and np.array_equal(pixels(body), crop(eight_bit(image[0]).numpy(), region))
    assert post(loaded, token, region)[0] == 200


def test_a_long_edge_over_the_preview_size_stores_the_frame(loaded, preview_cache):
    token = store(loaded, picture(100, 1025), mask=soft_mask(100, 1025).unsqueeze(1))
    frame = loaded.core._FULL_FRAMES[token]
    assert frame["original"].shape == (1, 1025, 100, 3) and frame["mask"].shape == (1, 1, 1025, 100)
    assert frame["original"].dtype == torch.uint8


def test_the_stored_frame_is_a_copy_of_frame_zero(loaded, preview_cache):
    batch = picture().repeat(3, 1, 1, 1)
    token = store(loaded, batch)
    kept = loaded.core._FULL_FRAMES[token]["original"]
    assert kept.shape == (1, H, W, 3) and kept.untyped_storage().nbytes() == H * W * 3


def test_two_renders_are_kept_and_the_same_settings_render_once(loaded, preview_cache, monkeypatch):
    calls = []
    real = loaded.core._render_effect
    monkeypatch.setattr(loaded.core, "_render_effect", lambda *args: (calls.append(1), real(*args))[1])
    token = store(loaded, picture())
    for region in (REGION, {"x": 0, "y": 0, "w": 32, "h": 32}):
        assert post(loaded, token, region, {"clarity_strength": 0.5})[0] == 200
    assert len(calls) == 1, "a pan crops the render again"
    for amount in (0.6, 0.7):
        assert post(loaded, token, REGION, {"clarity_strength": amount})[0] == 200
    assert len(calls) == 3 and len(loaded.core._FULL_RENDERS) == 2
    assert post(loaded, token, REGION, {"clarity_strength": 0.5})[0] == 200
    assert len(calls) == 4, "the oldest render was dropped"


def test_over_the_byte_cap_renders_go_first_and_the_new_frame_stays(loaded, preview_cache, monkeypatch):
    plane = W * H * 3
    monkeypatch.setattr(loaded.core, "PREVIEW_FULL_MAX_BYTES", 3 * plane)
    first = store(loaded, picture())
    assert post(loaded, first, REGION)[0] == 200
    second = store(loaded, picture(), "2")
    assert list(loaded.core._FULL_FRAMES) == [first, second] and len(loaded.core._FULL_RENDERS) == 1
    third = store(loaded, picture(), "3")
    assert list(loaded.core._FULL_FRAMES) == [first, second, third] and not loaded.core._FULL_RENDERS
    fourth = store(loaded, picture(), "4")
    assert list(loaded.core._FULL_FRAMES) == [second, third, fourth]
    monkeypatch.setattr(loaded.core, "PREVIEW_FULL_MAX_BYTES", 1)
    fifth = store(loaded, picture(), "5")
    assert list(loaded.core._FULL_FRAMES) == [fifth]


class Held:
    """A full render stand-in that stays in its thread until released."""

    def __init__(self):
        self.entered = threading.Semaphore(0)
        self.release = threading.Event()

    def __call__(self, *_) -> torch.Tensor:
        self.entered.release()
        assert self.release.wait(30)
        return torch.zeros((1, H, W, 3), dtype=torch.uint8)


def test_one_full_render_at_a_time(loaded, preview_cache, monkeypatch):
    token = store(loaded, picture())
    assert post(loaded, token, REGION, {"clarity_strength": 0.2})[0] == 200  # cached
    held = Held()
    monkeypatch.setattr(loaded.core, "_render_full", held)

    def body(amount, **extra):
        return {"node_type": "clarity", "settings": {"clarity_strength": amount}, **extra}

    async def scenario(client):
        async def send(payload):
            return (await client.post(f"{BASE}/render/{token}", json=payload)).status

        first = asyncio.create_task(send(body(0.5, region=REGION)))
        try:
            assert await asyncio.to_thread(held.entered.acquire, True, 30)
            second = await send(body(0.6, region=REGION))
            cached = await send(body(0.2, region=REGION))
            small = await send(body(0.6))  # the preview-size slots are their own
        finally:
            held.release.set()
        return second, cached, small, await first, await send(body(0.6, region=REGION))

    assert serve(loaded, scenario) == (429, 200, 200, 200, 200)


def test_a_render_that_outlives_its_token_is_not_kept(loaded, preview_cache):
    token = store(loaded, picture())
    frame = loaded.core._FULL_FRAMES[token]
    preview_cache.clear()
    settings = loaded.core.normalize_settings({}, "clarity")
    out = loaded.core._render_full(token, frame, (token, "digest"), settings, "clarity")
    assert out.shape == (1, H, W, 3) and not loaded.core._FULL_RENDERS


def test_the_app_and_the_server_hold_the_same_limits(loaded):
    web = (REPO_ROOT / "web" / "filmhouse_ui_core.js").read_text(encoding="utf-8")
    edge = re.search(r"export const PREVIEW_LONG_EDGE = (\d+);", web)
    area = re.search(r"export const REGION_MAX_AREA = (\d+) \* (\d+);", web)
    assert int(edge[1]) == loaded.core.PREVIEW_CACHE_MAX_LONG_EDGE
    assert int(area[1]) * int(area[2]) == loaded.core.PREVIEW_REGION_MAX_AREA
