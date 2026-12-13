"""Preset files: the bundled presets of the package, read only, and the user's own.

Plain file handling: no torch and no ComfyUI, and every folder is passed in. `package` is the
package's `presets` folder; `home` is <user directory>/default/filmhouse, or None without one.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import secrets
import threading
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

LOG = logging.getLogger(__name__)

MANIFEST_NAME = "bundled_manifest.json"  # in `package`: the digest of every shipped preset
MARKER_NAME = "migration-v1.json"  # in `home`: what was copied there, and that it is done
MAX_NAME = 80
MAX_USER_PRESETS = 500  # per node type
_DEVICE_STEMS = frozenset(
    {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"}
    | {f"{port}{digit}" for port in ("COM", "LPT") for digit in "0123456789¹²³"}
)


class PresetError(Exception):
    """A refused request; `status` is what a route answers with."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Unreadable(Exception):
    """Not a readable JSON object."""


@dataclass(frozen=True)
class Entry:
    name: str
    source: str  # "default" (in memory), "bundled", "package" (not migrated yet) or "user"
    path: Path | None  # None for "default"
    overrides_bundled: bool = False


# ---------------------------------------------------------------- names and paths


def safe_name(name: str) -> str:
    name = str(name or "").strip()
    name = re.sub(r"[\\/:*?\"<>|\x00-\x1f]+", "_", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return name[:MAX_NAME] or "Custom"


def checked_name(name: str) -> str:
    """`name` as a file stem. Refused here, on the text alone, when it could leave its folder or open
    a device: a refused name never becomes a path."""
    safe = safe_name(name)
    stem = safe.split(".")[0].rstrip().upper()
    if safe in (".", "..") or any(character in safe for character in "/\\:") or stem in _DEVICE_STEMS:
        raise PresetError(f"'{safe}' cannot be used as a preset name.")
    return safe


def key_of(name: str) -> str:
    """Names that would open the same file on this system share a key."""
    return os.path.normcase(safe_name(name))


def confined(path: Path, folder: Path) -> bool:
    """With links resolved, `path` is directly inside `folder`."""
    return path.resolve().parent == folder.resolve()


def _accepted(name: str) -> bool:
    try:
        checked_name(name)
    except PresetError:
        return False
    return True


def _usable(path: Path) -> bool:
    return _accepted(path.stem) and path.is_file() and confined(path, path.parent)


def preset_files(folder: Path) -> list[Path]:
    """The preset files of a folder. A link that leads out of the folder is not one."""
    return [path for path in sorted(folder.glob("*.json"), key=lambda p: p.name.lower()) if _usable(path)]


# ---------------------------------------------------------------- content


def parse(data: bytes) -> dict:
    try:
        value = json.loads(data.decode("utf-8-sig"))
    except (ValueError, RecursionError) as error:  # UnicodeDecodeError is a ValueError
        raise Unreadable(str(error)) from error
    if not isinstance(value, dict):
        raise Unreadable("not a JSON object")
    return value


def read(path: Path) -> dict:
    try:
        data = path.read_bytes()
    except OSError as error:
        raise Unreadable(type(error).__name__) from error
    return parse(data)


def digest(settings: dict) -> str:
    """Of normalized settings, so that line endings, layout and left-out defaults do not count."""
    stable = json.dumps(settings, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(stable.encode("utf-8")).hexdigest()


def manifest(package: Path) -> dict[str, dict[str, str]]:
    """Folder -> preset name -> digest, of the shipped presets."""
    files = read(package / MANIFEST_NAME).get("files")
    if not isinstance(files, dict):
        raise Unreadable("the manifest names no files")
    return files


# ---------------------------------------------------------------- the one list of names


def index(package: Path, home: Path | None, folder: str, defaults: Iterable[str]) -> dict[str, Entry]:
    """Every preset of one node type by key_of(name): the defaults first, then the others by name.

    A later layer replaces an earlier one (in-memory default, package file, user file) and keeps its
    spelling. A package file that was not shipped counts only until the migration has copied it:
    afterwards the user's copy is the preset, and deleting that must not bring the old file back.
    """
    try:
        shipped = {key_of(name) for name in manifest(package).get(folder, {})}
    except Unreadable:
        shipped = set()
    migrated = home is not None and (home / MARKER_NAME).is_file()
    entries = {key_of(name): Entry(name, "default", None) for name in defaults}
    leading = list(entries)

    def put(path: Path, source: str) -> None:
        key = key_of(path.stem)
        under = entries.get(key)
        overrides = source == "user" and under is not None and under.source in ("default", "bundled")
        entries[key] = Entry(under.name if under else path.stem, source, path, overrides)

    for path in preset_files(package / folder):
        if key_of(path.stem) in shipped:
            put(path, "bundled")
        elif not migrated:
            put(path, "package")
    if home is not None:
        for path in preset_files(home / "presets" / folder):
            put(path, "user")
    rest = sorted(set(entries) - set(leading), key=lambda key: (entries[key].name.lower(), key))
    return {key: entries[key] for key in leading + rest}


# ---------------------------------------------------------------- writes: the user folder only


def _temporary(target: Path) -> Path:
    return target.with_name(f"{target.stem}.{secrets.token_hex(8)}.tmp")


def _replace(target: Path, payload: dict) -> None:
    """Write `target` whole or not at all."""
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = _temporary(target)
    try:
        temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def save(home: Path | None, folder: str, name: str, settings: dict) -> str:
    """Write a preset of the user's; a bundled preset of that name stays as it is, underneath."""
    safe = checked_name(name)
    if home is None:
        raise PresetError("There is no ComfyUI user directory, so presets cannot be saved.", 409)
    directory = home / "presets" / folder
    target = directory / f"{safe}.json"
    if not confined(target, directory):
        raise PresetError(f"'{safe}' leads out of the preset folder.", 409)
    if not target.exists() and len(preset_files(directory)) >= MAX_USER_PRESETS:
        raise PresetError(f"There are already {MAX_USER_PRESETS} presets for this node.", 409)
    _replace(target, settings)
    return safe


def delete(entry: Entry | None) -> None:
    """Remove a preset of the user's. Nothing else is ever removed: a bundled file is read only, and a
    package file that is not migrated yet may be the only copy of the user's data."""
    if entry is None:
        return
    if entry.source == "package":
        raise PresetError(f"'{entry.name}' is still in the package folder and cannot be deleted.", 409)
    if entry.source != "user":
        raise PresetError(f"'{entry.name}' is a built-in preset and cannot be deleted.", 409)
    entry.path.unlink(missing_ok=True)


# ---------------------------------------------------------------- one-time copy out of the package
#
# Copy only. The package files may be the only copy of the user's data: never delete, move or rewrite a
# source, and never replace a file that is already in the user folder.

_migration_lock = threading.Lock()  # a route and a node execution can ask at the same time
_migration_failed: set[Path] = set()


def migrate_once(package: Path, home: Path, folders: dict[str, str], digest_of: Callable[[dict, str], str]) -> None:
    """Copy the user's presets from `package` to `home`, once. `folders` is node type -> folder;
    `digest_of(settings, node_type)` is what the manifest holds. A failure leaves no marker and is
    tried again by the next process."""
    marker = home / MARKER_NAME
    if marker.is_file():
        return
    with _migration_lock:
        if marker.is_file() or marker in _migration_failed:
            return
        try:
            actions = _copy_user_presets(package, home, folders, digest_of)
            # Last: until it exists, a rerun finds the copies made so far and repeats none.
            finished = datetime.now().astimezone().isoformat(timespec="seconds")
            _replace(marker, {"version": 1, "finished": finished, "actions": actions})
        except Exception:  # a node list must never fail on this
            _migration_failed.add(marker)
            LOG.warning("FilmHouse: the presets were not copied to the user directory", exc_info=True)


def _copy_user_presets(package, home, folders, digest_of) -> list[dict]:
    """Every file of the package's preset folders that is not as shipped."""
    shipped, actions = manifest(package), []
    for node_type, folder in folders.items():
        unchanged = {key_of(name): value for name, value in shipped.get(folder, {}).items()}
        for source in sorted((package / folder).glob("*.json")):
            record = {"source": f"{folder}/{source.name}"}
            if source.is_symlink() or not source.is_file():
                actions.append({**record, "action": "skipped-link"})
                continue
            target = home / "presets" / folder
            try:
                data = source.read_bytes()
            except OSError:
                LOG.warning("FilmHouse: preset %s/%s cannot be read and was not copied", folder, source.name)
                actions.append({**record, "action": "skipped-unreadable"})
                continue
            try:
                settings = parse(data)
            except Unreadable:
                # Copied all the same: the package folder holds the only copy, and a reinstall deletes it.
                LOG.warning("FilmHouse: preset %s/%s is not a JSON object; copied as it is", folder, source.name)
                copied = _copy(data, source.stem, target, folder)
                actions.append({**record, **copied, "action": "copied-unreadable"})
                continue
            if unchanged.get(key_of(source.stem)) != digest_of(settings, node_type):
                actions.append({**record, **_copy(data, source.stem, target, folder)})
    return actions


def _names(stem: str) -> Iterator[str]:
    """The preset names a copy of `stem` may take, each at most MAX_NAME long: its own, then
    "name (migrated)", "name (migrated 2)", ... A refused name gets the numbered ones only, with its dots
    replaced: Windows reads what stands before the first dot as a device."""
    name = safe_name(stem)
    if _accepted(name):
        yield name
    else:
        name = name.replace(".", "_")
    for number in range(1, 1000):
        suffix = " (migrated)" if number == 1 else f" (migrated {number})"
        yield name[: MAX_NAME - len(suffix)].rstrip(" .") + suffix


def _copy(data: bytes, stem: str, directory: Path, folder: str) -> dict:
    name = safe_name(stem)
    directory.mkdir(parents=True, exist_ok=True)
    for candidate in _names(stem):
        target = directory / f"{candidate}.json"
        record = {"target": f"{folder}/{target.name}"}
        if _create(target, data):
            return {**record, "action": "copied" if candidate == name else "copied-renamed"}
        if confined(target, directory) and target.is_file() and target.read_bytes() == data:
            return {**record, "action": "already-copied"}
    raise OSError(f"no free name for {folder}/{name}")


def _create(target: Path, data: bytes) -> bool:
    """Write a new file, whole. False, and nothing is written, when `target` exists."""
    temporary = _temporary(target)
    try:
        temporary.write_bytes(data)
        try:
            os.link(temporary, target)  # unlike os.replace, never takes an existing name
        except FileExistsError:
            return False
        except OSError:  # a file system without hard links
            try:
                handle = target.open("xb")
            except FileExistsError:
                return False
            try:
                with handle:
                    handle.write(data)
            except BaseException:
                # This call made the file. Half of it would stay as a preset that cannot be read, under
                # the name the whole copy needs.
                target.unlink(missing_ok=True)
                raise
        return True
    finally:
        temporary.unlink(missing_ok=True)
