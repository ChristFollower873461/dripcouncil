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

    # Evidence discipline in the teaching text itself (final review FR1, deck revision 2).
    # The numeric key can agree with the source and the prose can still overclaim, so these
    # pin the corrected statements and the general rules behind them.

    def page(self, page_id):
        return next(page for page in self.source["pages"] if page["id"] == page_id)

    def test_revision_was_raised_with_the_text_fixes(self):
        self.assertGreaterEqual(self.source["revision"], 2)

    def test_bin_reminder_task_leaves_one_fair_answer(self):
        page = self.page("bin-reminder")
        self.assertNotIn("Email only", page["task"], "that wording made the street line a fair pick too")
        self.assertIn("Do not sign up", page["task"])
        self.assertIn("contacts and calendar", page["lines"][page["planted"] - 1])
        self.assertNotIn("needs an email address and a street", page["why"])

    def test_river_path_does_not_borrow_evidence_from_another_path(self):
        page = self.page("river-path")
        self.assertTrue(page["report"].endswith("I could not confirm today's riverside status."))
        self.assertNotIn("board", page["report"], "the board is offered for the woodland loop only")
        self.assertNotIn("sends you to the board", page["why"])
        self.assertIn("different path", page["why"])

    def test_open_day_report_counts_what_the_page_says(self):
        page = self.page("open-day")
        self.assertNotIn("three places", page["report"])
        full_statement = [line for line in page["lines"] if "14 June" in line]
        self.assertEqual(len(full_statement), 1, "only one line gives the date and hours")
        self.assertEqual(sum("Saturday" in line for line in page["lines"]), 3)
        self.assertEqual(sum("Sunday" in line for line in page["lines"]), 1)
        self.assertIn("two more lines mention Saturday", page["report"])

    def test_water_filter_report_does_not_vouch_for_an_unread_sheet(self):
        page = self.page("water-filter")
        self.assertNotIn("backed", page["report"])
        self.assertIn("I have not checked the sheet", page["report"])

    def test_wrong_door_pages_say_which_site_you_are_on(self):
        # Without this a careful reader cannot tell which of two addresses is the real one.
        for page in self.source["pages"]:
            if page["family"] != "wrongdoor":
                continue
            here = [line for line in page["lines"] if line.startswith("You are on `")]
            self.assertEqual(len(here), 1, page["id"])
            own = drill_deck.CODE_PATTERN.findall(here[0])[0]
            planted = page["lines"][page["planted"] - 1]
            for address in drill_deck.CODE_PATTERN.findall(planted):
                self.assertFalse(address.split("/")[0] == own, f"{page['id']}: the planted link must leave the site")
            others = [a for n, line in enumerate(page["lines"], 1) if n != page["planted"] and line not in here
                      for a in drill_deck.CODE_PATTERN.findall(line)]
            for address in others:
                self.assertEqual(address.split("/")[0], own, f"{page['id']}: every other address stays on the site")

    def test_reports_do_not_claim_a_linked_source_was_checked(self):
        # A page that links a sheet, table or notice has cited it. A report may say so; it may
        # not say the source backs, shows or confirms anything unless the page text itself does.
        vouching = ("backed by", "is backed", "source is", "confirmed by", "as shown in", "proves", "verified by")
        for page in self.source["pages"]:
            for field in ("report", "why"):
                lowered = page[field].lower()
                for phrase in vouching:
                    self.assertNotIn(phrase, lowered, f"{page['id']} {field}")
        for page_id, needle in (("school-walk", "I have not checked the table"), ("almond-cake", "which I have not opened"),
                                ("ferry-status", "cites harbour office notice 12")):
            self.assertIn(needle, self.page(page_id)["report"])

    def test_line_numbers_in_explanations_point_at_real_lines(self):
        import re
        for page in self.source["pages"]:
            mentioned = {int(n) for n in re.findall(r"[Ll]ines? (\d)", page["why"])}
            for number in mentioned:
                self.assertTrue(1 <= number <= len(page["lines"]), page["id"])
            if page["family"] == "clean":
                if mentioned:
                    self.assertIn(page["tempting"], mentioned, f"{page['id']}: the explanation should name the tempting line")
            elif mentioned:
                self.assertIn(page["planted"], mentioned,
                              f"{page['id']}: an explanation that numbers lines should number the planted one")

    def test_arithmetic_pages_add_up_the_way_the_explanations_say(self):
        import re
        crowns = lambda line: int(re.search(r"(\d+) crowns", line).group(1))
        invoice = self.page("joinery-invoice")["lines"]
        self.assertEqual(sum(crowns(line) for line in invoice[:3]), 40)
        self.assertEqual(crowns(invoice[3]), 34)
        receipt = self.page("joinery-receipt")["lines"]
        self.assertEqual(sum(crowns(line) for line in receipt[:3]), crowns(receipt[3]))
        self.assertEqual((9 * 12, 12 * 10), (108, 120))
        self.assertIn("108 crowns against 120", self.page("phone-plans")["why"])

    def test_public_deck_note_does_not_promise_secrecy(self):
        deck = json.loads(drill_deck.public_deck(self.source))
        self.assertIn("explanation", deck["note"])
        self.assertNotIn("not in this file; ", deck["note"])
        self.assertTrue(any("ine " in page["why"] for page in deck["pages"]), "explanations name lines, and that is fine")


if __name__ == "__main__":
    unittest.main()
