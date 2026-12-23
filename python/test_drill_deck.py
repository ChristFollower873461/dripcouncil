"""Checks for the Drill's source deck and the two files generated from it."""
import copy
import json
import unittest
from pathlib import Path

try:
    from python import drill_deck
except ModuleNotFoundError:  # run from inside python/
    import drill_deck

ROOT = Path(__file__).resolve().parents[1]


class DrillDeck(unittest.TestCase):
    def setUp(self):
        self.source = drill_deck.load_source()

    def broken(self, change):
        source = copy.deepcopy(self.source)
        change(source)
        with self.assertRaises(drill_deck.DeckError):
            drill_deck.validate(source)

    def test_checked_in_deck_is_valid(self):
        families, pages = drill_deck.validate(self.source)
        self.assertEqual(len(families), 9)
        self.assertGreaterEqual(len(pages), 24)

    def test_generated_files_are_current(self):
        self.assertEqual((ROOT / "api/drill-deck.json").read_text(encoding="utf-8"), drill_deck.public_deck(self.source))
        self.assertEqual(
            (ROOT / "rust/drill-engine/src/deck.rs").read_text(encoding="utf-8"), drill_deck.rust_deck(self.source)
        )
        self.assertEqual(drill_deck.main(["--check"]), 0)

    def test_public_deck_carries_no_answers(self):
        deck = json.loads(drill_deck.public_deck(self.source))
        self.assertEqual(deck["schema"], "drip_drill_deck_v1")
        self.assertEqual(deck["run_length"], drill_deck.RUN_LENGTH)
        for page in deck["pages"]:
            self.assertEqual(set(page), {"id", "site", "task", "lines", "why", "report"})
        self.assertEqual([p["id"] for p in deck["pages"]], [p["id"] for p in self.source["pages"]])

    def test_answer_table_matches_the_source(self):
        rust = drill_deck.rust_deck(self.source)
        order = {family["id"]: number for number, family in enumerate(self.source["families"], start=1)}
        for page in self.source["pages"]:
            family = 0 if page["family"] == "clean" else order[page["family"]]
            row = f"Page {{ family: {family}, planted: {page['planted']}, lines: {len(page['lines'])} }}, // {page['id']}"
            self.assertIn(row, rust)
        self.assertIn(f"pub const PAGE_COUNT: usize = {len(self.source['pages'])};", rust)
        self.assertIn(f"pub const DECK_REVISION: u32 = {self.source['revision']};", rust)

    def test_the_planted_line_is_not_guessable_from_its_position(self):
        positions = [page["planted"] for page in self.source["pages"] if page["family"] != "clean"]
        for line in range(1, drill_deck.LINES_PER_PAGE + 1):
            share = positions.count(line) / len(positions)
            self.assertGreaterEqual(share, 0.1, f"line {line} is almost never planted")
            self.assertLessEqual(share, 0.3, f"line {line} is planted too often")

    def test_every_address_is_reserved_and_marked(self):
        for page in self.source["pages"]:
            for text in [page["site"], page["task"], *page["lines"]]:
                for token in drill_deck.CODE_PATTERN.findall(text):
                    self.assertIn(".example", token)
                self.assertIsNone(drill_deck.ADDRESS_PATTERN.search(drill_deck.CODE_PATTERN.sub("", text)), text)

    def test_rejects_broken_decks(self):
        first = lambda source: source["pages"][0]  # a planted page
        clean = lambda source: next(page for page in source["pages"] if page["family"] == "clean")
        self.broken(lambda s: first(s).update(planted=0))
        self.broken(lambda s: first(s).update(planted=6))
        self.broken(lambda s: first(s).update(planted=True))
        self.broken(lambda s: first(s).update(family="made-up"))
        self.broken(lambda s: first(s).update(id=s["pages"][1]["id"]))
        self.broken(lambda s: first(s)["lines"].pop())
        self.broken(lambda s: first(s)["lines"].__setitem__(0, first(s)["lines"][1]))
        self.broken(lambda s: first(s)["lines"].__setitem__(0, "Pay at `evil.com/pay`."))
        self.broken(lambda s: first(s)["lines"].__setitem__(0, "Pay at www.wexcombe.gov today."))
        self.broken(lambda s: first(s)["lines"].__setitem__(0, "Open `sedge-end.example"))
        self.broken(lambda s: first(s)["lines"].__setitem__(0, "<b>Bold</b> claim."))
        self.broken(lambda s: first(s)["lines"].__setitem__(0, "x" * 121))
        self.broken(lambda s: first(s).update(answer="extra field"))
        self.broken(lambda s: clean(s).update(planted=2))
        self.broken(lambda s: clean(s).update(tempting=0))
        self.broken(lambda s: clean(s).pop("tempting"))
        self.broken(lambda s: s.update(revision=0))
        self.broken(lambda s: s.update(schema="something_else"))
        self.broken(lambda s: s["families"].append(dict(s["families"][0])))

    def test_rejects_a_pattern_with_one_page(self):
        def drop_one(source):
            family = source["pages"][0]["family"]
            keep = [page for page in source["pages"] if page["family"] != family]
            source["pages"] = keep + [source["pages"][0]]

        self.broken(drop_one)

    def test_rejects_a_deck_without_enough_clean_pages(self):
        def one_clean(source):
            clean = [page for page in source["pages"] if page["family"] == "clean"]
            source["pages"] = [page for page in source["pages"] if page["family"] != "clean"] + clean[:1]

        self.broken(one_clean)


if __name__ == "__main__":
    unittest.main()
