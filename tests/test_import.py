from __future__ import annotations

import subprocess
import sys

import golden_cases
from harness import REPO_ROOT

EXPECTED_NODE_IDS = {
    "FilmHouse_Sharpness",
    "FilmHouse_Clarity",
    "FilmHouse_Texture",
    "FilmHouse_SmartSharpen",
    "FilmHouse_UnsharpMask",
    "FilmHouse_HighPass",
    "FilmHouse_ChannelMixer",
    "FilmHouse_ColorBalance",
    "FilmHouse_CSSFilters",
    "FilmHouse_DCTLToneMapper",
    "FilmHouse_HSL",
    "FilmHouse_Matrix3x3",
    "FilmHouse_PhotoFilter",
    "FilmHouse_Vibrance",
    "FilmHouse_Curves",
    "FilmHouse_FilmGrain",
}


def test_public_node_contract(loaded):
    mappings = loaded.package.NODE_CLASS_MAPPINGS
    assert set(mappings) == EXPECTED_NODE_IDS
    assert {cls.NODE_TYPE for cls in mappings.values()} == set(golden_cases.NODE_TYPES)
    assert loaded.package.WEB_DIRECTORY == "./web"
    for cls in mappings.values():
        inputs = cls.INPUT_TYPES()
        assert list(inputs["required"]) == ["image", "preset", "raw_settings"]
        assert list(inputs["optional"]) == ["mask"]
        assert list(inputs["hidden"]) == ["unique_id"]
        assert cls.RETURN_TYPES == ("IMAGE", "MASK")
        assert cls.RETURN_NAMES == ("image", "mask")


# Without the flag a cached run brings no preview token back (see the guard in the node base class).
def test_every_node_sends_its_ui_again_on_a_cached_run(loaded):
    for name, cls in loaded.package.NODE_CLASS_MAPPINGS.items():
        assert getattr(cls, "HAS_INTERMEDIATE_OUTPUT", False) is True, name


def test_import_without_comfyui_server():
    code = "import sys; sys.path.insert(0, 'tests'); import harness; harness.check_import()"
    result = subprocess.run(
        [sys.executable, "-B", "-c", code], cwd=REPO_ROOT, capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    assert "16 node classes" in result.stdout


def test_working_tree_is_not_the_package_under_test(loaded):
    assert REPO_ROOT not in loaded.root.parents and loaded.root != REPO_ROOT
    assert "filmhouse" in sys.modules
    assert sys.modules["filmhouse"].__file__.startswith(str(loaded.root))
