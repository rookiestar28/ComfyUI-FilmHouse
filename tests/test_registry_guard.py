"""The registry publish guard decides on the registry's answer, with no network: a fake opener stands in for it."""

from __future__ import annotations

import io
import json
import re
import sys
import tomllib
import urllib.error

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import registry_publish_guard as guard

VERSIONS = guard.REGISTRY_VERSIONS_URL
NODE = guard.REGISTRY_NODE_URL
NOT_FOUND = b'{"error":"","message":"Node not found"}'


class FakeResponse:
    def __init__(self, status, body, url):
        self.status, self.body, self.url = status, body, url

    def read(self, limit=-1):
        return self.body if limit < 0 else self.body[:limit]

    def geturl(self):
        return self.url

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeOpener:
    """Answers per URL: (status, body), (status, body, final_url) or an exception. Records the URLs asked for."""

    def __init__(self, answers):
        self.answers, self.asked = answers, []

    def open(self, request, timeout=None):
        url = request.full_url
        self.asked.append(url)
        answer = self.answers[url]
        if isinstance(answer, Exception):
            raise answer
        status, body, *final = answer
        if status >= 300:  # urllib raises for every non-2xx answer (a refused redirect included)
            raise urllib.error.HTTPError(url, status, "answer", {}, io.BytesIO(body))
        return FakeResponse(status, body, final[0] if final else url)

    def factory(self):
        return lambda: self


def listing(*versions):
    return json.dumps([{"version": version, "id": "x"} for version in versions]).encode()


def decide(answers, version="1.0.0"):
    opener = FakeOpener(answers)
    return guard.decide(version, opener.factory()), opener.asked


def refused(answers, detail, version="1.0.0"):
    with pytest.raises(guard.RegistryLookupError) as caught:
        decide(answers, version)
    assert caught.value.detail == detail


def test_the_urls_and_the_node_id_are_pinned():
    assert guard.REGISTRY_VERSIONS_URL == "https://api.comfy.org/nodes/comfyui-filmhouse/versions"
    assert guard.REGISTRY_NODE_URL == "https://api.comfy.org/nodes/comfyui-filmhouse"
    name = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["name"]
    assert guard.REGISTRY_NODE_ID == name


def test_a_version_the_registry_has_is_not_published_again_and_the_node_is_not_asked():
    (result, asked) = decide({VERSIONS: (200, listing("0.9.0", "1.0.0"))})
    assert result == (False, "version_in_registry") and asked == [VERSIONS]


def test_a_new_version_among_known_ones_is_published_and_the_node_is_not_asked():
    (result, asked) = decide({VERSIONS: (200, listing("0.9.0"))})
    assert result == (True, "version_absent_from_registry") and asked == [VERSIONS]


def test_an_empty_list_publishes_only_for_a_node_the_registry_does_not_know():
    (result, asked) = decide({VERSIONS: (200, b"[]"), NODE: (404, NOT_FOUND)})
    assert result == (True, "first_publication_node_not_found") and asked == [VERSIONS, NODE]


@pytest.mark.parametrize(
    "node_answer",
    [
        (200, b"[]"),
        (200, NOT_FOUND),
        (404, b"not json"),
        (404, b'{"message":"node not found"}'),
        (404, b'{"message":"Node not found "}'),
        (404, b'{"message":["Node not found"]}'),
        (404, b'["Node not found"]'),
        (404, b"{}"),
        (404, b""),
        (410, NOT_FOUND),
        (500, NOT_FOUND),
        (302, NOT_FOUND),
        (404, b"x" * (guard.MAX_RESPONSE_BYTES + 1)),
        urllib.error.URLError("boom"),
        TimeoutError("late"),
    ],
)
def test_an_empty_list_with_any_other_node_answer_fails_closed(node_answer):
    with pytest.raises(guard.RegistryLookupError):
        decide({VERSIONS: (200, b"[]"), NODE: node_answer})


@pytest.mark.parametrize(
    "answer, detail",
    [
        ((500, b"[]"), "unexpected_status"),
        ((302, b"[]"), "unexpected_status"),
        ((404, b"[]"), "unexpected_status"),
        ((200, b"not json"), "malformed_json"),
        ((200, b"[NaN]"), "malformed_json"),
        ((200, b"{}"), "not_an_array"),
        ((200, b"[1]"), "element_not_an_object"),
        ((200, b'[{"id":"x"}]'), "element_without_version"),
        ((200, b'[{"version":1}]'), "element_without_version"),
        ((200, b'[{"version":"1.0.0\\n"}]'), "element_version_not_strict"),
        ((200, b'[{"version":"latest"}]'), "element_version_not_strict"),
        ((200, b"[" + b" " * (guard.MAX_RESPONSE_BYTES + 1) + b"]"), "response_too_large"),
        ((200, b"[]", "http://api.comfy.org/x"), "not_https"),
        (urllib.error.URLError("boom"), "request_failed"),
        (TimeoutError("late"), "request_failed"),
    ],
)
def test_the_version_list_fails_closed_on_every_anomaly(answer, detail):
    refused({VERSIONS: answer}, detail)


def test_an_address_that_is_not_https_is_refused_before_any_request():
    opener = FakeOpener({})
    with pytest.raises(guard.RegistryLookupError, match="not_https"):
        guard.fetch("http://api.comfy.org/nodes/x/versions", opener_factory=opener.factory())
    assert opener.asked == []


def test_the_real_opener_refuses_every_redirect():
    handler = guard._NoRedirectHandler()
    assert handler.redirect_request(None, None, 302, "Found", {}, "https://elsewhere.example/x") is None


def test_the_error_text_is_never_kept():
    leaked = "text-from-the-exception"
    with pytest.raises(guard.RegistryLookupError) as caught:
        decide({VERSIONS: urllib.error.URLError(leaked)})
    assert leaked not in str(caught.value) and leaked not in caught.value.detail


def write_pyproject(tmp_path, version):
    path = tmp_path / "pyproject.toml"
    path.write_text(
        f'[project]\nname = "x"\nversion = "{version}"\n\n[tool.other]\nversion = "9.9.9"\n', encoding="utf-8"
    )
    return path


def run_main(tmp_path, capsys, version, answers):
    tmp_path = tmp_path / str(len(list(tmp_path.iterdir())))  # a fresh folder per call: the output file is appended to
    tmp_path.mkdir()
    out = tmp_path / "github_output"
    code = guard.main(
        ["--pyproject", str(write_pyproject(tmp_path, version)), "--github-output", str(out)],
        FakeOpener(answers).factory(),
    )
    capsys.readouterr()
    return code, out.read_text(encoding="utf-8").splitlines()


def test_main_writes_the_decision_for_the_workflow(tmp_path, capsys):
    code, lines = run_main(tmp_path, capsys, "1.0.0", {VERSIONS: (200, b"[]"), NODE: (404, NOT_FOUND)})
    assert code == 0
    assert lines == ["should_publish=true", "reason=first_publication_node_not_found", "current_version=1.0.0"]
    code, lines = run_main(tmp_path, capsys, "1.0.0", {VERSIONS: (200, listing("1.0.0"))})
    assert code == 0 and lines == ["should_publish=false", "reason=version_in_registry", "current_version=1.0.0"]


def test_main_fails_closed_and_publishes_nothing_when_the_registry_cannot_be_trusted(tmp_path, capsys):
    code, lines = run_main(tmp_path, capsys, "1.0.0", {VERSIONS: (500, b"")})
    assert code == guard.EXIT_LOOKUP_FAILED
    assert lines == ["should_publish=false", "reason=registry_unavailable", "current_version=1.0.0"]


@pytest.mark.parametrize("version", ["1.0.0\\nshould_publish=true", "1.0.0 ", "v1", "", "1.0.0-" + "a" * 40])
def test_a_version_that_could_inject_an_output_line_is_refused_before_the_registry_is_asked(tmp_path, capsys, version):
    opener = FakeOpener({})
    out = tmp_path / "github_output"
    pyproject = tmp_path / "pyproject.toml"
    pyproject.write_text(f'[project]\nversion = "{version}"\n', encoding="utf-8")
    code = guard.main(["--pyproject", str(pyproject), "--github-output", str(out)], opener.factory())
    capsys.readouterr()
    assert code == guard.EXIT_LOOKUP_FAILED and opener.asked == []
    assert out.read_text(encoding="utf-8").splitlines() == [
        "should_publish=false",
        "reason=invalid_project_version",
        "current_version=",
    ]


def test_only_the_project_section_gives_the_version(tmp_path):
    assert guard.read_project_version(write_pyproject(tmp_path, "2.3.4")) == "2.3.4"
    assert re.fullmatch(r"\d+\.\d+\.\d+", guard.read_project_version(REPO_ROOT / "pyproject.toml"))
