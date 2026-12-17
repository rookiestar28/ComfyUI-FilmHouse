#!/usr/bin/env python3
"""Guard the Comfy registry publish workflow.

The registry is the source of truth: a version is published if and only if the registry has no record of
``project.version``. Git history never decides. The one exception is the very first publication: an empty
version list publishes only when the node itself is reported as not found (see ``decide_first_publication``).
Standard library only; every network access goes through ``_build_opener`` so tests run without a network.
"""

from __future__ import annotations

import argparse
import http.client
import json
import re
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO, NoReturn

# The registry node id. A test pins it equal to ``[project].name`` in pyproject.toml.
REGISTRY_NODE_ID = "comfyui-filmhouse"
REGISTRY_NODE_URL = f"https://api.comfy.org/nodes/{REGISTRY_NODE_ID}"
# GUARD: no query string on purpose. The registry lists every version, whatever its status, when ``statuses`` is
# absent; ``include_status_reason`` makes the listing hundreds of times larger (measured about 19 KB against
# 4.25 MB for a sibling package), so the size cap below would reject every real answer and fail each publish closed.
# The decision needs the version strings and nothing else. A test pins this URL as built.
REGISTRY_VERSIONS_URL = f"{REGISTRY_NODE_URL}/versions"
REQUEST_TIMEOUT_SEC = 20
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
USER_AGENT = "registry-publish-guard/1"
NODE_NOT_FOUND_MESSAGE = "Node not found"

# ``re.fullmatch`` on purpose: ``$`` would accept a trailing newline, and a newline in a value written to
# ``$GITHUB_OUTPUT`` starts a new output line.
VERSION_PATTERN = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,9}){1,3}(?:[-+][0-9A-Za-z.\-]{1,32})?")

REASON_VERSION_IN_REGISTRY = "version_in_registry"
REASON_VERSION_ABSENT = "version_absent_from_registry"
REASON_FIRST_PUBLICATION = "first_publication_node_not_found"
REASON_REGISTRY_UNAVAILABLE = "registry_unavailable"
REASON_INVALID_PROJECT_VERSION = "invalid_project_version"

EXIT_OK = 0
EXIT_LOOKUP_FAILED = 2


class RegistryLookupError(Exception):
    """The registry answer cannot be trusted. Carries a fixed detail code, never text."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def is_valid_version(value: object) -> bool:
    return isinstance(value, str) and VERSION_PATTERN.fullmatch(value) is not None


def read_project_version(path: Path) -> str:
    text = path.read_text(encoding="utf-8-sig")
    section = re.search(r"(?ms)^\[project\]\s*$\n(?P<body>.*?)(?=^\[|\Z)", text)
    if section is None:
        raise ValueError(f"missing [project] section in {path}")
    match = re.search(r"""(?m)^\s*version\s*=\s*["'](?P<version>[^"']+)["']\s*$""", section.group("body"))
    if match is None:
        raise ValueError(f"missing project.version in {path}")
    return match.group("version")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """The registry's API endpoints do not redirect: any redirect is an anomaly and fails closed."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _build_opener() -> urllib.request.OpenerDirector:
    """The single network seam; tests replace it."""
    return urllib.request.build_opener(_NoRedirectHandler)


def _read_capped(stream: BinaryIO, limit: int = MAX_RESPONSE_BYTES) -> bytes:
    data: bytes = stream.read(limit + 1)
    if len(data) > limit:
        raise RegistryLookupError("response_too_large")
    return data


def fetch(url: str, *, opener_factory: Callable[[], urllib.request.OpenerDirector] | None = None) -> tuple[int, bytes]:
    """(status, body) of one GET. HTTPS only, no redirect, body capped; anything else raises with a fixed code."""
    if not url.lower().startswith("https://"):
        raise RegistryLookupError("not_https")
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}, method="GET"
    )
    opener = (opener_factory or _build_opener)()
    try:
        with opener.open(request, timeout=REQUEST_TIMEOUT_SEC) as response:
            if not response.geturl().lower().startswith("https://"):
                raise RegistryLookupError("not_https")
            return getattr(response, "status", 0), _read_capped(response)
    except urllib.error.HTTPError as error:
        # 404 is an answer the first-publication rule reads; every other status is judged by the caller.
        try:
            return error.code, _read_capped(error)
        finally:
            error.close()
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException, ValueError) as error:
        # Only a fixed code is kept: the exception text can carry response content.
        raise RegistryLookupError("request_failed") from error


def _reject_json_constant(_name: str) -> NoReturn:
    raise ValueError("non-finite number")


def _json(body: bytes) -> object:
    try:
        return json.loads(body.decode("utf-8"), parse_constant=_reject_json_constant)
    except (UnicodeDecodeError, ValueError, RecursionError) as error:
        raise RegistryLookupError("malformed_json") from error


def parse_registry_versions(body: bytes) -> frozenset[str]:
    """Strictly parse the listing into a set of version strings (empty for an empty list), or fail closed."""
    data = _json(body)
    if not isinstance(data, list):
        raise RegistryLookupError("not_an_array")
    versions: set[str] = set()
    for element in data:
        if not isinstance(element, dict):
            raise RegistryLookupError("element_not_an_object")
        version = element.get("version")
        if not isinstance(version, str):
            raise RegistryLookupError("element_without_version")
        if not is_valid_version(version):
            raise RegistryLookupError("element_version_not_strict")
        versions.add(version)
    return frozenset(versions)


def node_is_not_found(status: int, body: bytes) -> bool:
    """True only for HTTP 404 with a JSON object whose ``message`` is exactly ``Node not found``."""
    if status != 404:
        return False
    try:
        data = _json(body)
    except RegistryLookupError:
        return False
    return isinstance(data, dict) and data.get("message") == NODE_NOT_FOUND_MESSAGE


def decide_should_publish(*, current_version: str, registry_versions: frozenset[str]) -> tuple[bool, str]:
    # GUARD: the registry decides, never ``HEAD^``. A push that carries the version bump plus later commits has a
    # ``HEAD^`` that already holds the new version, so a git comparison reports "unchanged" and silently skips the
    # release, and a manual dispatch could never recover it. Reasons are fixed codes and the version is validated
    # first because everything written to ``$GITHUB_OUTPUT`` is a ``name=value`` line: registry-derived or
    # file-derived text there could inject an extra line such as ``should_publish=true``.
    if current_version in registry_versions:
        return False, REASON_VERSION_IN_REGISTRY
    return True, REASON_VERSION_ABSENT


def decide(
    current_version: str, opener_factory: Callable[[], urllib.request.OpenerDirector] | None = None
) -> tuple[bool, str]:
    """Ask the registry. An empty version list publishes only on a first publication: in the same run the node
    lookup answers HTTP 404 with ``{"message": "Node not found"}``. Anything else raises RegistryLookupError."""
    status, body = fetch(REGISTRY_VERSIONS_URL, opener_factory=opener_factory)
    if status != 200:
        raise RegistryLookupError("unexpected_status")
    versions = parse_registry_versions(body)
    if versions:
        return decide_should_publish(current_version=current_version, registry_versions=versions)
    node_status, node_body = fetch(REGISTRY_NODE_URL, opener_factory=opener_factory)
    if not node_is_not_found(node_status, node_body):
        raise RegistryLookupError("empty_list_but_node_known")
    return True, REASON_FIRST_PUBLICATION


def _write_outputs(*, output_path: Path | None, should_publish: bool, reason: str, current_version: str) -> None:
    values = {"reason": reason, "current_version": current_version}
    for value in values.values():
        # Defense in depth behind the validation: a line break would start a new output line.
        if "\n" in value or "\r" in value:
            raise ValueError("refusing to write a multi-line output value")
    lines = [f"should_publish={'true' if should_publish else 'false'}", *(f"{k}={v}" for k, v in values.items())]
    if output_path is None:
        for line in lines:
            print(line)
        return
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("a", encoding="utf-8") as handle:
        for line in lines:
            handle.write(f"{line}\n")


def main(
    argv: list[str] | None = None, opener_factory: Callable[[], urllib.request.OpenerDirector] | None = None
) -> int:
    parser = argparse.ArgumentParser(description="Decide whether the Comfy registry publish workflow should run.")
    parser.add_argument("--pyproject", default="pyproject.toml")
    parser.add_argument("--github-output", default=None)
    args = parser.parse_args(argv)
    output_path = Path(args.github_output) if args.github_output else None

    try:
        current_version = read_project_version(Path(args.pyproject))
    except (OSError, ValueError):
        current_version = ""
    if not is_valid_version(current_version):
        _write_outputs(
            output_path=output_path, should_publish=False, reason=REASON_INVALID_PROJECT_VERSION, current_version=""
        )
        print(f"Registry publish guard: should_publish=False reason={REASON_INVALID_PROJECT_VERSION}")
        return EXIT_LOOKUP_FAILED

    try:
        should_publish, reason = decide(current_version, opener_factory)
    except RegistryLookupError as error:
        _write_outputs(
            output_path=output_path,
            should_publish=False,
            reason=REASON_REGISTRY_UNAVAILABLE,
            current_version=current_version,
        )
        print(
            f"Registry publish guard: should_publish=False reason={REASON_REGISTRY_UNAVAILABLE} "
            f"detail={error.detail} current_version={current_version}"
        )
        return EXIT_LOOKUP_FAILED

    _write_outputs(
        output_path=output_path, should_publish=should_publish, reason=reason, current_version=current_version
    )
    print(f"Registry publish guard: should_publish={should_publish} reason={reason} current_version={current_version}")
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
