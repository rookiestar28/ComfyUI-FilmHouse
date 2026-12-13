"""M2-02: the two preset layers, the copy-only migration, and what a write may not do.

Every tree here is synthetic. The layout follows an install that has user presets in several folders
and one bundled preset edited in place.
"""

from __future__ import annotations

import asyncio
import json
import sys
import threading
from pathlib import Path

import golden_cases
import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from harness import REPO_ROOT, load_package

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import make_preset_manifest

BASE = "/orion4d_fxmax"
CLARITY = "Sharpness_Clarity"
EDITED = "Soft Portrait"  # the bundled preset of the default type that the old install changed
LONG = "L" * 80
# What the old install added: folder -> names.
ADDED = {
    "Sharpness_Clarity": ["My Clarity", LONG],
    "Sharpness_Texture": ["My Texture"],
    "Sharpness_SharpnessMax": ["My Sharpness"],
    "color_fx_curves": ["My Curve", "New Preset"],
    "filters_film_grain": ["My Grain"],
}


def call(loaded, scenario):
    async def run():
        app = web.Application()
        app.add_routes(loaded.routes)
        async with TestClient(TestServer(app)) as client:
            return await scenario(client)

    return asyncio.run(run())


def put(path: Path, settings, **dump) -> bytes:
    data = settings if isinstance(settings, bytes) else json.dumps(settings, **dump).encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


def tree(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob("*") if path.is_file()}


@pytest.fixture
def store(loaded):
    loaded.core.preset_store._migration_failed.clear()
    yield loaded.core.preset_store
    loaded.core.preset_store._migration_failed.clear()


@pytest.fixture
def package(loaded, presets_dir, store):
    """The package's preset folder of this test, before anything has read it."""
    return loaded.core.PRESETS_DIR


@pytest.fixture
def user(presets_dir):
    return presets_dir


@pytest.fixture
def old_install(package):
    for folder, names in ADDED.items():
        for name in names:
            put(package / folder / f"{name}.json", {"mask_opacity": 0.25, "note": f"{folder}/{name}"})
    put(package / "Sharpness_SharpnessMax" / f"{EDITED}.json", {"sharpen_amount": 3.5})
    return package


def marker(user: Path) -> Path:
    return user.parent / "migration-v1.json"


def actions(user: Path) -> dict[str, str]:
    return {a["source"]: a["action"] for a in json.loads(marker(user).read_text(encoding="utf-8"))["actions"]}


def expected_copies() -> set[str]:
    added = {f"{folder}/{name}.json" for folder, names in ADDED.items() for name in names}
    return added | {f"Sharpness_SharpnessMax/{EDITED}.json"}


# ---------------------------------------------------------------- import, manifest


def test_import_writes_nothing(tmp_path, presets_dir):
    loaded = load_package(tmp_path / "fresh")
    shipped = {name for name in tree(REPO_ROOT / "presets")}
    assert set(tree(loaded.root / "presets")) == shipped
    assert not (tmp_path / "user").exists()


def test_manifest_matches_the_shipped_presets(loaded):
    tracked = json.loads((REPO_ROOT / "presets" / "bundled_manifest.json").read_text(encoding="utf-8"))
    assert make_preset_manifest.manifest(loaded.core, REPO_ROOT / "presets") == tracked
    for node_type, names in golden_cases.PRESET_NAMES.items():
        assert set(tracked["files"][golden_cases.PRESET_FOLDERS[node_type]]) == set(names), node_type


def test_the_digest_ignores_layout_line_endings_and_left_out_defaults(loaded, tmp_path):
    core = loaded.core
    shipped = core.preset_store.read(REPO_ROOT / "presets" / CLARITY / "Natural Clarity.json")
    full = core.normalize_settings(shipped, "clarity")
    path = tmp_path / "copy.json"
    for data in (
        json.dumps(shipped, indent=4).replace("\n", "\r\n").encode("utf-8"),
        b"\xef\xbb\xbf" + json.dumps(shipped).encode("utf-8"),
        json.dumps(full).encode("utf-8"),
    ):
        path.write_bytes(data)
        assert core._preset_digest(core.preset_store.read(path), "clarity") == core._preset_digest(shipped, "clarity")


# ---------------------------------------------------------------- the one list


def test_a_user_preset_overrides_the_bundled_one_of_its_name(loaded, package, user):
    core = loaded.core
    bundled = tree(package)
    core.save_preset("Natural Clarity", {"clarity_strength": 0.9}, "clarity")
    core.save_preset("Aardvark", {}, "clarity")
    listed = core._preset_list("clarity")
    assert listed["presets"] == ["Natural Clarity", "Soft Portrait Clarity", "Strong Local Contrast", "Aardvark"]
    assert listed["sources"]["Natural Clarity"] == {"source": "user", "overrides_bundled": True}
    assert listed["sources"]["Aardvark"] == {"source": "user", "overrides_bundled": False}
    assert listed["sources"]["Strong Local Contrast"] == {"source": "bundled", "overrides_bundled": False}
    assert core.load_preset("Natural Clarity", "clarity")["clarity_strength"] == 0.9
    assert (user / CLARITY / "Natural Clarity.json").is_file()
    assert tree(package) == bundled


@pytest.mark.skipif(sys.platform != "win32", reason="names that differ in case are two files elsewhere")
def test_a_name_that_differs_in_case_is_the_same_preset(loaded, package, user):
    core = loaded.core
    core.save_preset("natural clarity", {"clarity_strength": 0.8}, "clarity")
    listed = core._preset_list("clarity")
    assert listed["presets"][0] == "Natural Clarity" and len(listed["presets"]) == 3
    assert listed["sources"]["Natural Clarity"] == {"source": "user", "overrides_bundled": True}
    assert core.load_preset("NATURAL CLARITY", "clarity")["clarity_strength"] == 0.8


def test_a_default_without_its_file_is_served_from_memory(loaded, package):
    core = loaded.core
    (package / CLARITY / "Natural Clarity.json").unlink()
    assert core._preset_names("clarity")[0] == "Natural Clarity"
    wanted = core.normalize_settings(core.DEFAULT_PRESETS["clarity"]["Natural Clarity"], "clarity")
    assert core.load_preset("Natural Clarity", "clarity") == wanted
    assert core.preset_file_fingerprint("Natural Clarity", "clarity").startswith("clarity:default:")
    assert not (package / CLARITY / "Natural Clarity.json").exists()


def test_is_changed_follows_the_layer(loaded, package, user):
    core = loaded.core
    fingerprint = lambda: core.preset_file_fingerprint("Natural Clarity", "clarity")
    bundled = fingerprint()
    assert bundled.startswith("clarity:bundled:Natural Clarity.json:")
    core.save_preset("Natural Clarity", {"clarity_strength": 0.9}, "clarity")
    assert fingerprint().startswith("clarity:user:")
    core.delete_preset("Natural Clarity", "clarity")
    assert fingerprint() == bundled
    assert core.preset_file_fingerprint("No Such", "clarity") == "clarity:No Such:missing"


# ---------------------------------------------------------------- delete


def test_delete_removes_only_the_users_file(loaded, package, user):
    core, PresetError = loaded.core, loaded.core.preset_store.PresetError
    core.save_preset("Natural Clarity", {"clarity_strength": 0.9}, "clarity")
    before = tree(package)

    core.delete_preset("Natural Clarity", "clarity")
    assert not (user / CLARITY / "Natural Clarity.json").exists()
    assert core._preset_list("clarity")["sources"]["Natural Clarity"]["source"] == "bundled"
    with pytest.raises(PresetError, match="built-in") as refused:
        core.delete_preset("Natural Clarity", "clarity")
    assert refused.value.status == 409
    core.delete_preset("No Such", "clarity")
    core.delete_preset("CON", "clarity")
    assert tree(package) == before


def test_delete_of_a_default_that_has_no_file_is_refused(loaded, package):
    (package / CLARITY / "Natural Clarity.json").unlink()
    with pytest.raises(loaded.core.preset_store.PresetError, match="built-in"):
        loaded.core.delete_preset("Natural Clarity", "clarity")


# ---------------------------------------------------------------- migration


def test_migration_copies_the_users_presets_and_only_them(loaded, old_install, user):
    core = loaded.core
    # Not the user's: a shipped preset rewritten with other line endings, and a default as older code wrote it.
    rewritten = old_install / CLARITY / "Natural Clarity.json"
    put(rewritten, json.dumps(json.loads(rewritten.read_bytes()), indent=2).replace("\n", "\r\n").encode("utf-8"))
    lens = core.normalize_settings(core.DEFAULT_PRESETS["color_fx_film_grain"]["Vintage Lens"], "color_fx_film_grain")
    put(old_install / "filters_film_grain" / "Vintage Lens.json", lens, indent=2)
    before = tree(old_install)

    core._preset_names("clarity")

    assert tree(old_install) == before
    assert actions(user) == {source: "copied" for source in expected_copies()}
    assert set(tree(user)) == expected_copies()
    assert all((user / source).read_bytes() == before[source] for source in expected_copies())
    assert str(user.parents[3]) not in marker(user).read_text(encoding="utf-8")
    listed = core._preset_list("sharpnessmax")["sources"]
    assert listed[EDITED] == {"source": "user", "overrides_bundled": True}
    assert core.load_preset(EDITED, "sharpnessmax")["sharpen_amount"] == 3.5


def test_migration_runs_once_and_deleted_presets_stay_deleted(loaded, old_install, user):
    core = loaded.core
    core._preset_names("clarity")
    first = marker(user).read_bytes()
    core.delete_preset("My Clarity", "clarity")
    put(old_install / CLARITY / "Added Later.json", {})

    names = core._preset_names("clarity")

    # The old file is still in the package and must not come back; one added afterwards is not listed.
    assert (old_install / CLARITY / "My Clarity.json").is_file()
    assert "My Clarity" not in names and "Added Later" not in names
    assert not (user / CLARITY / "My Clarity.json").exists()
    assert marker(user).read_bytes() == first


def test_migration_never_replaces_a_users_file(loaded, old_install, user):
    mine = put(user / CLARITY / "My Clarity.json", {"clarity_strength": 0.1})
    same = put(
        user / "Sharpness_Texture" / "My Texture.json",
        (old_install / "Sharpness_Texture" / "My Texture.json").read_bytes(),
    )
    # A long name whose first "(migrated)" name is taken too.
    put(user / CLARITY / f"{LONG}.json", {"clarity_strength": 0.2})
    put(user / CLARITY / f"{'L' * 69} (migrated).json", {"clarity_strength": 0.3})
    before = tree(user)

    loaded.core._preset_names("clarity")

    after = tree(user)
    assert all(after[name] == data for name, data in before.items())
    assert after[f"{CLARITY}/My Clarity.json"] == mine and after["Sharpness_Texture/My Texture.json"] == same
    assert after[f"{CLARITY}/My Clarity (migrated).json"] == (old_install / CLARITY / "My Clarity.json").read_bytes()
    long_copy = f"{CLARITY}/{'L' * 67} (migrated 2).json"
    assert len(Path(long_copy).stem) == 80 and after[long_copy] == (old_install / CLARITY / f"{LONG}.json").read_bytes()
    done = actions(user)
    assert done[f"{CLARITY}/My Clarity.json"] == done[f"{CLARITY}/{LONG}.json"] == "copied-renamed"
    assert done["Sharpness_Texture/My Texture.json"] == "already-copied"
    assert "My Texture (migrated)" not in loaded.core._preset_names("texture")


def test_an_unreadable_file_is_copied_as_it_is(loaded, old_install, user):
    """The package folder holds its only copy, and a reinstall deletes that folder."""
    broken = put(old_install / CLARITY / "Broken.json", b"{not json")
    put(old_install / CLARITY / "Array.json", b"[1]")
    edited = put(old_install / CLARITY / "Natural Clarity.json", b'{"clarity_strength": 0.7')  # shipped name
    loaded.core._preset_names("clarity")
    done = actions(user)
    for name, data in (("Broken", broken), ("Array", b"[1]"), ("Natural Clarity", edited)):
        assert done[f"{CLARITY}/{name}.json"] == "copied-unreadable"
        assert (old_install / CLARITY / f"{name}.json").read_bytes() == data
        assert (user / CLARITY / f"{name}.json").read_bytes() == data
    listed = loaded.core._preset_list("clarity")["sources"]
    assert listed["Broken"]["source"] == "user"
    assert listed["Natural Clarity"] == {"source": "user", "overrides_bundled": True}
    message = loaded.node_class("clarity").VALIDATE_INPUTS(preset="Broken", raw_settings="")
    assert "cannot be read (its user file is not a JSON object)" in message

    loaded.core.delete_preset("Natural Clarity", "clarity")  # the built-in one is underneath
    assert loaded.core._preset_list("clarity")["sources"]["Natural Clarity"]["source"] == "bundled"


def test_a_file_that_cannot_be_opened_is_skipped_and_logged(loaded, old_install, user, monkeypatch, caplog):
    real = Path.read_bytes

    def locked(path):
        if path.name == "My Clarity.json":
            raise PermissionError("locked")
        return real(path)

    monkeypatch.setattr(Path, "read_bytes", locked)
    loaded.core._preset_names("clarity")
    assert actions(user)[f"{CLARITY}/My Clarity.json"] == "skipped-unreadable"
    assert "My Clarity.json cannot be read and was not copied" in caplog.text
    assert not (user / CLARITY / "My Clarity.json").exists()


def test_a_file_with_a_refused_name_is_copied_under_another(loaded, store, old_install, user, monkeypatch):
    # Stand-ins for device names: a real one cannot be made as a file on every system.
    monkeypatch.setattr(store, "_DEVICE_STEMS", store._DEVICE_STEMS | {"RESERVED"})
    plain = put(old_install / CLARITY / "Reserved.json", {"clarity_strength": 0.7})
    dotted = put(old_install / CLARITY / "reserved.backup.json", b"{not json")
    before = tree(old_install)

    names = loaded.core._preset_names("clarity")

    done = actions(user)
    assert done[f"{CLARITY}/Reserved.json"] == "copied-renamed"
    assert done[f"{CLARITY}/reserved.backup.json"] == "copied-unreadable"
    assert (user / CLARITY / "Reserved (migrated).json").read_bytes() == plain
    assert (user / CLARITY / "reserved_backup (migrated).json").read_bytes() == dotted
    assert "Reserved (migrated)" in names and "reserved_backup (migrated)" in names
    assert tree(old_install) == before


@pytest.mark.parametrize(
    "name", ["CON", "nul", "aux.backup", "com1.old.v2", "LPT9", "COM¹", "conin$", "AUX" + "." * 90]
)
def test_every_candidate_for_a_device_name_is_accepted(store, name):
    candidates = store._names(name)
    for _ in range(3):
        candidate = next(candidates)
        assert candidate.endswith(")") and "(migrated" in candidate and len(candidate) <= store.MAX_NAME
        assert store.checked_name(candidate) == candidate


def test_a_link_in_the_package_is_skipped(loaded, old_install, user, monkeypatch):
    real = Path.is_symlink
    monkeypatch.setattr(Path, "is_symlink", lambda self: self.name == "My Clarity.json" or real(self))
    loaded.core._preset_names("clarity")
    assert actions(user)[f"{CLARITY}/My Clarity.json"] == "skipped-link"
    assert not (user / CLARITY / "My Clarity.json").exists()


def test_an_interrupted_migration_is_finished_without_duplicates(loaded, store, old_install, user, monkeypatch):
    create, calls = store._create, []

    def crash_half_way(target, data):
        if len(calls) == len(expected_copies()) // 2:
            raise OSError("disk full")
        calls.append(target)
        return create(target, data)

    before = tree(old_install)
    monkeypatch.setattr(store, "_create", crash_half_way)
    names = loaded.core._preset_names("clarity")
    assert not marker(user).exists() and 0 < len(tree(user)) < len(expected_copies())
    # The list is whole anyway, and nothing is retried in this process.
    assert "My Clarity" in names and LONG in names
    monkeypatch.setattr(store, "_create", create)
    loaded.core._preset_names("clarity")
    assert not marker(user).exists()

    store._migration_failed.clear()  # the next process
    loaded.core._preset_names("clarity")

    assert set(tree(user)) == expected_copies()
    assert set(actions(user).values()) == {"copied", "already-copied"}
    assert tree(old_install) == before


def test_concurrent_first_uses_migrate_once(loaded, store, old_install, user, monkeypatch):
    create, writes = store._create, []
    monkeypatch.setattr(store, "_create", lambda target, data: writes.append(target) or create(target, data))
    threads = [threading.Thread(target=loaded.core._preset_names, args=("clarity",)) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    assert len(writes) == len(expected_copies())
    assert set(tree(user)) == expected_copies()


def test_migration_without_hard_links_still_replaces_nothing(loaded, store, old_install, user, monkeypatch):
    def no_links(source, target):
        raise OSError("not supported")

    monkeypatch.setattr(store.os, "link", no_links)
    mine = put(user / CLARITY / "My Clarity.json", {"clarity_strength": 0.1})
    loaded.core._preset_names("clarity")
    assert (user / CLARITY / "My Clarity.json").read_bytes() == mine
    assert (user / CLARITY / "My Clarity (migrated).json").is_file()
    assert not [name for name in tree(user) if name.endswith(".tmp")]


def test_a_write_that_fails_without_hard_links_leaves_no_half_file(loaded, store, old_install, user, monkeypatch):
    real = Path.open

    def no_links(source, target):
        raise OSError("not supported")

    class Full:
        def __init__(self, handle):
            self.handle = handle

        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            self.handle.close()

        def write(self, data):
            self.handle.write(data[: len(data) // 2])
            raise OSError("disk full")

    def opened(path, mode="r", *args, **kwargs):
        handle = real(path, mode, *args, **kwargs)
        return Full(handle) if mode == "xb" else handle

    with monkeypatch.context() as patched:
        patched.setattr(store.os, "link", no_links)
        patched.setattr(Path, "open", opened)
        loaded.core._preset_names("clarity")
    assert not marker(user).exists() and not tree(user)

    store._migration_failed.clear()  # the next process
    loaded.core._preset_names("clarity")
    assert set(tree(user)) == expected_copies()


def test_without_a_user_directory_nothing_is_written(loaded, old_install, user, monkeypatch):
    core = loaded.core
    monkeypatch.setitem(sys.modules, "folder_paths", None)  # importing it fails
    before = tree(old_install)
    names = core._preset_names("clarity")
    assert "My Clarity" in names
    assert core.load_preset("My Clarity", "clarity")["mask_opacity"] == 0.25
    for action in (lambda: core.save_preset("P", {}, "clarity"), lambda: core.delete_preset("My Clarity", "clarity")):
        with pytest.raises(core.preset_store.PresetError) as refused:
            action()
        assert refused.value.status == 409
    assert tree(old_install) == before and not user.exists()


# ---------------------------------------------------------------- names, paths, caps


@pytest.mark.parametrize("name", ["CON", "nul", "aux.backup", "com1", "LPT9", "COM¹", "conin$"])
def test_a_device_name_is_refused_before_any_file(loaded, package, user, monkeypatch, name):
    core = loaded.core

    def touched(*_args, **_kwargs):
        raise AssertionError("the filesystem was touched")

    # The patches end before pytest looks at what was raised: it needs Path itself.
    with pytest.raises(core.preset_store.PresetError, match="cannot be used"), monkeypatch.context() as patched:
        for method in ("resolve", "exists", "mkdir", "write_text"):
            patched.setattr(Path, method, touched)
        core.preset_store.save(user.parent, CLARITY, name, {})


@pytest.mark.parametrize(
    "name, stem", [("v1..2", "v1..2"), ("../../evil", "_.._evil"), ("C:\\x", "C_x"), ("\\\\host\\share", "_host_share")]
)
def test_a_saved_name_stays_in_the_users_folder(loaded, package, user, name, stem):
    assert loaded.core.save_preset(name, {}, "clarity") == stem
    assert set(tree(user)) == {f"{CLARITY}/{stem}.json"}


def test_a_path_that_leads_out_of_its_folder_is_not_used(loaded, package, user, monkeypatch, store, tmp_path):
    assert store.confined(tmp_path / "a" / "x.json", tmp_path / "a")
    assert not store.confined(tmp_path / "a" / ".." / "x.json", tmp_path / "a")
    loaded.core.save_preset("Linked", {}, "clarity")
    real = store.confined
    monkeypatch.setattr(store, "confined", lambda path, folder: path.name != "Linked.json" and real(path, folder))
    assert "Linked" not in loaded.core._preset_names("clarity")
    with pytest.raises(store.PresetError, match="leads out"):
        loaded.core.save_preset("Linked", {}, "clarity")


def test_a_folder_holds_at_most_500_user_presets(loaded, store, package, monkeypatch):
    assert store.MAX_USER_PRESETS == 500
    monkeypatch.setattr(store, "MAX_USER_PRESETS", 2)
    core = loaded.core
    core.save_preset("A", {}, "clarity")
    core.save_preset("B", {}, "clarity")
    core.save_preset("A", {"clarity_strength": 0.9}, "clarity")
    with pytest.raises(store.PresetError) as refused:
        core.save_preset("C", {}, "clarity")
    assert refused.value.status == 409
    core.save_preset("C", {}, "texture")


def test_a_save_leaves_no_temporary_file(loaded, package, user):
    loaded.core.save_preset("P", {}, "clarity")
    loaded.core.save_preset("P", {"clarity_strength": 0.9}, "clarity")
    assert set(tree(user)) == {f"{CLARITY}/P.json"}


# ---------------------------------------------------------------- an unreadable preset


@pytest.mark.parametrize("layer", ["user", "bundled"])
def test_an_unreadable_preset_is_refused_not_replaced(loaded, package, user, layer):
    core = loaded.core
    node = loaded.node_class("clarity")
    core._preset_names("clarity")  # the migration has run
    folder = user if layer == "user" else package
    put(folder / CLARITY / "Natural Clarity.json", b"{broken")
    message = node.VALIDATE_INPUTS(preset="Natural Clarity", raw_settings="")
    assert message == (
        f"FilmHouse: preset 'Natural Clarity' for Clarity cannot be read (its {layer} file is not a JSON object), "
        "and the workflow has no embedded settings for it."
    )
    assert str(user.parents[3]) not in message
    with pytest.raises(ValueError, match="cannot be read"):
        core.resolve_node_settings("Natural Clarity", "", "clarity")
    embedded = golden_cases.raw_settings("clarity", "Natural Clarity", {"clarity_strength": 0.5})
    assert node.VALIDATE_INPUTS(preset="Natural Clarity", raw_settings=embedded) is True

    async def scenario(client):
        return await (await client.get(f"{BASE}/preset/clarity/Natural Clarity")).json()

    answer = call(loaded, scenario)
    assert answer["fallback"] is True and answer["substituted"] == "Natural Clarity"
    default = core.DEFAULT_PRESETS["clarity"]["Natural Clarity"]
    assert answer["settings"] == core.normalize_settings(default, "clarity")


def test_a_package_file_that_is_not_copied_yet_is_named_as_such(loaded, package, user, monkeypatch):
    monkeypatch.setitem(sys.modules, "folder_paths", None)  # no user directory, so nothing is copied
    put(package / CLARITY / "Mine.json", b"{broken")
    message = loaded.node_class("clarity").VALIDATE_INPUTS(preset="Mine", raw_settings="")
    assert "cannot be read (its package file is not a JSON object)" in message


def test_a_render_looks_the_preset_up_once(loaded, package, user, monkeypatch):
    """A route can delete the preset while a render reads it."""
    core = loaded.core
    core.save_preset("Gone Soon", {"clarity_strength": 0.9}, "clarity")
    real, calls = core._find_preset, []

    def then_deleted(name, node_type):
        calls.append(name)
        return real(name, node_type) if len(calls) == 1 else None

    monkeypatch.setattr(core, "_find_preset", then_deleted)
    assert core.resolve_node_settings("Gone Soon", "", "clarity")["clarity_strength"] == 0.9
    assert calls == ["Gone Soon"]


# ---------------------------------------------------------------- routes


def test_the_body_of_a_save_is_capped(loaded, package, user):
    limit = loaded.core.MAX_PRESET_BODY
    assert limit == 64 * 1024

    def body(length):
        frame = len(json.dumps({"settings": {"pad": ""}}))
        return json.dumps({"settings": {"pad": "x" * (length - frame)}}).encode()

    async def scenario(client):
        over = await client.post(f"{BASE}/preset/clarity/Big", data=body(limit + 1))
        at = await client.post(f"{BASE}/preset/clarity/Full", data=body(limit))
        return over.status, at.status

    assert call(loaded, scenario) == (413, 200)
    assert set(tree(user)) == {f"{CLARITY}/Full.json"}


def test_a_write_to_an_unknown_node_type_acts_on_nothing(loaded, package, user):
    loaded.core.save_preset("Keep", {}, "sharpnessmax")

    async def scenario(client):
        post = await client.post(f"{BASE}/preset/nonsense/Keep", json={"settings": {"sharpen_amount": 3.0}})
        delete = await client.delete(f"{BASE}/preset/nonsense/Keep")
        read = await client.get(f"{BASE}/presets/nonsense")
        return post.status, delete.status, (await read.json())["node_type"]

    before = tree(user)
    assert call(loaded, scenario) == (404, 404, "sharpnessmax")
    assert tree(user) == before


def test_the_routes_answer_refusals_with_their_status(loaded, package, user):
    async def scenario(client):
        device = await client.post(f"{BASE}/preset/clarity/CON", json={})
        bundled = await client.delete(f"{BASE}/preset/Soft Portrait")
        listing = await (await client.get(f"{BASE}/presets")).json()
        return device.status, bundled.status, listing["sources"]["Soft Portrait"]

    assert call(loaded, scenario) == (400, 409, {"source": "bundled", "overrides_bundled": False})
    assert not user.exists() or not tree(user)


def test_a_copy_of_the_package_without_its_manifest_copies_nothing(loaded, old_install, user):
    """Without the manifest every shipped file would look like the user's."""
    (old_install / "bundled_manifest.json").unlink()
    before = tree(old_install)
    assert "My Clarity" in loaded.core._preset_names("clarity")
    assert not marker(user).exists() and not user.exists()
    assert tree(old_install) == before
