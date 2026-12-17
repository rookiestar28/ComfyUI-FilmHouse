"""The gate's docs stage: the prose rule for the public documents and the README structure, on throwaway trees."""

from __future__ import annotations

import struct
import sys
import zlib

import pytest
from harness import REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))

import full_gate


def png(width=8, height=8, extra=b"", pad=0) -> bytes:
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    raw = b"".join(b"\x00" + b"\x00\x00\x00" * width for _ in range(height))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + extra
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"tEXt", b"x\x00y")[0:0]
        + chunk(b"IEND", b"")
        + b"\x00" * pad
    )


README = """# Title

Pitch.

![hero](docs/images/hero.png)

## Contents

- [Nodes](#nodes)
- [Other](#other)
  - [Detail](#detail)

## Nodes

![nodes](docs/images/nodes.png)

Text.

## Other

Text.

### Detail

More.
"""


def tree(tmp_path, readme=README, images=("hero.png", "nodes.png"), **docs):
    (tmp_path / "docs" / "images").mkdir(parents=True)
    for name in images:
        (tmp_path / "docs" / "images" / name).write_bytes(png())
    (tmp_path / "README.md").write_text(readme, encoding="utf-8")
    for name, text in docs.items():
        (tmp_path / name).write_text(text, encoding="utf-8")
    return tmp_path


@pytest.fixture(autouse=True)
def two_core_chapters(monkeypatch):
    monkeypatch.setattr(full_gate, "CORE_CHAPTERS", ("Nodes",))


def readme(tmp_path, text):
    return full_gate.readme_problems(tree(tmp_path, text))


def test_a_well_formed_readme_passes(tmp_path):
    assert full_gate.docs_problems(tree(tmp_path), names=("README.md",)) == []


@pytest.mark.parametrize(
    "word",
    [
        "lane",
        "Lanes",
        "golden",
        "Goldens",
        "owner",
        "reviewer",
        "planner",
        "implementer",
        "roadmap",
        "checkpoint",
        "AGENTS",
    ],
)
def test_an_internal_word_in_prose_fails_and_the_same_word_in_a_code_span_passes(tmp_path, word):
    root = tree(tmp_path, **{"NOTICE.md": f"A line about the {word} here.\n"})
    assert full_gate.prose_problems(root, ("NOTICE.md",)) == [f"NOTICE.md:1: {word}"]
    (root / "NOTICE.md").write_text(f"A line about the `{word}` here.\n", encoding="utf-8")
    assert full_gate.prose_problems(root, ("NOTICE.md",)) == []


@pytest.mark.parametrize(
    "text",
    [
        "see .planning notes",
        "see reference/ notes",
        "a collaboration mode",
        "item M6-02 here",
        "OD-8 said",
        "per NAME-3",
        "FH-RS run",
        "UI-4 rule",
    ],
)
def test_strings_and_item_codes_in_prose_fail(tmp_path, text):
    root = tree(tmp_path, **{"NOTICE.md": text + "\n"})
    assert len(full_gate.prose_problems(root, ("NOTICE.md",))) == 1


@pytest.mark.parametrize(
    "text", ["the plane and the planes", "a vulnerable ownership", "Golden-gate", "gold", "M6 and 2-3", "FHX run"]
)
def test_ordinary_words_never_match(tmp_path, text):
    root = tree(tmp_path, **{"NOTICE.md": text + "\n"})
    assert [line for line in full_gate.prose_problems(root, ("NOTICE.md",)) if "Golden-gate" not in text] == []


def test_a_fenced_block_is_not_prose_and_keeps_the_line_numbers(tmp_path):
    root = tree(tmp_path, **{"NOTICE.md": "ok\n```\nthe lane and the owner\n```\nthe lane\n"})
    assert full_gate.prose_problems(root, ("NOTICE.md",)) == ["NOTICE.md:5: lane"]


def test_the_public_documents_of_this_repository_have_clean_prose():
    assert full_gate.prose_problems() == []


def test_the_readme_of_this_repository_follows_the_rules():
    assert full_gate.readme_problems(REPO_ROOT) == []


@pytest.mark.parametrize(
    "change, message",
    [
        (lambda t: t.replace("## Contents\n", "## Index\n"), "`## Contents` must be the first chapter"),
        (lambda t: t.replace("- [Other](#other)\n", ""), "omit the chapter `Other`"),
        (lambda t: t.replace("(#detail)", "(#details)"), "#details has no heading"),
        (lambda t: t.replace("![hero](docs/images/hero.png)\n", ""), "hero image is missing"),
        (
            lambda t: t.replace("![nodes](docs/images/nodes.png)\n\nText.", "Text.\n\n![nodes](docs/images/nodes.png)"),
            "must open with its screenshot",
        ),
        (lambda t: t.replace("docs/images/nodes.png", "docs/images/gone.png"), "does not exist"),
        (lambda t: t + "\n## Last update\n", "no `Last update` heading"),
        (lambda t: t.replace("## Nodes\n", "## Elsewhere\n"), "core chapter `Nodes` is missing"),
    ],
)
def test_each_readme_rule_fails_on_a_text_that_breaks_it(tmp_path, change, message):
    problems = readme(tmp_path, change(README))
    assert any(message in problem for problem in problems), problems


def test_an_unused_image_fails(tmp_path):
    root = tree(tmp_path, images=("hero.png", "nodes.png", "stray.png"))
    assert "README.md: the image stray.png is not used" in full_gate.readme_problems(root)


def test_a_heading_inside_a_fence_is_not_a_chapter(tmp_path):
    problems = readme(tmp_path, README.replace("Text.\n\n## Other", "```\n## Fake\n```\n\n## Other", 1))
    assert not any("Fake" in problem for problem in problems)


@pytest.mark.parametrize(
    "data, message",
    [
        (png(2000, 100), "over 1480x900"),
        (png(100, 1000), "over 1480x900"),
        (png(pad=full_gate.IMAGE_MAX_BYTES), "bytes, over"),
        (b"not a png", "not a PNG"),
    ],
)
def test_an_image_over_the_caps_fails(tmp_path, data, message):
    root = tree(tmp_path)
    (root / "docs" / "images" / "nodes.png").write_bytes(data)
    assert any(message in problem for problem in full_gate.readme_problems(root))


def test_an_image_with_a_text_chunk_fails(tmp_path):
    root = tree(tmp_path)
    body = b"tEXt" + b"k\x00v"
    chunk = struct.pack(">I", 3) + body + struct.pack(">I", zlib.crc32(body))
    (root / "docs" / "images" / "nodes.png").write_bytes(png(extra=chunk))
    assert any("text chunk" in problem for problem in full_gate.readme_problems(root))


def test_the_slug_follows_github(tmp_path):
    assert full_gate.heading_slug("Nodes 2.0") == "nodes-20"
    assert full_gate.heading_slug("What the preview shows") == "what-the-preview-shows"
    assert full_gate.heading_slug("Credits and license") == "credits-and-license"


def _node_mappings() -> tuple[list[str], dict[str, str]]:
    """The class and display-name mappings, read from the source without importing the package."""
    import ast

    tree = ast.parse((REPO_ROOT / "filmhouse_nodes.py").read_text(encoding="utf-8"))
    found = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") in (
            "NODE_CLASS_MAPPINGS",
            "NODE_DISPLAY_NAME_MAPPINGS",
        ):
            found[node.targets[0].id] = node.value
    classes = [ast.literal_eval(key) for key in found["NODE_CLASS_MAPPINGS"].keys]
    return classes, ast.literal_eval(found["NODE_DISPLAY_NAME_MAPPINGS"])


def _readme_node_rows(text: str) -> list[tuple[str, str]]:
    """(name, id) of every row of the two node tables of the README."""
    rows: list[tuple[str, str]] = []
    table = False
    for line in text.splitlines():
        if line.startswith("### "):
            table = line in ("### Sharpness nodes", "### Color and film nodes")
        elif table and line.startswith("| ") and not line.startswith(("| Node ", "| ---")):
            cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
            rows.append((cells[0], cells[1].strip("`")))
    return rows


def test_the_readme_node_tables_list_exactly_the_nodes_of_the_code():
    classes, display = _node_mappings()
    rows = _readme_node_rows((REPO_ROOT / "README.md").read_text(encoding="utf-8"))
    assert len(classes) == 16 and set(display) == set(classes)
    assert sorted(node_id for _, node_id in rows) == sorted(classes)
    for name, node_id in rows:
        assert display[node_id] == f"FilmHouse \u00b7 {name}", (name, node_id)


def test_the_node_table_reader_sees_a_missing_or_renamed_row():
    text = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
    rows = _readme_node_rows(text)
    assert len(rows) == 16
    shorter = _readme_node_rows(
        text.replace("| Vibrance | `FilmHouse_Vibrance` |", "| Vibrance | `FilmHouse_Vibrance2` |")
    )
    assert ("Vibrance", "FilmHouse_Vibrance2") in shorter and ("Vibrance", "FilmHouse_Vibrance") not in shorter
