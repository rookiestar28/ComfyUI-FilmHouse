"""Every HTTP route, through an aiohttp test client, with presets in a temporary directory."""

from __future__ import annotations

import asyncio
import io
import json

import fixtures
import golden_cases
import numpy as np
import pytest
import torch
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

BASE = "/filmhouse"


def call(loaded, scenario):
    async def run():
        app = web.Application()
        app.add_routes(loaded.routes)
        async with TestClient(TestServer(app)) as client:
            return await scenario(client)

    return asyncio.run(run())


def test_the_schema_route_sends_the_schema(loaded):
    async def scenario(client):
        response = await client.get(f"{BASE}/schema")
        return response.status, await response.json()

    status, body = call(loaded, scenario)
    assert status == 200
    assert body == json.loads(json.dumps(loaded.schema.payload()))


def test_route_table_is_complete(loaded):
    registered = {(route.method, route.path) for route in loaded.routes}
    assert registered == {
        ("GET", f"{BASE}/preview/{{token}}"),
        ("GET", f"{BASE}/preview/{{token}}/status"),
        ("POST", f"{BASE}/render/{{token}}"),
        ("GET", f"{BASE}/schema"),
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
        assert listing["node_type"] == "sharpness" and "Soft Portrait" in listing["presets"]
        url = f"{BASE}/preset/Mine"
        saved = await (await client.post(url, json={"sharpen_amount": 2.0})).json()
        assert saved["settings"]["sharpen_amount"] == 2.0
        assert (await (await client.get(url)).json())["node_type"] == "sharpness"
        assert "Mine" not in (await (await client.delete(url)).json())["presets"]

    call(loaded, scenario)


@pytest.mark.parametrize("body", [b"{not json", b"[1, 2]", b'"text"', b'{"settings": 5}', b""])
def test_save_refuses_a_body_that_is_not_an_object(loaded, presets_dir, body):
    async def scenario(client):
        await client.post(f"{BASE}/preset/texture/Kept", json={"settings": {"mask_opacity": 0.5}})
        response = await client.post(f"{BASE}/preset/texture/Kept", data=body)
        return response.status, await (await client.get(f"{BASE}/preset/texture/Kept")).json()

    status, kept = call(loaded, scenario)
    assert status == 400
    assert kept["settings"]["mask_opacity"] == 0.5


def test_unknown_node_type_is_treated_as_sharpness(loaded, presets_dir):
    async def scenario(client):
        return await (await client.get(f"{BASE}/presets/nonsense")).json()

    assert call(loaded, scenario)["node_type"] == "sharpness"


def test_preset_names_stay_inside_the_preset_folder(loaded, presets_dir, tmp_path):
    async def scenario(client):
        response = await client.post(f"{BASE}/preset/clarity/..%5C..%5Cevil", json={})
        return await response.json()

    name = call(loaded, scenario)["name"]
    assert (presets_dir / "Sharpness_Clarity" / f"{name}.json").is_file()
    assert {path.parent for path in tmp_path.rglob("*evil*")} == {presets_dir / "Sharpness_Clarity"}


def test_a_bundled_preset_cannot_be_deleted(loaded, presets_dir):
    async def scenario(client):
        response = await client.delete(f"{BASE}/preset/clarity/Natural Clarity")
        return response.status, await response.json(), await (await client.get(f"{BASE}/presets/clarity")).json()

    status, refused, listing = call(loaded, scenario)
    assert status == 409 and "built-in" in refused["error"]
    assert listing["presets"] == ["Natural Clarity", "Soft Portrait Clarity", "Strong Local Contrast"]
    assert (presets_dir.parents[3] / "package_presets" / "Sharpness_Clarity" / "Natural Clarity.json").is_file()


@pytest.mark.parametrize("kind", ["original", "processed", "mask", "bogus"])
def test_preview_image(loaded, presets_dir, preview_cache, kind):
    node = loaded.node_class("clarity")()
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    token = node.apply(fixtures.tensor("rgb_basic"), preset, payload, mask=fixtures.tensor("mask_soft"), unique_id="7")[
        "ui"
    ]["filmhouse_preview"][0]["token"]

    async def scenario(client):
        response = await client.get(f"{BASE}/preview/{token}?kind={kind}")
        assert response.status == 200 and response.content_type == "image/png"
        return await response.read()

    image = Image.open(io.BytesIO(call(loaded, scenario)))
    assert image.size == (96, 64)
    assert image.mode == ("L" if kind == "mask" else "RGB")


def test_preview_missing(loaded, preview_cache):
    async def scenario(client):
        missing = await client.get(f"{BASE}/preview/{'A' * 22}")
        status = await client.get(f"{BASE}/preview/{'A' * 22}/status")
        return missing.status, status.status

    assert call(loaded, scenario) == (404, 404)


def test_the_per_node_addresses_are_not_registered(loaded, presets_dir, preview_cache):
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    loaded.node_class("clarity")().apply(fixtures.tensor("rgb_basic"), preset, payload, unique_id="7")

    async def scenario(client):
        return [(await client.get(f"{BASE}/{path}")).status for path in ("image/7", "image/7?kind=mask", "status/7")]

    assert call(loaded, scenario) == [404, 404, 404]


def test_preview_status_without_mask(loaded, presets_dir, preview_cache):
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    result = loaded.node_class("clarity")().apply(fixtures.tensor("rgb_basic"), preset, payload, unique_id="3")
    token = result["ui"]["filmhouse_preview"][0]["token"]

    async def scenario(client):
        mask = await client.get(f"{BASE}/preview/{token}?kind=mask")
        return mask.status, await (await client.get(f"{BASE}/preview/{token}/status")).json()

    status_code, status = call(loaded, scenario)
    assert status_code == 404 and status["available"] == ["original", "processed"]


def test_preview_cache_keeps_at_most_32_entries(loaded, presets_dir, preview_cache):
    node = loaded.node_class("texture")()
    preset, payload = golden_cases.node_inputs(loaded, "texture", {})
    for index in range(40):
        node.apply(fixtures.tensor("rgb_basic"), preset, payload, unique_id=str(index))
    assert [entry["node_id"] for entry in preview_cache.values()] == [str(index) for index in range(8, 40)]


def test_preview_cache_keeps_frame_zero_of_a_batch(loaded, presets_dir, preview_cache, monkeypatch):
    # The cap holds one stored frame of this fixture and not a batch of eight, like a video run.
    monkeypatch.setattr(loaded.core, "PREVIEW_CACHE_MAX_BYTES", 200_000)
    frames = torch.cat([fixtures.tensor("rgb_basic") * (1.0 - index / 10) for index in range(8)])
    masks = torch.cat([fixtures.tensor("mask_soft") * (1.0 - index / 10) for index in range(8)])
    preset, payload = golden_cases.node_inputs(loaded, "clarity", {})
    response = loaded.node_class("clarity")().apply(frames, preset, payload, mask=masks, unique_id="9")
    out, _ = response["result"]
    token = response["ui"]["filmhouse_preview"][0]["token"]

    (entry,) = preview_cache.values()
    planes = {kind: entry[kind] for kind in loaded.core.PREVIEW_KINDS}
    assert {kind: (value.shape[0], value.dtype) for kind, value in planes.items()} == {
        kind: (1, torch.uint8) for kind in planes
    }
    assert torch.equal(entry["original"][0], (frames[0] * 255.0 + 0.5).to(torch.uint8))
    assert torch.equal(entry["processed"][0], (out[0] * 255.0 + 0.5).to(torch.uint8))
    for value in planes.values():  # a view would keep the whole batch alive, uncounted by the cap
        assert value.untyped_storage().nbytes() == value.element_size() * value.nelement()

    async def scenario(client):
        response = await client.get(f"{BASE}/preview/{token}?kind=original")
        assert response.status == 200
        return await response.read()

    pixels = np.asarray(Image.open(io.BytesIO(call(loaded, scenario))), dtype=np.float32) / 255.0
    assert np.abs(pixels - frames[0].numpy()).max() <= 1.0 / 255.0


def test_full_size_entries_stay_within_the_byte_cap(loaded, preview_cache):
    image = torch.zeros((1, 1024, 1024, 3))
    loaded.core._store_preview("1", image, image, torch.zeros((1, 1, 1024, 1024)))
    one = 1024 * 1024 * (3 + 3 + 1)  # 8-bit RGB original and processed, one mask
    assert loaded.core._cache_nbytes() == one
    for index in range(2, 24):
        loaded.core._store_preview(str(index), image, image, torch.zeros((1, 1, 1024, 1024)))
    assert loaded.core._cache_nbytes() <= loaded.core.PREVIEW_CACHE_MAX_BYTES == 128 * 1024 * 1024
    assert len(preview_cache) == loaded.core.PREVIEW_CACHE_MAX_BYTES // one
