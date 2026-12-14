"""Deploy the runtime files of a committed revision into a ComfyUI custom_nodes folder.

The files come from `git archive`, never from the working tree. A manifest in the target records what
was written, so that a redeployment replaces only files that are still as this script left them. Files
the user changed or added, and files the package wrote at import, are never overwritten, moved or
deleted.

    deploy_runtime.py --commit <hash> --target <dir> [--migrate-from <dir>] [--dry-run]
    deploy_runtime.py --verify --target <dir>

`COMFYUI_ROOT` must be set: the target has to be a folder directly inside its custom_nodes.

Exit codes: 0 done, 1 failed (also: --verify found a difference), 2 refused.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
EXIT_DONE, EXIT_FAILED, EXIT_REFUSED = 0, 1, 2
# The last upstream commit: its bundled presets are what an existing install started from.
UPSTREAM_COMMIT = "7048e8423ad7d1a6a52119d0d4870c2b7fc2885f"  # pragma: allowlist secret
ACCEPTED_BRANCH = "dev/filmhouse"  # only commits on this branch have been reviewed and accepted
RUNTIME_PATHS = (
    "__init__.py",
    "Orion4D_FXMax.py",
    "_host.py",
    "color_fx_common.py",
    "color_fx_torch.py",
    "fxmax_schema.py",
    "preset_store.py",
    "utils.py",
    "web",
    "presets",
    "LICENSE",
    "README.md",
    "pyproject.toml",
    "requirements.txt",
)
MANIFEST = ".filmhouse_deploy.json"
# Older code wrote this preset at import, so migrating it would only mark it as user data.
REWRITTEN_AT_IMPORT = ("presets/filters_film_grain/Vintage Lens.json",)
FORBIDDEN_TARGET = "orion4d_fxmax"
STAGING_SUFFIX = ".staging.disabled"  # ComfyUI does not load a custom node folder ending ".disabled"


class Refused(Exception):
    """The request is not allowed; nothing was written."""


class Failed(Exception):
    pass


# ---------------------------------------------------------------- source


def git(repo: Path, *args: str) -> bytes:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, check=False)
    if result.returncode != 0:
        raise Failed(f"git {args[0]} failed: {result.stderr.decode('utf-8', 'replace').strip()}")
    return result.stdout


def resolve_commit(repo: Path, commit: str) -> str:
    command = ["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", "--end-of-options", f"{commit}^{{commit}}"]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise Refused(f"unknown commit: {commit}")
    return result.stdout.strip()


def check_accepted(repo: Path, commit: str) -> None:
    command = ["git", "-C", str(repo), "merge-base", "--is-ancestor", commit, f"refs/heads/{ACCEPTED_BRANCH}"]
    if subprocess.run(command, capture_output=True, check=False).returncode != 0:
        raise Refused(f"{commit} is not an accepted commit: it is not on {ACCEPTED_BRANCH}")


def archive_files(repo: Path, commit: str, paths: tuple[str, ...]) -> dict[str, bytes]:
    """The files of `commit` under `paths`, as committed (no line-ending conversion)."""
    present = [p for p in paths if git(repo, "ls-tree", "--name-only", commit, "--", p).strip()]
    data = git(
        repo, "-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive", "--format=tar", commit, "--", *present
    )
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        return {member.name: archive.extractfile(member).read() for member in archive if member.isfile()}


def runtime_files(repo: Path, commit: str) -> dict[str, bytes]:
    files = archive_files(repo, commit, RUNTIME_PATHS)
    if "__init__.py" not in files:
        raise Refused(f"{commit} has no __init__.py")
    return files


# ---------------------------------------------------------------- target


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_link(path: Path) -> bool:
    return os.path.islink(path) or os.path.isjunction(path)


def check_no_link(path: Path) -> None:
    """Refuse a symlink or junction anywhere in `path`: it could lead the writes somewhere else."""
    for part in (path, *path.parents):
        if is_link(part):
            raise Refused(f"symlink or junction in the path: {part}")


def check_target(target: Path, comfyui_root: str | None) -> Path:
    if not comfyui_root:
        raise Refused("set COMFYUI_ROOT")
    target = Path(os.path.abspath(target))
    custom_nodes = Path(os.path.abspath(comfyui_root)) / "custom_nodes"
    if os.path.normcase(target.parent) != os.path.normcase(custom_nodes):
        raise Refused(f"the target must be a folder directly inside {custom_nodes}")
    if target.name.rstrip(" .").casefold() == FORBIDDEN_TARGET:
        raise Refused(f"the target must not be the old install ({target.name})")
    check_no_link(target)
    return target


def read_manifest(target: Path) -> dict:
    path = target / MANIFEST
    check_no_link(path)
    if not path.is_file():
        raise Refused(f"{target} exists and has no {MANIFEST}: it was not deployed by this script")
    return json.loads(path.read_text(encoding="utf-8"))


def write_manifest(folder: Path, commit: str, files: dict) -> None:
    text = json.dumps({"commit": commit, "files": dict(sorted(files.items()))}, indent=2, ensure_ascii=False)
    temporary = folder / f"{MANIFEST}.tmp"
    temporary.write_text(text + "\n", encoding="utf-8", newline="\n")
    os.replace(temporary, folder / MANIFEST)


def write_file(folder: Path, relative: str, data: bytes) -> None:
    path = folder / relative
    check_no_link(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    if sha256(path.read_bytes()) != sha256(data):
        raise Failed(f"hash of {relative} differs after writing")


def files_in(folder: Path) -> list[str]:
    found = []
    for directory, names, files in os.walk(folder):  # does not follow links
        names[:] = [name for name in names if name != "__pycache__"]
        found += [Path(directory, name).relative_to(folder).as_posix() for name in files]
    return sorted(name for name in found if name != MANIFEST)


# ---------------------------------------------------------------- migration


def same_preset(old: bytes, bundled: bytes | None) -> bool:
    """Equal settings; layout and line endings do not count."""
    if bundled is None:
        return False
    try:
        return json.loads(old.decode("utf-8-sig")) == json.loads(bundled.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return old == bundled


def presets_to_migrate(repo: Path, source: Path, upstream: str) -> dict[str, bytes]:
    """Presets of the old install that the user added or changed. The source is only read."""
    presets = source / "presets"
    if not presets.is_dir():
        raise Refused(f"no presets folder in {source}")
    check_no_link(Path(os.path.abspath(presets)))
    bundled = archive_files(repo, resolve_commit(repo, upstream), ("presets",))
    # A source's own manifest describes its files, not those of the revision being deployed.
    skipped = {name.casefold() for name in (*REWRITTEN_AT_IMPORT, "presets/bundled_manifest.json")}
    selected = {}
    for path in sorted(presets.rglob("*.json")):
        relative = path.relative_to(source).as_posix()
        if relative.casefold() in skipped:
            continue
        check_no_link(Path(os.path.abspath(path)))
        data = path.read_bytes()
        if not same_preset(data, bundled.get(relative)):
            selected[relative] = data
    return selected


# ---------------------------------------------------------------- deploy


def first_deploy(target: Path, commit: str, files: dict, migrated: dict, dry_run: bool) -> dict:
    entries = {name: {"sha256": sha256(data)} for name, data in files.items()}
    entries.update({name: {"sha256": sha256(data), "user": True} for name, data in migrated.items()})
    report = {"written": sorted(set(files) - set(migrated)), "migrated": sorted(migrated)}
    if dry_run:
        return report
    staging = target.with_name(target.name + STAGING_SUFFIX)
    if os.path.lexists(staging):
        raise Refused(f"{staging} is left over from an interrupted run: inspect and remove it first")
    staging.mkdir()
    try:
        for name, data in {**files, **migrated}.items():
            write_file(staging, name, data)
        write_manifest(staging, commit, entries)
        os.rename(staging, target)  # the target appears complete or not at all
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)  # created by this call, so it holds nothing of the user's
        raise
    return report


def redeploy(target: Path, commit: str, files: dict, dry_run: bool) -> dict:
    previous = read_manifest(target)["files"]
    report = {"written": [], "removed": [], "kept_user": [], "kept_deleted": [], "added_by_user": []}
    entries = {}
    writes, removals = {}, []
    for name in sorted(set(previous) | set(files)):
        entry, data, path = previous.get(name), files.get(name), target / name
        check_no_link(path)
        current = sha256(path.read_bytes()) if path.is_file() else None
        if entry and entry.get("user"):
            entries[name] = entry
            report["kept_user"].append(name)
        elif data is None:  # no longer in the revision
            if current == entry["sha256"]:
                removals.append(path)
                report["removed"].append(name)
            elif current is not None:
                entries[name] = entry
                report["kept_user"].append(name)
        elif current is None and entry and name.startswith("presets/"):
            entries[name] = entry  # a preset the user deleted stays deleted
            report["kept_deleted"].append(name)
        elif current is None or current == sha256(data) or (entry and current == entry["sha256"]):
            # A file that already has the new content needs no write; this also finishes an interrupted run.
            if current != sha256(data):
                writes[name] = data
                report["written"].append(name)
            entries[name] = {"sha256": sha256(data)}
        else:  # changed by the user, or a user file where the revision now has one
            if entry:
                entries[name] = entry
            report["kept_user"].append(name)
    known = set(previous) | set(files)
    report["added_by_user"] = [name for name in files_in(target) if name not in known]
    if not dry_run:
        for name, data in writes.items():
            write_file(target, name, data)
        for path in removals:
            path.unlink()
        write_manifest(target, commit, entries)
    return report


def deploy(
    commit: str,
    target: Path,
    comfyui_root: str | None,
    migrate_from: Path | None = None,
    dry_run: bool = False,
    repo: Path = REPO_ROOT,
    upstream: str = UPSTREAM_COMMIT,
) -> dict:
    target = check_target(target, comfyui_root)
    full = resolve_commit(repo, commit)
    check_accepted(repo, full)
    files = runtime_files(repo, full)
    if os.path.lexists(target):
        if migrate_from is not None:
            raise Refused("presets are migrated only by the first deployment")
        return {"commit": full, "mode": "redeploy", "dry_run": dry_run, **redeploy(target, full, files, dry_run)}
    migrated = {}
    if migrate_from is not None:
        if os.path.normcase(os.path.abspath(migrate_from)) == os.path.normcase(target):
            raise Refused("--migrate-from is the target")
        migrated = presets_to_migrate(repo, Path(migrate_from), upstream)
    report = first_deploy(target, full, files, migrated, dry_run)
    return {"commit": full, "mode": "first", "dry_run": dry_run, **report}


def verify(target: Path, comfyui_root: str | None, repo: Path = REPO_ROOT) -> dict:
    """Compare the deployed bundled files with the deployed commit. Read-only."""
    target = check_target(target, comfyui_root)
    manifest = read_manifest(target)
    files = runtime_files(repo, resolve_commit(repo, manifest["commit"]))
    report = {"commit": manifest["commit"], "matching": 0, "user_owned": [], "differing": []}
    for name, data in sorted(files.items()):
        path = target / name
        check_no_link(path)
        if manifest["files"].get(name, {}).get("user"):
            report["user_owned"].append(name)
        elif path.is_file() and sha256(path.read_bytes()) == sha256(data):
            report["matching"] += 1
        else:
            report["differing"].append(name)
    return report


def main(argv: list[str] | None = None, environ: dict | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--commit", help="the accepted commit to deploy")
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--migrate-from", type=Path, help="old install whose own presets are copied (first run only)")
    parser.add_argument("--dry-run", action="store_true", help="report what would happen and write nothing")
    parser.add_argument("--verify", action="store_true", help="compare the target with its deployed commit")
    options = parser.parse_args(argv)
    environ = os.environ if environ is None else environ
    root = environ.get("COMFYUI_ROOT")
    try:
        if options.verify:
            report = verify(options.target, root)
            code = EXIT_FAILED if report["differing"] else EXIT_DONE
        else:
            if not options.commit:
                raise Refused("--commit is required")
            report = deploy(options.commit, options.target, root, options.migrate_from, options.dry_run)
            code = EXIT_DONE
    except Refused as error:
        print(f"refused: {error}")
        return EXIT_REFUSED
    except (Failed, OSError, ValueError, KeyError) as error:
        print(f"failed: {type(error).__name__}: {error}")
        return EXIT_FAILED
    text = json.dumps(report, indent=2, ensure_ascii=False)
    sys.stdout.buffer.write((text + "\n").encode("utf-8"))  # preset names may not fit the console code page
    return code


if __name__ == "__main__":
    raise SystemExit(main())
