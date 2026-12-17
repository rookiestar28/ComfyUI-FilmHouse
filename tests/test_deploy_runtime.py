"""scripts/deploy_runtime.py against a throwaway repository and temporary targets."""

from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import deploy_runtime

PRESET = "presets/Sharpness_Clarity/Soft.json"
OTHER = "presets/Sharpness_Clarity/Hard.json"
VINTAGE = "presets/filters_film_grain/Vintage Lens.json"


def git(repo, *args):
    identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"]
    command = ["git", "-C", str(repo), *identity, "-c", f"core.hooksPath={repo / 'no-hooks'}", *args]
    return subprocess.run(command, capture_output=True, text=True, check=True).stdout.strip()


def put(folder, name, text):
    path = folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def commit(repo, files, removed=()):
    for name, text in files.items():
        put(repo, name, text)
    for name in removed:
        (repo / name).unlink()
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "change")
    return git(repo, "rev-parse", "HEAD")


def snapshot(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


@pytest.fixture
def world(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", deploy_runtime.ACCEPTED_BRANCH)
    upstream = commit(
        repo,
        {
            ".gitattributes": "* text=auto\n",
            "__init__.py": "v = 1\n",
            "utils.py": "u = 1\n",
            "web/app.js": "let a = 1;\n",
            PRESET: '{\n  "amount": 1\n}\n',
            OTHER: '{\n  "amount": 2\n}\n',
            "tests/test_x.py": "pass\n",
            "scripts/tool.py": "pass\n",
        },
    )
    root = tmp_path / "ComfyUI"
    (root / "custom_nodes").mkdir(parents=True)

    class World:
        pass

    w = World()
    w.repo, w.upstream, w.root = repo, upstream, root
    w.target = root / "custom_nodes" / "ComfyUI-FilmHouse"
    w.old = root / "custom_nodes" / "previous_install"

    def run(rev, **options):
        options.setdefault("target", w.target)
        return deploy_runtime.deploy(
            rev, comfyui_root=str(options.pop("root", w.root)), repo=repo, upstream=upstream, **options
        )

    w.run = run
    return w


def old_install(w):
    put(w.old, PRESET, '{"amount": 9}\r\n')  # changed by the user
    put(w.old, OTHER, '{\r\n  "amount": 2\r\n}\r\n')  # unchanged apart from line endings
    put(w.old, "presets/Sharpness_Clarity/my preset.json", '{"amount": 3}\n')
    put(w.old, VINTAGE, "{}\n")


def test_first_deploy_writes_the_runtime_files_as_committed(world):
    report = world.run(world.upstream)
    deployed = snapshot(world.target)
    manifest = json.loads(deployed.pop(deploy_runtime.MANIFEST))
    assert sorted(deployed) == sorted(["__init__.py", "utils.py", "web/app.js", PRESET, OTHER])
    assert deployed["__init__.py"] == b"v = 1\n"  # no line-ending conversion, despite text=auto
    assert manifest["commit"] == world.upstream == report["commit"]
    assert manifest["files"] == {name: {"sha256": deploy_runtime.sha256(data)} for name, data in deployed.items()}
    assert not world.target.with_name("ComfyUI-FilmHouse.staging.disabled").exists()


def test_migration_leaves_the_sources_preset_manifest(world):
    old_install(world)
    put(world.old, "presets/bundled_manifest.json", '{"version": 1, "files": {}}\n')
    report = world.run(world.upstream, migrate_from=world.old)
    assert "presets/bundled_manifest.json" not in report["migrated"]
    assert not (world.target / "presets" / "bundled_manifest.json").exists()


def test_migration_copies_only_the_users_presets_and_leaves_the_source(world):
    old_install(world)
    before = snapshot(world.old)
    report = world.run(world.upstream, migrate_from=world.old)
    assert report["migrated"] == sorted([PRESET, "presets/Sharpness_Clarity/my preset.json"])
    assert (world.target / PRESET).read_bytes() == b'{"amount": 9}\r\n'
    assert not (world.target / VINTAGE).exists()
    manifest = json.loads((world.target / deploy_runtime.MANIFEST).read_text(encoding="utf-8"))
    assert manifest["files"][PRESET]["user"] is True
    assert "user" not in manifest["files"][OTHER]
    assert snapshot(world.old) == before


def test_redeploy_replaces_only_untouched_files(world):
    old_install(world)
    world.run(world.upstream, migrate_from=world.old)
    put(world.target, "utils.py", "u = 'mine'\n")  # changed by the user
    put(world.target, "presets/Sharpness_Clarity/new one.json", "{}\n")  # added by the user
    put(world.target, VINTAGE, "{}\n")  # written at import
    put(world.target, "__pycache__/utils.pyc", "x")
    (world.target / OTHER).unlink()  # deleted by the user
    second = commit(
        world.repo,
        {"__init__.py": "v = 2\n", "utils.py": "u = 2\n", PRESET: '{"amount": 5}\n', "color_fx_common.py": "c = 1\n"},
        removed=["web/app.js"],
    )
    report = world.run(second)
    assert report["written"] == ["__init__.py", "color_fx_common.py"]
    assert report["removed"] == ["web/app.js"]
    assert report["kept_user"] == sorted(["utils.py", PRESET, "presets/Sharpness_Clarity/my preset.json"])
    assert report["kept_deleted"] == [OTHER]
    assert report["added_by_user"] == ["presets/Sharpness_Clarity/new one.json", VINTAGE]
    assert (world.target / "__init__.py").read_bytes() == b"v = 2\n"
    assert (world.target / "utils.py").read_bytes() == b"u = 'mine'\n"
    assert (world.target / PRESET).read_bytes() == b'{"amount": 9}\r\n'
    assert not (world.target / "web/app.js").exists() and not (world.target / OTHER).exists()
    # The same holds on the next run: the user's files stay the user's.
    again = world.run(second)
    assert again["written"] == [] and again["removed"] == []
    assert "utils.py" in again["kept_user"] and (world.target / "utils.py").read_bytes() == b"u = 'mine'\n"


def test_redeploy_keeps_a_changed_file_that_left_the_revision(world):
    world.run(world.upstream)
    put(world.target, "web/app.js", "mine\n")
    report = world.run(commit(world.repo, {}, removed=["web/app.js"]))
    assert report["kept_user"] == ["web/app.js"] and (world.target / "web/app.js").read_bytes() == b"mine\n"


def test_redeploy_finishes_an_interrupted_run(world):
    world.run(world.upstream)
    second = commit(world.repo, {"__init__.py": "v = 2\n"})
    put(world.target, "__init__.py", "v = 2\n")  # written, but the manifest still records v1
    assert world.run(second)["kept_user"] == []
    third = commit(world.repo, {"__init__.py": "v = 3\n"})
    assert world.run(third)["written"] == ["__init__.py"]


def test_dry_run_writes_nothing(world):
    old_install(world)
    report = world.run(world.upstream, migrate_from=world.old, dry_run=True)
    assert report["migrated"] and not world.target.exists()
    world.run(world.upstream)
    before = snapshot(world.target)
    assert world.run(commit(world.repo, {"__init__.py": "v = 2\n"}), dry_run=True)["written"] == ["__init__.py"]
    assert snapshot(world.target) == before


def test_verify_reports_differences_but_not_user_files(world, capsys):
    old_install(world)
    world.run(world.upstream, migrate_from=world.old)
    report = deploy_runtime.verify(world.target, str(world.root), repo=world.repo)
    assert report["differing"] == [] and report["user_owned"] == [PRESET] and report["matching"] == 4
    put(world.target, "utils.py", "tampered\n")
    assert deploy_runtime.verify(world.target, str(world.root), repo=world.repo)["differing"] == ["utils.py"]


@pytest.mark.parametrize(
    "where, message",
    [
        (lambda w: w.root / "elsewhere", "directly inside"),
        (lambda w: w.root / "custom_nodes" / "pack" / "nested", "directly inside"),
        (lambda w: w.root / "custom_nodes" / ".." / "out", "directly inside"),
    ],
)
def test_refused_targets(world, where, message):
    with pytest.raises(deploy_runtime.Refused, match=message):
        world.run(world.upstream, target=where(world))
    assert list((world.root / "custom_nodes").iterdir()) == []


def make_link(link, destination):
    if os.name == "nt":  # a junction needs no special privilege, unlike a symlink
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(destination)], capture_output=True, check=True)
    else:
        os.symlink(destination, link, target_is_directory=True)


def test_refuses_links_in_the_target_path_and_inside_the_target(world, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    make_link(world.target, outside)
    with pytest.raises(deploy_runtime.Refused, match="junction"):
        world.run(world.upstream)
    os.rmdir(world.target) if os.name == "nt" else os.unlink(world.target)

    world.run(world.upstream)
    second = commit(world.repo, {"web/app.js": "let a = 2;\n"})
    (world.target / "web" / "app.js").unlink()
    (world.target / "web").rmdir()
    make_link(world.target / "web", outside)
    with pytest.raises(deploy_runtime.Refused, match="junction"):
        world.run(second)
    assert list(outside.iterdir()) == []


def test_other_refusals(world):
    with pytest.raises(deploy_runtime.Refused, match="unknown commit"):
        world.run("0" * 40)
    with pytest.raises(deploy_runtime.Refused, match="COMFYUI_ROOT"):
        deploy_runtime.deploy(world.upstream, world.target, None, repo=world.repo)
    put(world.repo, "utils.py", "not committed\n")  # the working tree is not the source
    world.run(world.upstream, dry_run=True)
    git(world.repo, "checkout", "-q", "--", "utils.py")
    git(world.repo, "checkout", "-q", "-b", "side")
    unaccepted = commit(world.repo, {"utils.py": "u = 'side'\n"})
    with pytest.raises(deploy_runtime.Refused, match="not an accepted commit"):
        world.run(unaccepted)
    world.target.mkdir()
    put(world.target, "mine.txt", "x")
    with pytest.raises(deploy_runtime.Refused, match="not deployed by this script"):
        world.run(world.upstream)
    with pytest.raises(deploy_runtime.Refused, match="only by the first deployment"):
        world.run(world.upstream, migrate_from=world.old)
    assert snapshot(world.target) == {"mine.txt": b"x"}


def test_command_line_exit_codes(world, capsys):
    environ = {"COMFYUI_ROOT": str(world.root)}
    assert deploy_runtime.main(["--target", str(world.target)], environ) == deploy_runtime.EXIT_REFUSED
    assert deploy_runtime.main(["--target", str(world.old), "--verify"], environ) == deploy_runtime.EXIT_REFUSED
    assert "refused:" in capsys.readouterr().out


def test_every_runtime_path_exists_and_the_notice_ships_with_the_license():
    assert {"LICENSE", "NOTICE.md"} <= set(deploy_runtime.RUNTIME_PATHS)
    missing = [name for name in deploy_runtime.RUNTIME_PATHS if not (REPO_ROOT / name).exists()]
    assert missing == []
