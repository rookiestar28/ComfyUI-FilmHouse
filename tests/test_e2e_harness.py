"""The host E2E harness, with the host replaced by tests/fake_comfyui_main.py or not started at all."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import fake_comfyui_main
import golden_cases
import numpy as np
import pytest
from harness import REPO_ROOT
from PIL import Image

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import run_comfyui_e2e as e2e

APPROVED = e2e.approved_revision()


@pytest.fixture
def fake_checkout(tmp_path, monkeypatch):
    """A COMFYUI_ROOT whose main.py is the fake host, reported at the approved revision."""
    root = tmp_path / "checkout"
    root.mkdir()
    shutil.copy2(REPO_ROOT / "tests" / "fake_comfyui_main.py", root / "main.py")
    monkeypatch.setattr(e2e, "host_git", lambda _root, *args: APPROVED if args[0] == "rev-parse" else "")
    return root


def run(tmp_path, root, *args):
    environ = {**os.environ, "COMFYUI_ROOT": str(root), "COMFYUI_PYTHON": sys.executable}
    code = e2e.main([*args, "--evidence-dir", str(tmp_path / "evidence")], environ)
    return code, json.loads((tmp_path / "evidence" / "evidence.json").read_text(encoding="utf-8"))


def test_all_lanes_pass_against_the_fake_host(tmp_path, fake_checkout):
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_PASS, report.get("error")
    assert list(report["lanes"]) == ["H0", "H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8"]
    assert report["lanes"]["H6"]["prefix"] == e2e.PATH_PREFIX
    assert report["lanes"]["H4"]["embedded settings"]["max"] <= 1
    assert len(report["lanes"]["H3"]["chains"]) == 2
    assert len(report["lanes"]["H1"]["cases"]) == 32
    assert max(case["max"] for case in report["lanes"]["H1"]["cases"]) <= 1
    assert len(report["lanes"]["H8"]["cases"]) == 16
    assert report["leftover_processes"] == []
    assert report["port"] != e2e.OWNER_PORT
    assert (tmp_path / "evidence" / "host.log").is_file()


def test_negative_control_fails_h0(tmp_path, fake_checkout):
    code, report = run(tmp_path, fake_checkout, "--negative-control")
    assert code == e2e.EXIT_LANE_FAILURE
    assert "Orion4D_FXMax_NegativeControl: not registered" in report["error"]
    assert report["leftover_processes"] == []


@pytest.mark.parametrize("stop_file, stopped_by", [(True, "stop file"), (False, "cap")])
def test_serve_runs_until_stopped_and_leaves_nothing(tmp_path, fake_checkout, capsys, stop_file, stopped_by):
    if stop_file:
        (tmp_path / "evidence").mkdir()
        (tmp_path / "evidence" / "stop").touch()
    code, report = run(tmp_path, fake_checkout, "--serve", "--serve-cap", "600" if stop_file else "1")
    assert code == e2e.EXIT_PASS, report.get("error")
    assert report["lanes"]["serve"]["stopped_by"] == stopped_by
    assert report["lanes"]["serve"]["url"] == f"http://127.0.0.1:{report['port']}"
    assert report["port"] != e2e.OWNER_PORT
    assert report["leftover_processes"] == []
    assert f"SERVING http://127.0.0.1:{report['port']}/" in capsys.readouterr().out


@pytest.mark.parametrize("args", [["--gpu-lane"], ["--negative-control"], ["--serve-cap", "1801"]])
def test_serve_refuses_lanes_and_a_longer_cap(args):
    with pytest.raises(SystemExit) as exit_:
        e2e.main(["--serve", *args], {})
    assert exit_.value.code == 2


@pytest.mark.parametrize(
    "environ, message",
    [
        ({}, "set COMFYUI_ROOT and COMFYUI_PYTHON"),
        ({"COMFYUI_ROOT": "nowhere", "COMFYUI_PYTHON": sys.executable}, "no main.py"),
    ],
)
def test_environment_is_required(environ, message):
    with pytest.raises(e2e.EnvironmentFailure, match=message):
        e2e.preflight(environ)


def test_unapproved_revision_stops_the_run(tmp_path, fake_checkout, monkeypatch):
    monkeypatch.setattr(e2e, "host_git", lambda _root, *args: "0" * 40)
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_ENVIRONMENT and "not the approved" in report["error"]
    assert "port" not in report


def test_extra_model_paths_stops_the_run(tmp_path, fake_checkout):
    (fake_checkout / "extra_model_paths.yaml").write_text("x: {}", encoding="utf-8")
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_ENVIRONMENT and "extra_model_paths.yaml" in report["error"]
    assert "port" not in report


def test_host_command_isolates_every_directory(tmp_path):
    directories = {name: tmp_path / name for name in ("base", "input", "output", "temp", "user")}
    command = e2e.host_command(Path("python"), tmp_path / "root", directories, 1234, gpu=False)
    for flag, name in (("--base-directory", "base"), ("--user-directory", "user"), ("--temp-directory", "temp")):
        assert command[command.index(flag) + 1] == str(directories[name])
    assert command[command.index("--database-url") + 1] == "sqlite:///" + (tmp_path / "user/comfyui.db").as_posix()
    assert {"--cpu", "--offline", "--disable-assets", "--disable-auto-launch"} <= set(command)
    forbidden = {"--enable-assets", "--windows-standalone-build", "--enable-manager", "--extra-model-paths-config"}
    assert not forbidden & set(command)
    assert "--cpu" not in e2e.host_command(Path("python"), tmp_path, directories, 1234, gpu=True)


def test_host_environment_blocks_writes_and_activates_the_env():
    python = Path("envs") / "comfyui" / "python.exe"
    env = e2e.host_environment(python, {"Path": "old", "PYTHONPATH": "x", "VIRTUAL_ENV": "y"})
    assert env["PYTHONDONTWRITEBYTECODE"] == env["PYTHONNOUSERSITE"] == "1"
    assert "PYTHONPATH" not in env and "VIRTUAL_ENV" not in env and "Path" not in env
    expected = [python.parent, python.parent / "Library" / "bin", python.parent / "Scripts", "old"]
    assert env["PATH"].split(os.pathsep) == [str(item) for item in expected]


def test_free_port_is_never_the_default_comfyui_port(monkeypatch):
    ports = iter([e2e.OWNER_PORT, 50001])

    class FakeSocket:
        def __init__(self, *args):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def bind(self, address):
            assert address == ("127.0.0.1", 0)

        def getsockname(self):
            return ("127.0.0.1", next(ports))

    monkeypatch.setattr(e2e.socket, "socket", FakeSocket)
    assert e2e.free_port() == 50001


def test_image_difference_compares_with_the_floor():
    golden = np.array([[[0.5, 0.999, 1.0]]], dtype=np.float32)  # 255x: 127.5, 254.7, 255
    assert e2e.image_difference(np.array([[[127, 254, 255]]], dtype=np.uint8), golden) == (0, 0)
    assert e2e.image_difference(np.array([[[128, 254, 255]]], dtype=np.uint8), golden) == (1, 1)
    assert e2e.image_difference(np.array([[[129, 254, 255]]], dtype=np.uint8), golden)[0] == 2
    with pytest.raises(e2e.LaneFailure, match="shape"):
        e2e.image_difference(np.zeros((2, 2, 3), dtype=np.uint8), golden)


def test_log_problems(tmp_path):
    nodes = tmp_path / "checkout" / "custom_nodes"
    assert e2e.log_problems("0.0 seconds: C:/tmp/base/custom_nodes/Orion4D_FXMax", nodes) == []
    assert e2e.log_problems("Cannot import C:/x/Orion4D_FXMax module for custom nodes: boom", nodes)
    assert e2e.log_problems("0.1 seconds (IMPORT FAILED): C:/x/Orion4D_FXMax", nodes)
    assert e2e.log_problems(f"0.0 seconds: {nodes}\\Orion4D_FXMax", nodes)


def test_schema_accepts_both_combo_forms(loaded):
    expected = e2e.expected_schema(loaded)
    node_id = "Orion4D_FXMax_Clarity"
    cls = loaded.package.NODE_CLASS_MAPPINGS[node_id]
    inputs = cls.INPUT_TYPES()
    options = inputs["required"]["preset"][0]
    inputs["required"]["preset"] = ["COMBO", {"options": list(reversed(options))}]
    info = {node_id: {"input": inputs, "output": ["IMAGE", "MASK"], "output_name": ["image", "mask"]}}
    assert e2e.schema_problems(info, {node_id: expected[node_id]}) == []
    info[node_id]["output"] = ["IMAGE"]
    assert e2e.schema_problems(info, {node_id: expected[node_id]}) == [f"{node_id}: output differs"]


def test_package_is_compared_with_a_commit_as_git_compares(tmp_path, loaded):
    head = "HEAD"
    hashes = e2e.package_hashes(loaded.root)
    assert "__init__.py" in hashes and all(len(value) == 64 for value in hashes.values())
    sample = tmp_path / "package"
    sample.mkdir()
    # The committed bytes, from git: the working tree may hold an uncommitted edit of this file.
    show = ["git", "-C", str(REPO_ROOT), "show", f"{head}:utils.py"]
    committed = subprocess.run(show, capture_output=True, check=True).stdout.replace(b"\r\n", b"\n")
    (sample / "utils.py").write_bytes(committed.replace(b"\n", b"\r\n"))  # line endings do not count
    assert e2e.differs_from_commit(sample, ["utils.py"], head) == []
    (sample / "utils.py").write_bytes(committed + b"# changed\n")
    assert e2e.differs_from_commit(sample, ["utils.py"], head) == ["utils.py"]


def test_h3_fails_when_the_mask_switches_the_effect_off(tmp_path, loaded, monkeypatch):
    directories = {name: tmp_path / name for name in ("input", "output")}
    for path in directories.values():
        path.mkdir()

    def untouched(client, prompt):  # what an all-black MASK output gave: the second node changes nothing
        e2e.Image.fromarray(e2e.input_pixels(), "RGB").save(directories["output"] / "saved.png")
        return {"2": {"images": [{"filename": "saved.png", "subfolder": ""}]}}

    monkeypatch.setattr(e2e, "queue_and_wait", untouched)
    with pytest.raises(e2e.LaneFailure, match="H3: clarity masked by color_fx_vibrance's MASK output"):
        e2e.lane_h3(None, loaded, directories)


def test_h4_fails_when_the_host_accepts_what_it_must_refuse(tmp_path, loaded, monkeypatch):
    directories = {name: tmp_path / name for name in ("input", "output")}
    for path in directories.values():
        path.mkdir()

    def accepted(client, prompt, node_id):
        return None, {"status": {"status_str": "success"}}

    def unused(client, prompt):
        raise e2e.LaneFailure("not run")

    monkeypatch.setattr(e2e, "queue_refusal", accepted)
    monkeypatch.setattr(e2e, "queue_and_wait", unused)
    with pytest.raises(
        e2e.LaneFailure,
        match="H4: wrong link type: accepted at queue time, then success; missing preset: accepted at queue time",
    ):
        e2e.lane_h4(None, loaded, directories)


def test_h5_fails_when_a_run_reports_no_token(tmp_path, loaded, monkeypatch):
    directories = {name: tmp_path / name for name in ("input", "output")}
    for path in directories.values():
        path.mkdir()

    class LatestOnly:  # a server that keys previews by node id: the last prompt's input for everyone
        def png(self, path):
            return 255 - e2e.input_pixels()

    monkeypatch.setattr(e2e, "queue_and_wait", lambda client, prompt: {})
    with pytest.raises(e2e.LaneFailure, match="H5: the run reports no preview token.*the second prompt's input"):
        e2e.lane_h5(LatestOnly(), loaded, directories)


def a_a_b_a(tmp_path, loaded) -> list:
    """The tokens the fake host reports for one node: input A, A again, B, A again."""
    inputs, outputs = tmp_path / "input", tmp_path / "output"
    for path in (inputs, outputs):
        path.mkdir()
    for name, pixels in (("a.png", e2e.input_pixels()), ("b.png", 255 - e2e.input_pixels())):
        Image.fromarray(pixels, "RGB").save(inputs / name)
    classes = loaded.package.NODE_CLASS_MAPPINGS
    class_type = next(name for name, cls in classes.items() if cls.NODE_TYPE == "clarity")
    preset, raw = golden_cases.node_inputs(loaded, "clarity", {})
    execute = fake_comfyui_main.executor(classes, inputs, outputs)

    def token_of(name: str):
        prompt = {
            "1": {"class_type": "LoadImage", "inputs": {"image": name}},
            "5": {"class_type": class_type, "inputs": {"image": ["1", 0], "preset": preset, "raw_settings": raw}},
            "2": {"class_type": "SaveImage", "inputs": {"images": ["5", 0], "filename_prefix": "aba"}},
        }
        entries = execute(prompt).get("5", {}).get("orion4d_fxmax_preview", [])
        return entries[0]["token"] if entries else None

    return [token_of(name) for name in ("a.png", "a.png", "b.png", "a.png")]


def test_a_cached_run_brings_its_token_back(tmp_path, loaded):
    first, repeated, other, back = a_a_b_a(tmp_path, loaded)
    assert first and other and first != other
    assert repeated == first, "a fully cached repeat sends no token: the APP has none after a reload"
    assert back == first, "A, B, A sends no token: the APP keeps B's frame for a node fed A"


def test_the_fake_host_sends_no_cached_ui_without_the_flag(tmp_path, loaded, monkeypatch):
    for cls in loaded.package.NODE_CLASS_MAPPINGS.values():
        monkeypatch.setattr(cls, "HAS_INTERMEDIATE_OUTPUT", False, raising=False)
    first, repeated, other, back = a_a_b_a(tmp_path, loaded)
    assert first and other
    assert repeated is None and back is None


def used_urls(**changes) -> dict:
    """What tests/js/app_prefix.mjs prints for an APP that keeps the prefix."""
    base = "/comfy/api/orion4d_fxmax"
    used = {
        "requests": [
            {"method": "GET", "url": f"{base}/schema", "status": 200},
            *[{"method": m, "url": f"{base}/preset/clarity/Mine", "status": 200} for m in ("GET", "POST", "DELETE")],
            {"method": "POST", "url": f"{base}/render/abc", "status": 200},
        ],
        "images": [
            {"url": f"{base}/preview/abc?kind=original", "status": 200, "image": True},
            {"url": f"{base}/preview/abc?kind=mask", "status": 404, "image": False},
            {"url": "/comfy/api/view?filename=a.png&type=input&subfolder=", "status": 200, "image": True},
        ],
    }
    used.update(changes)
    return used


def test_h6_accepts_urls_under_the_prefix():
    assert e2e.prefix_problems(used_urls(), "abc") == []


@pytest.mark.parametrize(
    "changes, problem",
    [
        ({"requests": [{"method": "GET", "url": "/orion4d_fxmax/presets/clarity", "status": 404}]}, "has no prefix"),
        ({"requests": []}, "the APP sent no DELETE or GET or POST"),
        ({"requests": []}, "the APP asked for no exact preview"),
        ({"requests": []}, "the APP asked for no settings schema"),
        ({"images": [{"url": "/comfy/api/view?x", "status": 404, "image": False}]}, "answered 404, not an image"),
        ({"images": []}, "did not show the run's preview.*did not show the input image"),
    ],
)
def test_h6_reports_a_url_that_loses_the_prefix(changes, problem):
    assert re.search(problem, "; ".join(e2e.prefix_problems(used_urls(**changes), "abc")))


def h7_directories(tmp_path):
    return {name: tmp_path / name for name in ("input", "output", "package", "user")}


def test_h7_fails_when_the_legacy_preset_was_not_copied(tmp_path, loaded):
    with pytest.raises(e2e.LaneFailure, match="H7: the legacy preset was not copied"):
        e2e.lane_h7(None, loaded, h7_directories(tmp_path))


def test_h7_fails_when_an_override_leaves_the_cached_render(tmp_path, loaded, monkeypatch):
    directories = h7_directories(tmp_path)
    node_type, name = e2e.LEGACY_PRESET
    folder = e2e.golden_cases.PRESET_FOLDERS[node_type]
    home = directories["user"] / "default" / "filmhouse"
    for path in (directories["package"] / "presets" / folder, home / "presets" / folder):
        path.mkdir(parents=True)
        (path / f"{name}.json").write_bytes(b"{}")
    (home / "migration-v1.json").write_bytes(b"{}")
    for path in (directories["input"], directories["output"]):
        path.mkdir()
    e2e.Image.new("RGB", (8, 8)).save(directories["output"] / "same.png")
    saved = {"2": {"images": [{"subfolder": "", "filename": "same.png"}]}}
    monkeypatch.setattr(e2e, "queue_and_wait", lambda client, prompt: saved)

    class Host:
        def json(self, *_args):
            return {}

    with pytest.raises(e2e.LaneFailure, match="H7: a user override of the preset did not change the render"):
        e2e.lane_h7(Host(), loaded, directories)


def test_h0_fails_when_a_web_module_is_not_served(tmp_path):
    log = tmp_path / "host.log"
    log.write_text("", encoding="utf-8")

    class Host:
        def json(self, *_args):
            return {}

        def request(self, _method, path, _body=None):
            return (404 if path.endswith("fxmax_preview_core.js") else 200), b""

    with pytest.raises(e2e.LaneFailure, match="H0: fxmax_preview_core.js answered 404"):
        e2e.lane_h0(Host(), {}, log, tmp_path)
