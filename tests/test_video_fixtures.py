"""The preview-checklist extras of the E2E harness: video fixtures and the VideoHelperSuite copy.

No host and no PyAV: the encoder gets a stand-in `av`, and the copy reads a throwaway git repository.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import types

import numpy as np
import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import make_video_fixtures as fixtures_script
import run_comfyui_e2e as e2e


def test_every_frame_is_its_own_picture():
    frames = [fixtures_script.frame_pixels(index) for index in range(fixtures_script.FRAMES)]
    assert all(frame.shape == (192, 320, 3) and frame.dtype == np.uint8 for frame in frames)
    corners = {tuple(frame[-1, -1]) for frame in frames}
    assert len(corners) == len(frames)
    assert tuple(frames[0][-1, -1]) == (217, 43, 43)  # frame 0 is red
    assert (frames[0][:64, :106] == 255).any()  # the frame number


class FakeAv:
    """Records what is encoded and writes a placeholder file; `missing` encoders raise."""

    def __init__(self, missing=()):
        self.missing, self.encoded = missing, {}
        self.VideoFrame = types.SimpleNamespace(from_ndarray=lambda array, format: (array, format))

    def open(self, path, mode):
        owner = self

        class Stream:
            def __init__(self):
                self.frames = 0

            def encode(self, frame=None):
                if frame is None:
                    return []
                self.frames += 1
                return [b"packet"]

        class Container:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def add_stream(self, codec, rate):
                if codec in owner.missing:
                    raise ValueError(codec)
                stream = Stream()
                owner.encoded[path] = (codec, stream)
                return stream

            def mux(self, packet):
                pass

        with open(path, "wb") as handle:
            handle.write(bytes(800))
        return Container()


@pytest.mark.parametrize(
    "missing, third, kind",
    [
        ((), "filmhouse_undecodable.mov", "prores"),
        (("prores_ks",), "filmhouse_truncated.mp4", "truncated mp4 (ValueError)"),
    ],
)
def test_fixtures_are_two_playable_videos_and_one_undecodable(tmp_path, missing, third, kind):
    av = FakeAv(missing)
    summary = fixtures_script.write_fixtures(av, tmp_path)
    assert summary == {"files": ["filmhouse_h264.mp4", "filmhouse_vp9.webm", third], "undecodable": kind}
    assert sorted(path.name for path in tmp_path.iterdir()) == sorted(summary["files"])
    assert all(stream.frames == fixtures_script.FRAMES for _, stream in av.encoded.values())
    if missing:
        assert (tmp_path / third).stat().st_size == 100


def test_the_generator_runs_with_the_host_interpreter(tmp_path, monkeypatch):
    seen = {}

    def fake_run(command, **kwargs):
        seen["command"], seen["env"] = command, kwargs["env"]
        return subprocess.CompletedProcess(command, 0, stdout='notice\n{"files": ["a.mp4"]}\n', stderr="")

    monkeypatch.setattr(e2e.subprocess, "run", fake_run)
    assert e2e.make_video_fixtures("host-python", {"X": "1"}, tmp_path) == {"files": ["a.mp4"]}
    assert seen["command"] == ["host-python", "-B", str(e2e.FIXTURE_SCRIPT), str(tmp_path)]
    assert seen["env"] == {"X": "1"}

    monkeypatch.setattr(e2e.subprocess, "run", lambda c, **k: subprocess.CompletedProcess(c, 1, "", "no av"))
    with pytest.raises(e2e.EnvironmentFailure, match="no av"):
        e2e.make_video_fixtures("host-python", {}, tmp_path)


@pytest.fixture
def video_nodes(tmp_path):
    """A small git checkout with a tracked tree, an untracked file and a cache."""
    source = tmp_path / "VideoNodes"
    (source / "pkg").mkdir(parents=True)
    (source / "__init__.py").write_text("x = 1\n", encoding="utf-8")
    (source / "pkg" / "nodes.py").write_text("y = 2\n", encoding="utf-8")

    def git(*args):
        identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        result = subprocess.run(
            ["git", "-C", str(source), *identity, *args], capture_output=True, text=True, check=True
        )
        return result.stdout.strip()

    git("init", "-q")
    git("add", ".")
    git("commit", "-q", "-m", "one")
    (source / "local-notes.txt").write_text("private", encoding="utf-8")
    (source / "__pycache__").mkdir()
    (source / "__pycache__" / "a.pyc").write_bytes(b"0")
    return source, git("rev-parse", "HEAD")


def test_only_tracked_files_of_the_required_revision_are_copied(tmp_path, video_nodes):
    source, revision = video_nodes
    before = sorted(path for path in source.rglob("*") if ".git" not in path.parts)
    summary = e2e.copy_video_nodes(source, revision[:8], tmp_path / "custom_nodes")
    assert summary == {"revision": revision, "files": 2, "ignored_local_changes": []}
    copied = tmp_path / "custom_nodes" / "VideoNodes"
    assert sorted(p.relative_to(copied).as_posix() for p in copied.rglob("*") if p.is_file()) == [
        "__init__.py",
        "pkg/nodes.py",
    ]
    assert sorted(path for path in source.rglob("*") if ".git" not in path.parts) == before


def test_local_edits_are_listed_and_not_copied(tmp_path, video_nodes):
    source, revision = video_nodes
    (source / "__init__.py").write_text("x = 3\n", encoding="utf-8")
    summary = e2e.copy_video_nodes(source, revision, tmp_path / "custom_nodes")
    assert summary["ignored_local_changes"] == ["M __init__.py"]
    assert (tmp_path / "custom_nodes" / "VideoNodes" / "__init__.py").read_text(encoding="utf-8").strip() == "x = 1"


def test_another_revision_or_a_missing_folder_is_refused(tmp_path, video_nodes):
    source, revision = video_nodes
    with pytest.raises(e2e.EnvironmentFailure, match="not at the required"):
        e2e.copy_video_nodes(source, "0" * 40, tmp_path / "custom_nodes")
    with pytest.raises(e2e.EnvironmentFailure, match="not a directory"):
        e2e.copy_video_nodes(source / "missing", revision, tmp_path / "custom_nodes")
    assert not (tmp_path / "custom_nodes").exists()


@pytest.mark.parametrize(
    "args",
    [
        ["--video-fixtures"],
        ["--vhs-dir", "x", "--vhs-revision", "abcdef1"],
        ["--serve", "--vhs-dir", "x"],
        ["--serve", "--vhs-revision", "abcdef1"],
        ["--serve", "--vhs-dir", "x", "--vhs-revision", "main"],
    ],
)
def test_serve_extras_need_serve_and_a_commit_id(args):
    with pytest.raises(SystemExit) as exit_:
        e2e.main(args, {})
    assert exit_.value.code == 2


def test_serve_writes_the_fixtures_and_loads_the_copy(tmp_path, monkeypatch, video_nodes):
    source, revision = video_nodes
    root = tmp_path / "checkout"
    root.mkdir()
    (root / "main.py").write_bytes((REPO_ROOT / "tests" / "fake_comfyui_main.py").read_bytes())
    real_git = e2e.host_git

    def host_git(checkout, *args):
        if checkout != root:
            return real_git(checkout, *args)
        return e2e.approved_revision() if args[0] == "rev-parse" else ""

    monkeypatch.setattr(e2e, "host_git", host_git)
    # Serving needs no reference package, and loading one would swap the module other tests hold.
    monkeypatch.setattr(e2e, "load_package", lambda parent: None)
    monkeypatch.setattr(e2e, "make_video_fixtures", lambda python, env, input_dir: {"files": ["a.mp4"]})
    (tmp_path / "evidence").mkdir()
    (tmp_path / "evidence" / "stop").touch()
    environ = {**os.environ, "COMFYUI_ROOT": str(root), "COMFYUI_PYTHON": sys.executable}
    args = ["--serve", "--video-fixtures", "--vhs-dir", str(source), "--vhs-revision", revision]
    code = e2e.main([*args, "--evidence-dir", str(tmp_path / "evidence")], environ)
    report = json.loads((tmp_path / "evidence" / "evidence.json").read_text(encoding="utf-8"))
    assert code == e2e.EXIT_PASS, report.get("error")
    assert report["video_fixtures"] == {"files": ["a.mp4"]}
    assert report["video_nodes"] == {"revision": revision, "files": 2, "ignored_local_changes": []}
