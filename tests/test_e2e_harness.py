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
    assert list(report["checks"]) == ["H0", "H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8"]
    assert report["checks"]["H6"]["prefix"] == e2e.PATH_PREFIX
    assert report["checks"]["H4"]["embedded settings"]["max"] <= 1
    assert len(report["checks"]["H3"]["chains"]) == 2
    assert len(report["checks"]["H1"]["cases"]) == 32
    assert max(case["max"] for case in report["checks"]["H1"]["cases"]) <= 1
    assert len(report["checks"]["H8"]["cases"]) == 16
    assert report["leftover_processes"] == []
    assert report["port"] != e2e.OWNER_PORT
    assert (tmp_path / "evidence" / "host.log").is_file()


def test_negative_control_fails_h0(tmp_path, fake_checkout):
    code, report = run(tmp_path, fake_checkout, "--negative-control")
    assert code == e2e.EXIT_CHECK_FAILURE
    assert "FilmHouse_NegativeControl: not registered" in report["error"]
    assert report["leftover_processes"] == []


@pytest.mark.parametrize("stop_file, stopped_by", [(True, "stop file"), (False, "cap")])
def test_serve_runs_until_stopped_and_leaves_nothing(tmp_path, fake_checkout, capsys, stop_file, stopped_by):
    if stop_file:
        (tmp_path / "evidence").mkdir()
        (tmp_path / "evidence" / "stop").touch()
    code, report = run(tmp_path, fake_checkout, "--serve", "--serve-cap", "600" if stop_file else "1")
    assert code == e2e.EXIT_PASS, report.get("error")
    assert report["checks"]["serve"]["stopped_by"] == stopped_by
    assert report["checks"]["serve"]["url"] == f"http://127.0.0.1:{report['port']}"
    assert report["port"] != e2e.OWNER_PORT
    assert report["leftover_processes"] == []
    assert f"SERVING http://127.0.0.1:{report['port']}/" in capsys.readouterr().out


@pytest.mark.parametrize("args", [["--gpu"], ["--negative-control"], ["--serve-cap", "1801"]])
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
    with pytest.raises(e2e.CheckFailure, match="shape"):
        e2e.image_difference(np.zeros((2, 2, 3), dtype=np.uint8), golden)


def test_log_problems(tmp_path):
    nodes = tmp_path / "checkout" / "custom_nodes"
    assert e2e.log_problems("0.0 seconds: C:/tmp/base/custom_nodes/ComfyUI-FilmHouse", nodes) == []
    assert e2e.log_problems("Cannot import C:/x/ComfyUI-FilmHouse module for custom nodes: boom", nodes)
    assert e2e.log_problems("0.1 seconds (IMPORT FAILED): C:/x/ComfyUI-FilmHouse", nodes)
    assert e2e.log_problems(f"0.0 seconds: {nodes}\\ComfyUI-FilmHouse", nodes)


def test_schema_accepts_both_combo_forms(loaded):
    expected = e2e.expected_schema(loaded)
    node_id = "FilmHouse_Clarity"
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
    with pytest.raises(e2e.CheckFailure, match="H3: clarity masked by color_fx_vibrance's MASK output"):
        e2e.check_h3(None, loaded, directories)


def test_h4_fails_when_the_host_accepts_what_it_must_refuse(tmp_path, loaded, monkeypatch):
    directories = {name: tmp_path / name for name in ("input", "output")}
    for path in directories.values():
        path.mkdir()

    def accepted(client, prompt, node_id):
        return None, {"status": {"status_str": "success"}}

    def unused(client, prompt):
        raise e2e.CheckFailure("not run")

    monkeypatch.setattr(e2e, "queue_refusal", accepted)
    monkeypatch.setattr(e2e, "queue_and_wait", unused)
    with pytest.raises(
        e2e.CheckFailure,
        match="H4: wrong link type: accepted at queue time, then success; missing preset: accepted at queue time",
    ):
        e2e.check_h4(None, loaded, directories)


def test_h5_fails_when_a_run_reports_no_token(tmp_path, loaded, monkeypatch):
    directories = {name: tmp_path / name for name in ("input", "output")}
    for path in directories.values():
        path.mkdir()
    monkeypatch.setattr(e2e, "queue_and_wait", lambda client, prompt: {})
    with pytest.raises(e2e.CheckFailure, match="H5: the run reports no preview token"):
        e2e.check_h5(None, loaded, directories)


class TokenHost:
    """A host that keys each preview by its run's token, and answers the removed per-node addresses with `removed`."""

    def __init__(self, removed):
        self.removed = removed

    def png(self, path):
        own = "ATOKEN" in path
        return e2e.input_pixels() if own else 255 - e2e.input_pixels()

    def json(self, method, path):
        return {"available": ["original", "processed"]}

    def request(self, method, path, body=None):
        removed = "/image/" in path or "/status/" in path and "/preview/" not in path
        return (self.removed if removed else 404), b""


@pytest.mark.parametrize("removed, message", [(404, None), (200, "removed per-node address"), (405, "not 404")])
def test_h5_requires_the_per_node_addresses_to_answer_404(tmp_path, loaded, monkeypatch, removed, message):
    directories = {name: tmp_path / name for name in ("input", "output")}
    for path in directories.values():
        path.mkdir()

    def queue(client, prompt):
        token = "ATOKEN" if prompt["1"]["inputs"]["image"] == e2e.INPUT_NAME else "BTOKEN"
        return {"5": {"filmhouse_preview": [{"token": token}]}}

    monkeypatch.setattr(e2e, "queue_and_wait", queue)
    if message is None:
        assert e2e.check_h5(TokenHost(removed), loaded, directories)["per_node_addresses"] == 404
    else:
        with pytest.raises(e2e.CheckFailure, match=message):
            e2e.check_h5(TokenHost(removed), loaded, directories)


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
        entries = execute(prompt).get("5", {}).get("filmhouse_preview", [])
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
    base = "/comfy/api/filmhouse"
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
        ({"requests": [{"method": "GET", "url": "/filmhouse/presets/clarity", "status": 404}]}, "has no prefix"),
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
    with pytest.raises(e2e.CheckFailure, match="H7: the legacy preset was not copied"):
        e2e.check_h7(None, loaded, h7_directories(tmp_path))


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

    with pytest.raises(e2e.CheckFailure, match="H7: a user override of the preset did not change the render"):
        e2e.check_h7(Host(), loaded, directories)


def test_h0_fails_when_a_web_module_is_not_served(tmp_path):
    log = tmp_path / "host.log"
    log.write_text("", encoding="utf-8")

    class Host:
        def json(self, *_args):
            return {}

        def request(self, _method, path, _body=None):
            return (404 if path.endswith("filmhouse_preview_core.js") else 200), b""

    with pytest.raises(e2e.CheckFailure, match="H0: filmhouse_preview_core.js answered 404"):
        e2e.check_h0(Host(), {}, log, tmp_path)


# ---------------------------------------------------------------- numba's cache stays out of the host checkout

NUMBA_LINE = re.compile(r"^FAKE-NUMBA NUMBA_CACHE_DIR=(.*)$", re.MULTILINE)


def numba_seen_by_host(tmp_path) -> str:
    """What the host child itself received, from its own log line (not what the harness meant to send)."""
    return NUMBA_LINE.search((tmp_path / "evidence" / "host.log").read_text(encoding="utf-8")).group(1).strip()


def test_with_numba_cache_keeps_the_callers_value_and_never_mutates(tmp_path):
    cache = tmp_path / "cache"
    original = {"A": "1"}
    env, source = e2e.with_numba_cache(original, cache)
    assert (source, env["NUMBA_CACHE_DIR"]) == ("run", str(cache))
    assert env is not original and original == {"A": "1"}
    for key in ("NUMBA_CACHE_DIR", "numba_cache_dir", "Numba_Cache_Dir"):
        env, source = e2e.with_numba_cache({key: "mine", "A": "1"}, cache)
        assert (source, env) == ("caller", {key: "mine", "A": "1"})
    for empty in ("", None):
        env, source = e2e.with_numba_cache({"numba_cache_dir": empty, "NUMBA_CACHE_DIR": ""}, cache)
        assert source == "run" and env == {"NUMBA_CACHE_DIR": str(cache)}, "an empty value is unset: one key stays"


def test_the_host_child_gets_a_cache_directory_of_the_run(tmp_path, fake_checkout, monkeypatch):
    monkeypatch.delenv("NUMBA_CACHE_DIR", raising=False)
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_PASS, report.get("error")
    seen = numba_seen_by_host(tmp_path)
    assert seen == report["numba_cache"]["dir"] != "-"
    assert report["numba_cache"]["source"] == "run"
    cache = Path(seen)
    assert cache.name == "numba-cache" and cache.parent.name.startswith("filmhouse-e2e-")
    assert fake_checkout not in cache.parents
    assert not (fake_checkout / "__pycache__" / "standin.nbi").exists(), "numba wrote into the checkout"
    assert not (fake_checkout / "__pycache__").exists()
    walk = report["host_pycache"].pop("walk_seconds")
    assert set(walk) == {"before", "after"} and all(isinstance(v, float) and v >= 0 for v in walk.values())
    assert report["host_pycache"] == {"directories": 0, "links_skipped": 0, "added": [], "removed": [], "changed": []}


def test_a_callers_numba_cache_is_kept_and_not_created_by_the_harness(tmp_path, fake_checkout, monkeypatch):
    mine = tmp_path / "mine"
    monkeypatch.setenv("NUMBA_CACHE_DIR", str(mine))
    existed_at_start = []
    start = e2e.start_host

    def spy(command, env, cwd, log_path):
        existed_at_start.append(mine.exists())
        return start(command, env, cwd, log_path)

    monkeypatch.setattr(e2e, "start_host", spy)
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_PASS, report.get("error")
    assert report["numba_cache"] == {"dir": str(mine), "source": "caller"}
    assert numba_seen_by_host(tmp_path) == str(mine)
    assert existed_at_start == [False], "the harness must not create a directory it did not choose"
    assert (mine / "standin.nbi").is_file(), "the child created it"


def make_link(link: Path, target: Path) -> str | None:
    """A directory link inside tmp_path, or the reason it cannot be made here. Returns the kind made."""
    if os.name == "nt":
        made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True, check=False)
        return "junction" if made.returncode == 0 else None
    try:
        os.symlink(target, link, target_is_directory=True)
    except (OSError, NotImplementedError):
        return None
    return "symlink"


def test_pycache_state_and_diff(tmp_path):
    root = tmp_path / "checkout"
    for name in ("a/__pycache__", "b/c/__pycache__", ".git/__pycache__", "plain"):
        (root / name).mkdir(parents=True)
    before = e2e.pycache_state(root)
    assert sorted(before) == sorted(["a/__pycache__", "b/c/__pycache__", e2e.LINKS_SKIPPED]), ".git is not walked"
    assert before[e2e.LINKS_SKIPPED] == 0
    assert e2e.pycache_diff(before, e2e.pycache_state(root)) == {"added": [], "removed": [], "changed": []}

    touched = root / "a" / "__pycache__"
    os.utime(touched, ns=(1_700_000_000 * 10**9, 1_700_000_000 * 10**9))
    assert e2e.pycache_diff(before, e2e.pycache_state(root)) == {
        "added": [],
        "removed": [],
        "changed": ["a/__pycache__"],
    }
    (root / "plain" / "__pycache__").mkdir()
    shutil.rmtree(root / "b" / "c" / "__pycache__")
    assert e2e.pycache_diff(before, e2e.pycache_state(root)) == {
        "added": ["plain/__pycache__"],
        "removed": ["b/c/__pycache__"],
        "changed": ["a/__pycache__"],
    }


def test_pycache_state_does_not_enter_a_link(tmp_path):
    """Both the link and its target are inside tmp_path; the test removes the link itself and checks the target is intact."""
    root, outside = tmp_path / "checkout", tmp_path / "elsewhere"
    (outside / "__pycache__").mkdir(parents=True)
    (outside / "__pycache__" / "kept.txt").write_text("data", encoding="utf-8")
    root.mkdir()
    link = root / "linked"
    kind = make_link(link, outside)
    if kind is None:
        pytest.skip("this account cannot make a directory link here (no privilege for a symlink, mklink /J failed)")
    try:
        state = e2e.pycache_state(root)
        assert state == {e2e.LINKS_SKIPPED: 1}, "the link was entered or not counted"
    finally:
        # A junction and (on Windows) a directory symlink are removed as a directory entry: this removes the link only,
        # never what it points to. On POSIX a symlink is unlinked.
        if os.name == "nt":
            os.rmdir(link)
        else:
            os.unlink(link)
    assert not os.path.lexists(link)
    assert (outside / "__pycache__" / "kept.txt").read_text(encoding="utf-8") == "data"


def test_a_host_that_writes_into_a_new_checkout_pycache_fails_the_run(tmp_path, fake_checkout, monkeypatch):
    monkeypatch.setenv("FAKE_NUMBA_INTO_CHECKOUT", "1")
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_CHECK_FAILURE
    assert report["host_pycache"]["added"] == ["__pycache__"] and not report["host_pycache"]["changed"]
    assert "changed __pycache__ under the checkout" in report["error"] and "__pycache__" in report["error"]


def test_a_host_that_touches_an_existing_checkout_pycache_fails_the_run(tmp_path, fake_checkout, monkeypatch):
    monkeypatch.setenv("FAKE_NUMBA_INTO_CHECKOUT", "1")
    directory = fake_checkout / "__pycache__"
    directory.mkdir()
    (directory / "old.nbi").write_bytes(b"first sighting")
    older = 1_600_000_000 * 10**9
    os.utime(directory, ns=(older, older))
    assert directory.stat().st_mtime_ns == older, "the older mtime must be in place before the run"
    code, report = run(tmp_path, fake_checkout)
    assert code == e2e.EXIT_CHECK_FAILURE
    assert report["host_pycache"]["added"] == [] and report["host_pycache"]["changed"] == ["__pycache__"]
    assert report["host_pycache"]["directories"] == 1


def test_the_pycache_check_never_hides_an_earlier_failure(tmp_path, fake_checkout, monkeypatch):
    monkeypatch.setenv("FAKE_NUMBA_INTO_CHECKOUT", "1")
    code, report = run(tmp_path, fake_checkout, "--negative-control")
    assert code == e2e.EXIT_CHECK_FAILURE
    assert "FilmHouse_NegativeControl: not registered" in report["error"]
    assert report["host_pycache"]["added"] == ["__pycache__"]
