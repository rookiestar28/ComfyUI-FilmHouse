"""M1-04: what VALIDATE_INPUTS accepts, what a render refuses, and what the APP's routes say."""

from __future__ import annotations

import asyncio
import inspect

import fixtures
import golden_cases
import harness
import pytest
import torch
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

BASE = "/filmhouse"
MISSING = "Gone Preset"
SETTINGS = {"clarity_strength": 0.8}


def embedded(node_type="clarity", preset=MISSING, settings=SETTINGS) -> str:
    return golden_cases.raw_settings(node_type, preset, settings)


def message(loaded, node_type="clarity", preset=MISSING) -> str:
    title = loaded.core.NODE_TITLES[node_type]
    return f"FilmHouse: preset '{preset}' was not found for {title}, and the workflow has no embedded settings for it."


@pytest.mark.parametrize("node_type", golden_cases.NODE_TYPES)
def test_the_signature_leaves_the_hosts_own_checks_on(loaded, node_type):
    # ComfyUI reads it: `input_types` turns off the link type check, `**kwargs` the range and list checks.
    spec = inspect.getfullargspec(loaded.node_class(node_type).VALIDATE_INPUTS)
    assert spec.args == ["cls", "preset", "raw_settings"]
    assert spec.varargs is None and spec.varkw is None and not spec.kwonlyargs


def test_an_existing_preset_is_valid(loaded, presets_dir):
    validate = loaded.node_class("clarity").VALIDATE_INPUTS
    assert validate(preset="Natural Clarity") is True
    assert validate(preset="Natural Clarity", raw_settings="not json") is True


def test_a_missing_preset_with_matching_embedded_settings_is_valid(loaded, presets_dir):
    validate = loaded.node_class("clarity").VALIDATE_INPUTS
    assert validate(preset=MISSING, raw_settings=embedded()) is True


@pytest.mark.parametrize(
    "raw",
    ["", "not json", "{}", embedded(settings={}), embedded(preset="Other"), embedded(node_type="texture")],
    ids=["empty", "not json", "empty object", "empty settings", "another preset", "another node type"],
)
def test_a_missing_preset_without_them_is_refused(loaded, presets_dir, raw):
    assert loaded.node_class("clarity").VALIDATE_INPUTS(preset=MISSING, raw_settings=raw) == message(loaded)
    with pytest.raises(ValueError) as error:
        loaded.node_class("clarity")().apply(fixtures.tensor("rgb_basic"), MISSING, raw)
    assert str(error.value) == message(loaded)


def test_a_linked_value_is_left_to_apply(loaded, presets_dir):
    validate = loaded.node_class("clarity").VALIDATE_INPUTS
    assert validate(preset=MISSING, raw_settings=None) is True
    assert validate(preset=None, raw_settings="") is True


def test_every_message_names_the_preset_and_the_apps_title(loaded, presets_dir):
    assert set(loaded.core.NODE_TITLES) == set(golden_cases.NODE_TYPES)
    pattern = harness.upstream_pattern()
    for node_type in golden_cases.NODE_TYPES:
        text = loaded.core.missing_preset_error(MISSING, "", node_type)
        assert text == message(loaded, node_type)
        assert pattern is None or not pattern.search(text)


def test_embedded_settings_render_without_the_preset_file(loaded, presets_dir):
    loaded.core.save_preset("Here", SETTINGS, "clarity")
    node = loaded.node_class("clarity")()
    image = fixtures.tensor("rgb_basic")
    expected = node.apply(image, "Here", "")["result"][0]
    assert torch.equal(node.apply(image, MISSING, embedded())["result"][0], expected)
    assert not torch.equal(expected, image)


def test_is_changed_does_not_raise_for_a_missing_preset(loaded, presets_dir):
    node = loaded.node_class("clarity")
    assert isinstance(node.IS_CHANGED(fixtures.tensor("rgb_basic"), MISSING, ""), str)


def test_the_routes_mark_a_substitute(loaded, presets_dir):
    async def run():
        app = web.Application()
        app.add_routes(loaded.routes)
        async with TestClient(TestServer(app)) as client:
            urls = (
                f"{BASE}/preset/clarity/{MISSING}",
                f"{BASE}/preset/clarity/Natural Clarity",
                f"{BASE}/preset/{MISSING}",
                f"{BASE}/preset/Soft Portrait",
            )
            return [await (await client.get(url)).json() for url in urls]

    missing, present, default_missing, default_present = asyncio.run(run())
    assert missing == {**present, "name": MISSING, "fallback": True, "substituted": "Natural Clarity"}
    assert set(present) == set(default_present) == {"node_type", "name", "settings"}
    assert default_missing["fallback"] is True and default_missing["substituted"] == "Soft Portrait"
