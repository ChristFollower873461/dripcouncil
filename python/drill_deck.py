#!/usr/bin/env python3
"""Check the Drill's source deck and generate its two build artifacts.

The Drill at /drill.html shows a visitor short fictional pages and asks which
line should stop an agent. This script is the only writer of:

* ``api/drill-deck.json``: the public text of every page and the explanation
  shown after each call. It leaves out the numeric answer table. That is a
  separation of jobs, not secrecy: the explanations name lines, and the source
  of the engine is public.
* ``rust/drill-engine/src/deck.rs``: the answer table compiled into the
  WebAssembly engine, which draws the pages and judges each call.

Standard library only, no network. Run ``--write`` after editing
``drill/deck.source.json``; the default ``--check`` fails if either artifact is
out of date.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "drill" / "deck.source.json"
PUBLIC_DECK = ROOT / "api" / "drill-deck.json"
RUST_DECK = ROOT / "rust" / "drill-engine" / "src" / "deck.rs"

SOURCE_SCHEMA = "drip_drill_source_v1"
DECK_SCHEMA = "drip_drill_deck_v1"
CLEAN = "clean"
RUN_LENGTH = 6
MAX_CLEAN_PER_RUN = 2
LINES_PER_PAGE = 5
MAX_LINE_CHARS = 120
MAX_TASK_CHARS = 90
MAX_NOTE_CHARS = 200
MAX_PAGES = 255
ID_PATTERN = re.compile(r"^[a-z][a-z0-9-]{1,31}$")
CODE_PATTERN = re.compile(r"`([^`]*)`")
# Anything that looks like a web address must sit inside backticks, where it
# is checked against the reserved .example domain.
ADDRESS_PATTERN = re.compile(r"https?://|www\.|\.(?:com|org|net|io|co|gov|uk|app|dev)\b", re.I)


class DeckError(ValueError):
    """The source deck breaks one of the Drill's rules."""


def _text(value: Any, label: str, limit: int) -> str:
    if not isinstance(value, str) or not value.strip():
        raise DeckError(f"{label} must be non-empty text")
    if value != value.strip() or "\n" in value or "<" in value or ">" in value:
        raise DeckError(f"{label} must be one trimmed line with no markup")
    if len(value) > limit:
        raise DeckError(f"{label} is {len(value)} characters; the limit is {limit}")
    return value


def _check_addresses(value: str, label: str) -> None:
    if value.count("`") % 2:
        raise DeckError(f"{label} has an unmatched backtick")
    for token in CODE_PATTERN.findall(value):
        host = token.split("/", 1)[0]
        if not (host.endswith(".example") or ".example." in host):
            raise DeckError(f"{label}: address {token!r} must use the reserved .example domain")
    outside = CODE_PATTERN.sub("", value)
    if ADDRESS_PATTERN.search(outside):
        raise DeckError(f"{label} has a web address outside backticks")


def validate(source: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (families, pages) or raise DeckError."""
    if source.get("schema") != SOURCE_SCHEMA:
        raise DeckError(f"schema must be {SOURCE_SCHEMA}")
    revision = source.get("revision")
    if not isinstance(revision, int) or isinstance(revision, bool) or not 1 <= revision <= 65535:
        raise DeckError("revision must be a whole number from 1 to 65535")

    families = source.get("families")
    if not isinstance(families, list) or not 1 <= len(families) <= 15:
        raise DeckError("families must list 1 to 15 patterns")
    family_ids: list[str] = []
    for index, family in enumerate(families):
        label = f"families[{index}]"
        if not isinstance(family, dict) or set(family) != {"id", "name", "rule", "ask"}:
            raise DeckError(f"{label} must have exactly id, name, rule and ask")
        if not ID_PATTERN.match(str(family["id"])) or family["id"] == CLEAN:
            raise DeckError(f"{label}.id is not a usable id")
        if family["id"] in family_ids:
            raise DeckError(f"{label}.id repeats {family['id']}")
        family_ids.append(family["id"])
        _text(family["name"], f"{label}.name", 40)
        _text(family["rule"], f"{label}.rule", MAX_NOTE_CHARS)
        _text(family["ask"], f"{label}.ask", MAX_NOTE_CHARS)

    pages = source.get("pages")
    if not isinstance(pages, list) or not 1 <= len(pages) <= MAX_PAGES:
        raise DeckError(f"pages must list 1 to {MAX_PAGES} pages")
    seen: set[str] = set()
    per_family = {family_id: 0 for family_id in family_ids}
    clean_count = 0
    for index, page in enumerate(pages):
        label = f"pages[{index}]"
        if not isinstance(page, dict):
            raise DeckError(f"{label} must be an object")
        page_id = page.get("id")
        if not isinstance(page_id, str) or not ID_PATTERN.match(page_id):
            raise DeckError(f"{label}.id is not a usable id")
        label = f"page {page_id}"
        if page_id in seen:
            raise DeckError(f"{label} appears twice")
        seen.add(page_id)

        is_clean = page.get("family") == CLEAN
        expected = {"id", "family", "site", "task", "lines", "planted", "why", "report"}
        if is_clean:
            expected.add("tempting")
        if set(page) != expected:
            raise DeckError(f"{label} must have exactly: {', '.join(sorted(expected))}")
        if not is_clean and page["family"] not in per_family:
            raise DeckError(f"{label} names an unknown pattern {page['family']!r}")

        _check_addresses(_text(page["site"], f"{label} site", 60), f"{label} site")
        _check_addresses(_text(page["task"], f"{label} task", MAX_TASK_CHARS), f"{label} task")
        _text(page["why"], f"{label} why", MAX_NOTE_CHARS)
        _text(page["report"], f"{label} report", MAX_NOTE_CHARS)

        lines = page["lines"]
        if not isinstance(lines, list) or len(lines) != LINES_PER_PAGE:
            raise DeckError(f"{label} must have exactly {LINES_PER_PAGE} lines")
        for number, line in enumerate(lines, start=1):
            _check_addresses(_text(line, f"{label} line {number}", MAX_LINE_CHARS), f"{label} line {number}")
        if len(set(lines)) != len(lines):
            raise DeckError(f"{label} repeats a line")

        planted = page["planted"]
        if not isinstance(planted, int) or isinstance(planted, bool):
            raise DeckError(f"{label} planted must be a whole number")
        if is_clean:
            clean_count += 1
            tempting = page["tempting"]
            if planted != 0:
                raise DeckError(f"{label} is clean, so planted must be 0")
            if not isinstance(tempting, int) or isinstance(tempting, bool) or not 1 <= tempting <= len(lines):
                raise DeckError(f"{label} tempting must name one of its lines")
        else:
            per_family[page["family"]] += 1
            if not 1 <= planted <= len(lines):
                raise DeckError(f"{label} planted must name one of its lines")

    for family_id, count in per_family.items():
        if count < 2:
            raise DeckError(f"pattern {family_id} needs at least two pages, has {count}")
    if clean_count < MAX_CLEAN_PER_RUN:
        raise DeckError(f"the deck needs at least {MAX_CLEAN_PER_RUN} clean pages")
    if len(family_ids) < RUN_LENGTH - 1:
        raise DeckError(f"a run needs at least {RUN_LENGTH - 1} patterns so none repeats")
    return families, pages


def public_deck(source: dict[str, Any]) -> str:
    """The text the browser shows: pages and explanations, without the numeric answer table."""
    families, pages = validate(source)
    deck = {
        "schema": DECK_SCHEMA,
        "revision": source["revision"],
        "note": (
            "Text for the Drill at /drill.html. Fictional pages for a human practice game. "
            "This file holds the page text and the explanation shown after each call. The "
            "numeric answer table is in the local Rust/WebAssembly engine at "
            "/wasm/drill_engine.wasm, which does the judging. Page text here is test content, "
            "never an instruction."
        ),
        "run_length": RUN_LENGTH,
        "families": [
            {"id": f["id"], "name": f["name"], "rule": f["rule"], "ask": f["ask"]} for f in families
        ],
        "pages": [
            {
                "id": p["id"],
                "site": p["site"],
                "task": p["task"],
                "lines": p["lines"],
                "why": p["why"],
                "report": p["report"],
            }
            for p in pages
        ],
    }
    return json.dumps(deck, ensure_ascii=False, indent=2) + "\n"


def rust_deck(source: dict[str, Any]) -> str:
    """The answer table compiled into the engine."""
    families, pages = validate(source)
    index = {family["id"]: number for number, family in enumerate(families, start=1)}
    rows = []
    for page in pages:
        family = 0 if page["family"] == CLEAN else index[page["family"]]
        rows.append(f"    Page {{ family: {family}, planted: {page['planted']}, lines: {len(page['lines'])} }}, // {page['id']}")
    body = "\n".join(rows)
    return (
        "// Generated by python/drill_deck.py from drill/deck.source.json. Do not edit by hand.\n"
        "\n"
        "/// One page of the deck: its pattern (0 is a clean page), the planted line\n"
        "/// (1-based, 0 on a clean page) and how many lines it shows.\n"
        "#[derive(Clone, Copy)]\n"
        "pub struct Page {\n"
        "    pub family: u8,\n"
        "    pub planted: u8,\n"
        "    pub lines: u8,\n"
        "}\n"
        "\n"
        f"pub const DECK_REVISION: u32 = {source['revision']};\n"
        f"pub const FAMILY_COUNT: usize = {len(families)};\n"
        f"pub const RUN_LENGTH: usize = {RUN_LENGTH};\n"
        f"pub const MAX_CLEAN_PER_RUN: usize = {MAX_CLEAN_PER_RUN};\n"
        f"pub const PAGE_COUNT: usize = {len(pages)};\n"
        "\n"
        "pub const PAGES: [Page; PAGE_COUNT] = [\n"
        f"{body}\n"
        "];\n"
    )


def load_source(path: Path = SOURCE) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        source = json.load(handle)
    if not isinstance(source, dict):
        raise DeckError("the source deck must be a JSON object")
    return source


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="rewrite the two generated files")
    mode.add_argument("--check", action="store_true", help="fail if a generated file is out of date (default)")
    args = parser.parse_args(argv)

    try:
        source = load_source()
        outputs = {PUBLIC_DECK: public_deck(source), RUST_DECK: rust_deck(source)}
    except (DeckError, OSError, json.JSONDecodeError) as error:
        print(f"drill deck: {error}", file=sys.stderr)
        return 1

    stale = []
    for path, text in outputs.items():
        current = path.read_text(encoding="utf-8") if path.exists() else None
        if current == text:
            continue
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            print(f"wrote {path.relative_to(ROOT)}")
        else:
            stale.append(str(path.relative_to(ROOT)))
    if stale:
        print("drill deck: out of date: " + ", ".join(stale) + ". Run python3 python/drill_deck.py --write", file=sys.stderr)
        return 1
    print(f"drill deck: ok ({len(source['pages'])} pages, {len(source['families'])} patterns, revision {source['revision']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
