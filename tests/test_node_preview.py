"""M2-01: every execution stores its preview under its own token."""

from __future__ import annotations

import asyncio
import io
import json
import re

import fixtures
import golden_cases
import numpy as np
import torch
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

BASE = "/orion4d_fxmax"
TOKEN = re.compile(r"[A-Za-z0-9_-]{22}")


def run(loaded, image, unique_id="5", mask=None) -> dict:
    node = loaded.node_class("clarity")()
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    return node.apply(image, preset, payload, mask=mask, unique_id=unique_id)


def token_of(response: dict) -> str:
    ((entry,),) = response["ui"].values()
    return entry["token"]


def fetch(loaded, *paths):
    """(status, body) of each path, in order."""

    async def session():
        app = web.Application()
        app.add_routes(loaded.routes)
        async with TestClient(TestServer(app)) as client:
            answers = []
            for path in paths:
                response = await client.get(f"{BASE}/{path}")
                answers.append((response.status, await response.read()))
            return answers

    return asyncio.run(session())


def pixels(body: bytes) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(body)))


def eight_bit(image: torch.Tensor) -> np.ndarray:
    return (image[0] * 255.0 + 0.5).to(torch.uint8).numpy()


def test_apply_returns_a_fresh_128_bit_token_with_its_result(loaded, presets_dir, preview_cache, monkeypatch):
    sizes = []
    urlsafe = loaded.core.secrets.token_urlsafe
    monkeypatch.setattr(loaded.core.secrets, "token_urlsafe", lambda size: sizes.append(size) or urlsafe(size))
    image = fixtures.tensor("rgb_basic")
    first, second = run(loaded, image), run(loaded, image)
    assert set(first) == {"ui", "result"} and list(first["ui"]) == ["orion4d_fxmax_preview"]
    assert len(first["result"]) == 2 and first["result"][0].shape == image.shape
    assert TOKEN.fullmatch(token_of(first)) and token_of(first) != token_of(second)
    assert sizes == [16, 16]


def test_without_a_node_id_nothing_is_stored(loaded, presets_dir, preview_cache):
    response = run(loaded, fixtures.tensor("rgb_basic"), unique_id=None)
    assert response["ui"] == {} and not preview_cache and not loaded.core._NODE_INDEX


def test_two_runs_of_one_node_id_keep_their_own_previews(loaded, presets_dir, preview_cache):
    one = fixtures.tensor("rgb_basic")
    two = 1.0 - one
    first = token_of(run(loaded, one))
    second = token_of(run(loaded, two, mask=fixtures.tensor("mask_soft")))
    answers = fetch(
        loaded,
        f"preview/{first}?kind=original",
        f"preview/{second}?kind=original",
        "image/5?kind=original",
        f"preview/{first}/status",
        f"preview/{second}/status",
        f"preview/{first}?kind=mask",
        f"preview/{second}?kind=mask",
        f"preview/{first}?kind=node_id",
    )
    assert [status for status, _ in answers] == [200, 200, 200, 200, 200, 404, 200, 200]
    assert np.array_equal(pixels(answers[0][1]), eight_bit(one))
    assert np.array_equal(pixels(answers[1][1]), eight_bit(two))
    assert answers[2][1] == answers[1][1], "the deprecated node-id route shows the latest run"
    assert (
        answers[3][1] == b'{"available": ["original", "processed"], "width": 96, "height": 64, "full_resolution": true}'
    )
    assert (
        answers[4][1]
        == b'{"available": ["mask", "original", "processed"], "width": 96, "height": 64, "full_resolution": true}'
    )
    assert answers[7][1] == answers[0][1], "an unknown kind reads the original"


def test_the_node_id_routes_answer_for_a_node_that_never_ran_here(loaded, presets_dir, preview_cache):
    """M2-08: why the APP never calls the node-id routes.

    A node id is not unique across workflows. Workflow A runs its node 5; workflow B, with a node 5 that has not run,
    is asked for by id and gets A's frame. Only the token tells the two runs apart, so the APP reads a node's cache by
    its own run's token and shows "not run yet" without one. These routes stay for scripts (the removal is M6-02).
    """
    a_input = fixtures.tensor("rgb_basic")
    b_input = 1.0 - a_input
    token_a = token_of(run(loaded, a_input))  # workflow A, node 5
    before = fetch(loaded, "image/5?kind=original", "status/5")  # workflow B's node 5 has not run
    assert [status for status, _ in before] == [200, 200]
    assert np.array_equal(pixels(before[0][1]), eight_bit(a_input)), "by id, the unrun node gets A's frame"
    token_b = token_of(run(loaded, b_input))  # workflow B runs its node 5: same id, its own token
    assert token_b != token_a
    answers = fetch(
        loaded, "image/5?kind=original", f"preview/{token_a}?kind=original", f"preview/{token_b}?kind=original"
    )
    assert np.array_equal(pixels(answers[0][1]), eight_bit(b_input)), "by id, the latest run wins"
    assert np.array_equal(pixels(answers[1][1]), eight_bit(a_input)), "A's token still reads A's frame"
    assert np.array_equal(pixels(answers[2][1]), eight_bit(b_input)), "B's token reads B's frame"


def test_unknown_and_malformed_tokens_are_not_found(loaded, presets_dir, preview_cache):
    token = token_of(run(loaded, fixtures.tensor("rgb_basic")))
    bad = ["A" * 22, "short", token + "a", token[:-1] + ".", "5"]
    paths = [f"preview/{value}{suffix}" for value in bad for suffix in ("?kind=original", "/status")]
    for status, body in fetch(loaded, *paths):
        assert status == 404 and token.encode() not in body


def test_trimming_keeps_the_node_index_consistent(loaded, presets_dir, preview_cache, monkeypatch):
    monkeypatch.setattr(loaded.core, "PREVIEW_CACHE_MAX_ITEMS", 3)
    image = fixtures.tensor("rgb_basic")
    tokens = [token_of(run(loaded, image, unique_id=node_id)) for node_id in ("a", "b", "a", "c", "d")]
    assert list(preview_cache) == tokens[2:]
    assert loaded.core._NODE_INDEX == {"a": tokens[2], "c": tokens[3], "d": tokens[4]}
    assert [status for status, _ in fetch(loaded, "image/b", f"preview/{tokens[0]}", "image/a")] == [404, 404, 200]


def test_the_cache_stores_rounded_downscaled_bytes(loaded, preview_cache):
    image = torch.full((1, 1000, 2000, 3), 0.501)  # 255x = 127.8: rounds to 128, truncates to 127
    loaded.core._store_preview("1", image, image, torch.full((1, 1, 1000, 2000), 0.999))
    (entry,) = preview_cache.values()
    assert entry["original"].shape == (1, 512, 1024, 3) and entry["mask"].shape == (1, 1, 512, 1024)
    assert entry["original"].unique().tolist() == [128] and entry["mask"].unique().tolist() == [255]


def test_the_cached_mask_is_the_input_mask(loaded, presets_dir, preview_cache):
    """The APP inverts and blurs itself: a prepared mask in the cache was inverted twice by it."""
    mask = fixtures.tensor("mask_soft")
    preset, payload = golden_cases.node_inputs(
        loaded, "clarity", {"invert_mask": "Yes", "mask_blur": 4.0, "mask_opacity": 0.5}
    )
    node = loaded.node_class("clarity")()
    used = node.apply(fixtures.tensor("rgb_basic"), preset, payload, mask=mask, unique_id="5")["result"][1]
    (entry,) = preview_cache.values()
    assert torch.equal(entry["mask"][0, 0], (mask[0] * 255.0 + 0.5).to(torch.uint8))
    assert not torch.allclose(used[0], mask[0]), "the MASK output is still the prepared mask"


def test_both_status_routes_give_the_size_before_downscaling(loaded, presets_dir, preview_cache):
    image = torch.full((1, 700, 1400, 3), 0.5)
    token = token_of(run(loaded, image))
    for _, body in fetch(loaded, f"preview/{token}/status", "status/5"):
        status = json.loads(body)
        assert (status["width"], status["height"]) == (1400, 700)
    (entry,) = preview_cache.values()
    assert entry["original"].shape == (1, 512, 1024, 3)
