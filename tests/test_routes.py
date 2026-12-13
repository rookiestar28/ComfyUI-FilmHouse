"""Every HTTP route, through an aiohttp test client, with presets in a temporary directory."""

from __future__ import annotations

import asyncio
import io

import fixtures
import golden_cases
import numpy as np
import pytest
import torch
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

BASE = "/orion4d_fxmax"


def call(loaded, scenario):
    async def run():
        app = web.Application()
        app.add_routes(loaded.routes)
        async with TestClient(TestServer(app)) as client:
            return await scenario(client)

    return asyncio.run(run())


def test_route_table_is_complete(loaded):
    registered = {(route.method, route.path) for route in loaded.routes}
    assert registered == {
        ("GET", f"{BASE}/image/{{node_id}}"),
        ("GET", f"{BASE}/status/{{node_id}}"),
        ("GET", f"{BASE}/presets/{{node_type}}"),
        ("GET", f"{BASE}/presets"),
        ("GET", f"{BASE}/preset/{{node_type}}/{{preset_name}}"),
        ("GET", f"{BASE}/preset/{{preset_name}}"),
        ("POST", f"{BASE}/preset/{{node_type}}/{{preset_name}}"),
        ("POST", f"{BASE}/preset/{{preset_name}}"),
        ("DELETE", f"{BASE}/preset/{{node_type}}/{{preset_name}}"),
        ("DELETE", f"{BASE}/preset/{{preset_name}}"),
    }


def test_route_registration_is_idempotent(loaded):
    before = len(loaded.routes)
    loaded.package.register_preview_routes()
    assert len(loaded.routes) == before


def test_preset_lifecycle_per_type(loaded, presets_dir):
    async def scenario(client):
        listing = await (await client.get(f"{BASE}/presets/clarity")).json()
        assert listing["node_type"] == "clarity"
        assert listing["folder"] == "Sharpness_Clarity"
        assert listing["presets"] == ["Natural Clarity", "Soft Portrait Clarity", "Strong Local Contrast"]
        assert listing["defaults"]["clarity_strength"] == 0.35

        url = f"{BASE}/preset/clarity/Mine"
        saved = await (await client.post(url, json={"settings": {"clarity_strength": 9}})).json()
        assert saved["ok"] and saved["name"] == "Mine" and "Mine" in saved["presets"]
        assert saved["settings"]["clarity_strength"] == 1.0
        fetched = await (await client.get(url)).json()
        assert fetched["settings"] == saved["settings"]
        deleted = await (await client.delete(url)).json()
        assert deleted["ok"] and "Mine" not in deleted["presets"]

    call(loaded, scenario)
    assert not (presets_dir / "Sharpness_Clarity" / "Mine.json").exists()


def test_preset_lifecycle_default_type(loaded, presets_dir):
    async def scenario(client):
        listing = await (await client.get(f"{BASE}/presets")).json()
        assert listing["node_type"] == "sharpnessmax" and "Soft Portrait" in listing["presets"]
        url = f"{BASE}/preset/Mine"
        saved = await (await client.post(url, json={"sharpen_amount": 2.0})).json()
        assert saved["settings"]["sharpen_amount"] == 2.0
        assert (await (await client.get(url)).json())["node_type"] == "sharpnessmax"
        assert "Mine" not in (await (await client.delete(url)).json())["presets"]

    call(loaded, scenario)


def test_save_with_invalid_body_stores_defaults(loaded, presets_dir):
    async def scenario(client):
        response = await client.post(f"{BASE}/preset/texture/Broken", data=b"{not json")
        assert response.status == 200
        return (await response.json())["settings"]

    assert call(loaded, scenario) == loaded.core.normalize_settings({}, "texture")


def test_unknown_node_type_is_treated_as_sharpnessmax(loaded, presets_dir):
    async def scenario(client):
        return await (await client.get(f"{BASE}/presets/nonsense")).json()

    assert call(loaded, scenario)["node_type"] == "sharpnessmax"


def test_preset_names_stay_inside_the_preset_folder(loaded, presets_dir, tmp_path):
    async def scenario(client):
        response = await client.post(f"{BASE}/preset/clarity/..%5C..%5Cevil", json={})
        return await response.json()

    name = call(loaded, scenario)["name"]
    assert (presets_dir / "Sharpness_Clarity" / f"{name}.json").is_file()
    assert {path.parent for path in tmp_path.rglob("*evil*")} == {presets_dir / "Sharpness_Clarity"}


def test_deleting_every_preset_restores_one_default(loaded, presets_dir):
    async def scenario(client):
        for name in ("Natural Clarity", "Soft Portrait Clarity", "Strong Local Contrast"):
            result = await (await client.delete(f"{BASE}/preset/clarity/{name}")).json()
        return result

    assert call(loaded, scenario)["presets"]


@pytest.mark.parametrize("kind", ["original", "processed", "mask", "bogus"])
def test_preview_image(loaded, presets_dir, preview_cache, kind):
    node = loaded.node_class("clarity")()
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    node.apply(fixtures.tensor("rgb_basic"), preset, payload, mask=fixtures.tensor("mask_soft"), unique_id="7")

    async def scenario(client):
        response = await client.get(f"{BASE}/image/7?kind={kind}")
        assert response.status == 200 and response.content_type == "image/png"
        return await response.read()

    image = Image.open(io.BytesIO(call(loaded, scenario)))
    assert image.size == (96, 64)
    assert image.mode == ("L" if kind == "mask" else "RGB")


def test_preview_missing(loaded, preview_cache):
    async def scenario(client):
        missing = await client.get(f"{BASE}/image/404")
        status = await (await client.get(f"{BASE}/status/404")).json()
        return missing.status, status

    status_code, status = call(loaded, scenario)
    assert status_code == 404
    assert status == {"node_id": "404", "available": []}


def test_preview_status_without_mask(loaded, presets_dir, preview_cache):
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    loaded.node_class("clarity")().apply(fixtures.tensor("rgb_basic"), preset, payload, unique_id="3")

    async def scenario(client):
        mask = await client.get(f"{BASE}/image/3?kind=mask")
        return mask.status, await (await client.get(f"{BASE}/status/3")).json()

    status_code, status = call(loaded, scenario)
    assert status_code == 404 and status["available"] == ["original", "processed"]


def test_preview_cache_keeps_at_most_eight_entries(loaded, presets_dir, preview_cache):
    node = loaded.node_class("texture")()
    preset, payload = golden_cases.node_inputs(loaded, "texture", {})
    for index in range(10):
        node.apply(fixtures.tensor("rgb_basic"), preset, payload, unique_id=str(index))
    assert list(preview_cache) == [str(index) for index in range(2, 10)]


def test_preview_cache_keeps_frame_zero_of_a_batch(loaded, presets_dir, preview_cache, monkeypatch):
    # The cap holds one stored frame of this fixture and not a batch of eight, like a video run.
    monkeypatch.setattr(loaded.core, "PREVIEW_CACHE_MAX_BYTES", 200_000)
    frames = torch.cat([fixtures.tensor("rgb_basic") * (1.0 - index / 10) for index in range(8)])
    masks = torch.cat([fixtures.tensor("mask_soft") * (1.0 - index / 10) for index in range(8)])
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    out, _ = loaded.node_class("clarity")().apply(frames, preset, payload, mask=masks, unique_id="9")

    entry = preview_cache["9"]
    assert {kind: value.shape[0] for kind, value in entry.items()} == {"original": 1, "processed": 1, "mask": 1}
    assert torch.equal(entry["original"][0], frames[0])
    assert torch.equal(entry["processed"][0], out[0].cpu())
    for value in entry.values():  # a view would keep the whole batch alive, uncounted by the cap
        assert value.untyped_storage().nbytes() == value.element_size() * value.nelement()

    async def scenario(client):
        response = await client.get(f"{BASE}/image/9?kind=original")
        assert response.status == 200
        return await response.read()

    pixels = np.asarray(Image.open(io.BytesIO(call(loaded, scenario))), dtype=np.float32) / 255.0
    assert np.abs(pixels - frames[0].numpy()).max() <= 1.0 / 255.0


def test_one_full_size_preview_entry_fits_the_cap(loaded):
    largest = 1024 * 1024 * 4 * (4 + 4 + 1)  # RGBA original and processed, one mask, float32
    assert loaded.core.PREVIEW_CACHE_MAX_ITEMS * largest < loaded.core.PREVIEW_CACHE_MAX_BYTES
