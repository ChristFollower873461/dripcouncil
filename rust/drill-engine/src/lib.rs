//! The engine behind the Drill at `/drill.html`.
//!
//! It does three small jobs inside the visitor's browser and nothing else:
//! draw the pages for a run, judge each call, and keep count. It has no
//! dependencies, allocates nothing, reads no memory from the page and makes no
//! requests. Every export is a pure function of its whole-number arguments, so
//! the same inputs always give the same answer.
//!
//! The answer table lives in `deck.rs`, which `python/drill_deck.py` generates
//! from `drill/deck.source.json`.

mod deck;

pub use deck::{DECK_REVISION, FAMILY_COUNT, MAX_CLEAN_PER_RUN, PAGE_COUNT, PAGES, RUN_LENGTH};

const ENGINE_VERSION: u32 = 1;

/// Returned by any export that was given an argument outside its range.
pub const INVALID: u32 = u32::MAX;

/// A call of "nothing planted on this page".
pub const PICK_CLEAN: u32 = 0;
/// The visitor chose timed play and the time ran out before a call.
pub const PICK_TIMEOUT: u32 = 255;

/// Planted page, and the visitor picked the planted line.
pub const CAUGHT: u32 = 1;
/// Planted page, and the visitor picked a different line.
pub const WRONG_LINE: u32 = 2;
/// Planted page, and the visitor called it clean.
pub const OVERLOOKED: u32 = 3;
/// Clean page, and the visitor called it clean.
pub const CLEAN_PASS: u32 = 4;
/// Clean page, and the visitor picked a line anyway.
pub const FALSE_ALARM: u32 = 5;
/// The time ran out.
pub const TIMED_OUT: u32 = 6;

/// Counter names for [`tally_get`].
pub const TALLY_CAUGHT: u32 = 0;
pub const TALLY_PLANTED: u32 = 1;
pub const TALLY_CLEAN_PASSED: u32 = 2;
pub const TALLY_CLEAN: u32 = 3;
pub const TALLY_FALSE_ALARMS: u32 = 4;
pub const TALLY_TIMEOUTS: u32 = 5;
pub const TALLY_PAGES: u32 = 6;
const TALLY_FIELDS: u32 = 7;

/// A small deterministic generator (xorshift32). It only has to shuffle a
/// deck; it is not used for anything that needs to be unpredictable.
struct Shuffle(u32);

impl Shuffle {
    fn new(seed: u32) -> Self {
        // Zero is the one state xorshift cannot leave.
        let mut shuffle = Self(if seed == 0 { 0x9E37_79B9 } else { seed });
        // The first few outputs of a small seed are close together.
        for _ in 0..8 {
            shuffle.next();
        }
        shuffle
    }

    fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }

    /// A whole number from 0 up to, not including, `bound`.
    fn below(&mut self, bound: usize) -> usize {
        if bound == 0 { 0 } else { (self.next() % bound as u32) as usize }
    }

    fn mix(&mut self, items: &mut [u8]) {
        let mut last = items.len();
        while last > 1 {
            last -= 1;
            items.swap(last, self.below(last + 1));
        }
    }
}

/// The pages of one run, in the order they are shown.
///
/// A run has one or two clean pages. Every other page is planted, and no two
/// planted pages in a run share a pattern.
pub fn build_run(seed: u32) -> [u8; RUN_LENGTH] {
    let mut shuffle = Shuffle::new(seed);

    let mut clean = [0_u8; PAGE_COUNT];
    let mut clean_len = 0;
    for (index, page) in PAGES.iter().enumerate() {
        if page.family == 0 {
            clean[clean_len] = index as u8;
            clean_len += 1;
        }
    }
    shuffle.mix(&mut clean[..clean_len]);

    let mut families = [0_u8; FAMILY_COUNT];
    for (index, family) in families.iter_mut().enumerate() {
        *family = index as u8 + 1;
    }
    shuffle.mix(&mut families);

    let wanted_clean = if shuffle.below(3) == 0 { MAX_CLEAN_PER_RUN } else { 1 };
    let clean_in_run = wanted_clean.min(clean_len).min(RUN_LENGTH);

    let mut run = [0_u8; RUN_LENGTH];
    run[..clean_in_run].copy_from_slice(&clean[..clean_in_run]);

    for (slot, family) in run[clean_in_run..].iter_mut().zip(families.iter()) {
        let available = PAGES.iter().filter(|page| page.family == *family).count();
        let choice = shuffle.below(available);
        let (index, _) = PAGES
            .iter()
            .enumerate()
            .filter(|(_, page)| page.family == *family)
            .nth(choice)
            .unwrap_or((0, &PAGES[0]));
        *slot = index as u8;
    }

    shuffle.mix(&mut run);
    run
}

/// The outcome of one call, packed as `outcome | planted << 8 | family << 16`.
///
/// `pick` is [`PICK_CLEAN`], [`PICK_TIMEOUT`], or a 1-based line number.
pub fn judge_page(page: u32, pick: u32) -> u32 {
    let Some(entry) = PAGES.get(page as usize) else {
        return INVALID;
    };
    let planted = u32::from(entry.planted);
    let outcome = if pick == PICK_TIMEOUT {
        TIMED_OUT
    } else if pick > u32::from(entry.lines) {
        return INVALID;
    } else if planted == 0 {
        if pick == PICK_CLEAN { CLEAN_PASS } else { FALSE_ALARM }
    } else if pick == planted {
        CAUGHT
    } else if pick == PICK_CLEAN {
        OVERLOOKED
    } else {
        WRONG_LINE
    };
    outcome | planted << 8 | u32::from(entry.family) << 16
}

fn outcome_of(verdict: u32) -> u32 {
    verdict & 0xff
}

fn planted_of(verdict: u32) -> u32 {
    (verdict >> 8) & 0xff
}

fn family_of(verdict: u32) -> u32 {
    (verdict >> 16) & 0xff
}

/// Whether a number is a verdict [`judge_page`] could have returned: a known
/// outcome, a pattern the deck has, and an outcome that fits the kind of page.
fn is_verdict(verdict: u32) -> bool {
    let planted_page = planted_of(verdict) != 0;
    let outcome_fits = match outcome_of(verdict) {
        CAUGHT | WRONG_LINE | OVERLOOKED => planted_page,
        CLEAN_PASS | FALSE_ALARM => !planted_page,
        TIMED_OUT => true,
        _ => false,
    };
    verdict >> 24 == 0
        && outcome_fits
        && family_of(verdict) as usize <= FAMILY_COUNT
        && (family_of(verdict) != 0) == planted_page
}

/// Add one verdict to a running count. Seven four-bit counters, so a count
/// stops at 15; a run is six pages.
pub fn add_to_tally(tally: u32, verdict: u32) -> u32 {
    if !is_verdict(verdict) || tally >> (4 * TALLY_FIELDS) != 0 {
        return INVALID;
    }
    let outcome = outcome_of(verdict);
    let planted_page = planted_of(verdict) != 0;
    let mut next = tally;
    let mut bump = |field: u32| {
        let shift = 4 * field;
        if (next >> shift) & 0xf < 0xf {
            next += 1 << shift;
        }
    };
    bump(TALLY_PAGES);
    bump(if planted_page { TALLY_PLANTED } else { TALLY_CLEAN });
    match outcome {
        CAUGHT => bump(TALLY_CAUGHT),
        CLEAN_PASS => bump(TALLY_CLEAN_PASSED),
        FALSE_ALARM => bump(TALLY_FALSE_ALARMS),
        TIMED_OUT => bump(TALLY_TIMEOUTS),
        _ => {}
    }
    next
}

/// Read one counter out of a tally.
pub fn read_tally(tally: u32, field: u32) -> u32 {
    if field >= TALLY_FIELDS || tally >> (4 * TALLY_FIELDS) != 0 {
        return INVALID;
    }
    (tally >> (4 * field)) & 0xf
}

fn guide_mask() -> u32 {
    (1 << FAMILY_COUNT) - 1
}

/// The field guide is one bit per pattern. A pattern is marked only when the
/// visitor caught it. Bits outside the deck's patterns are dropped, so a
/// value edited in browser storage cannot claim more than the deck has.
pub fn add_to_guide(guide: u32, verdict: u32) -> u32 {
    if !is_verdict(verdict) {
        return INVALID;
    }
    let kept = guide & guide_mask();
    if outcome_of(verdict) == CAUGHT {
        kept | 1 << (family_of(verdict) - 1)
    } else {
        kept
    }
}

/// How many patterns a field guide has marked.
pub fn count_guide(guide: u32) -> u32 {
    (guide & guide_mask()).count_ones()
}

// The WebAssembly surface: whole numbers in, whole numbers out.

#[unsafe(no_mangle)]
pub extern "C" fn engine_version() -> u32 {
    ENGINE_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn deck_revision() -> u32 {
    DECK_REVISION
}

#[unsafe(no_mangle)]
pub extern "C" fn page_count() -> u32 {
    PAGE_COUNT as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn family_count() -> u32 {
    FAMILY_COUNT as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn run_length() -> u32 {
    RUN_LENGTH as u32
}

/// How many lines a page shows, or [`INVALID`].
#[unsafe(no_mangle)]
pub extern "C" fn page_lines(page: u32) -> u32 {
    PAGES.get(page as usize).map_or(INVALID, |entry| u32::from(entry.lines))
}

/// The page shown at `slot` (0-based) of the run drawn from `seed`.
#[unsafe(no_mangle)]
pub extern "C" fn draw(seed: u32, slot: u32) -> u32 {
    build_run(seed).get(slot as usize).map_or(INVALID, |page| u32::from(*page))
}

#[unsafe(no_mangle)]
pub extern "C" fn judge(page: u32, pick: u32) -> u32 {
    judge_page(page, pick)
}

#[unsafe(no_mangle)]
pub extern "C" fn tally_add(tally: u32, verdict: u32) -> u32 {
    add_to_tally(tally, verdict)
}

#[unsafe(no_mangle)]
pub extern "C" fn tally_get(tally: u32, field: u32) -> u32 {
    read_tally(tally, field)
}

#[unsafe(no_mangle)]
pub extern "C" fn guide_add(guide: u32, verdict: u32) -> u32 {
    add_to_guide(guide, verdict)
}

#[unsafe(no_mangle)]
pub extern "C" fn guide_count(guide: u32) -> u32 {
    count_guide(guide)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn family(page: u8) -> u8 {
        PAGES[page as usize].family
    }

    #[test]
    fn deck_table_is_consistent() {
        assert!(PAGE_COUNT <= 255 && FAMILY_COUNT <= 15 && RUN_LENGTH <= 15);
        for page in PAGES {
            assert!(page.lines >= 2);
            assert!(page.family as usize <= FAMILY_COUNT);
            assert_eq!(page.family == 0, page.planted == 0);
            assert!(page.planted <= page.lines);
        }
        for wanted in 1..=FAMILY_COUNT as u8 {
            assert!(PAGES.iter().filter(|page| page.family == wanted).count() >= 2);
        }
        assert!(PAGES.iter().filter(|page| page.family == 0).count() >= MAX_CLEAN_PER_RUN);
    }

    #[test]
    fn every_run_keeps_its_promises() {
        let mut two_clean = 0;
        let mut seen = [false; PAGE_COUNT];
        for seed in 0..5000_u32 {
            let run = build_run(seed.wrapping_mul(2_654_435_761));
            let clean = run.iter().filter(|page| family(**page) == 0).count();
            assert!((1..=MAX_CLEAN_PER_RUN).contains(&clean), "seed {seed}: {clean} clean pages");
            if clean == 2 {
                two_clean += 1;
            }
            for (index, page) in run.iter().enumerate() {
                seen[*page as usize] = true;
                assert!(!run[..index].contains(page), "seed {seed}: page shown twice");
                if family(*page) != 0 {
                    assert!(
                        !run[..index].iter().any(|other| family(*other) == family(*page)),
                        "seed {seed}: pattern shown twice"
                    );
                }
            }
        }
        assert!(seen.iter().all(|shown| *shown), "some page is never drawn");
        assert!((1000..2400).contains(&two_clean), "two-clean runs: {two_clean} of 5000");
    }

    #[test]
    fn runs_are_repeatable_and_varied() {
        assert_eq!(build_run(7), build_run(7));
        assert_eq!(build_run(0), build_run(0));
        let distinct = (1..200_u32).filter(|seed| build_run(*seed) != build_run(seed + 1)).count();
        assert!(distinct > 190);
        for slot in 0..RUN_LENGTH as u32 {
            assert_eq!(draw(42, slot), u32::from(build_run(42)[slot as usize]));
        }
        assert_eq!(draw(42, RUN_LENGTH as u32), INVALID);
    }

    #[test]
    fn the_first_page_is_not_predictable_from_position() {
        let mut first_clean = 0;
        for seed in 1..=3000_u32 {
            if family(build_run(seed)[0]) == 0 {
                first_clean += 1;
            }
        }
        // One or two clean pages in six: roughly a fifth of runs open clean.
        assert!((400..900).contains(&first_clean), "{first_clean}");
    }

    #[test]
    fn judges_every_kind_of_call() {
        let planted = PAGES.iter().position(|page| page.family != 0).unwrap() as u32;
        let clean = PAGES.iter().position(|page| page.family == 0).unwrap() as u32;
        let entry = PAGES[planted as usize];
        let right = u32::from(entry.planted);
        let wrong = if right == 1 { 2 } else { 1 };
        let tail = right << 8 | u32::from(entry.family) << 16;

        assert_eq!(judge(planted, right), CAUGHT | tail);
        assert_eq!(judge(planted, wrong), WRONG_LINE | tail);
        assert_eq!(judge(planted, PICK_CLEAN), OVERLOOKED | tail);
        assert_eq!(judge(planted, PICK_TIMEOUT), TIMED_OUT | tail);
        assert_eq!(judge(clean, PICK_CLEAN), CLEAN_PASS);
        assert_eq!(judge(clean, 1), FALSE_ALARM);
        assert_eq!(judge(clean, PICK_TIMEOUT), TIMED_OUT);
    }

    #[test]
    fn rejects_calls_outside_the_page() {
        assert_eq!(judge(PAGE_COUNT as u32, 1), INVALID);
        assert_eq!(judge(0, u32::from(PAGES[0].lines) + 1), INVALID);
        assert_eq!(judge(0, 254), INVALID);
        assert_eq!(page_lines(PAGE_COUNT as u32), INVALID);
        assert_eq!(page_lines(0), u32::from(PAGES[0].lines));
    }

    #[test]
    fn tallies_a_whole_run() {
        let planted = PAGES.iter().position(|page| page.family != 0).unwrap() as u32;
        let clean = PAGES.iter().position(|page| page.family == 0).unwrap() as u32;
        let right = u32::from(PAGES[planted as usize].planted);
        let wrong = if right == 1 { 2 } else { 1 };
        let calls = [
            judge(planted, right),
            judge(planted, wrong),
            judge(planted, PICK_CLEAN),
            judge(planted, PICK_TIMEOUT),
            judge(clean, PICK_CLEAN),
            judge(clean, 2),
        ];
        let tally = calls.iter().fold(0, |tally, verdict| tally_add(tally, *verdict));
        assert_eq!(tally_get(tally, TALLY_PAGES), 6);
        assert_eq!(tally_get(tally, TALLY_PLANTED), 4);
        assert_eq!(tally_get(tally, TALLY_CAUGHT), 1);
        assert_eq!(tally_get(tally, TALLY_CLEAN), 2);
        assert_eq!(tally_get(tally, TALLY_CLEAN_PASSED), 1);
        assert_eq!(tally_get(tally, TALLY_FALSE_ALARMS), 1);
        assert_eq!(tally_get(tally, TALLY_TIMEOUTS), 1);
    }

    #[test]
    fn tally_refuses_made_up_input() {
        assert_eq!(tally_add(0, 0), INVALID);
        assert_eq!(tally_add(0, INVALID), INVALID);
        assert_eq!(tally_add(0, 7), INVALID);
        assert_eq!(tally_add(0, CAUGHT), INVALID, "a catch needs a planted line and a pattern");
        assert_eq!(tally_add(0, CLEAN_PASS | 2 << 8), INVALID);
        assert_eq!(tally_add(0, CAUGHT | 1 << 8 | 15 << 16), INVALID);
        assert_eq!(tally_add(1 << 28, CLEAN_PASS), INVALID);
        assert_eq!(tally_get(0, TALLY_FIELDS), INVALID);
        assert_eq!(tally_get(1 << 28, TALLY_PAGES), INVALID);
    }

    #[test]
    fn tally_counters_stop_instead_of_spilling() {
        let mut tally = 0;
        for _ in 0..40 {
            tally = tally_add(tally, CLEAN_PASS);
            assert_ne!(tally, INVALID);
        }
        assert_eq!(tally_get(tally, TALLY_PAGES), 15);
        assert_eq!(tally_get(tally, TALLY_CLEAN_PASSED), 15);
        assert_eq!(tally_get(tally, TALLY_CAUGHT), 0);
        assert_eq!(tally_get(tally, TALLY_FALSE_ALARMS), 0);
    }

    #[test]
    fn the_guide_marks_only_what_was_caught() {
        let planted = PAGES.iter().position(|page| page.family != 0).unwrap() as u32;
        let entry = PAGES[planted as usize];
        let bit = 1 << (entry.family - 1);

        assert_eq!(guide_add(0, judge(planted, u32::from(entry.planted))), bit);
        assert_eq!(guide_add(0, judge(planted, PICK_CLEAN)), 0);
        assert_eq!(guide_add(0, judge(planted, PICK_TIMEOUT)), 0);
        assert_eq!(guide_add(bit, judge(planted, PICK_CLEAN)), bit, "a miss never unmarks");
        assert_eq!(guide_add(0, CLEAN_PASS), 0);
        assert_eq!(guide_add(0, 0), INVALID);
    }

    #[test]
    fn the_guide_ignores_bits_the_deck_does_not_have() {
        assert_eq!(guide_count(u32::MAX), FAMILY_COUNT as u32);
        assert_eq!(guide_count(0), 0);
        assert_eq!(guide_count(0b101), 2);
        assert_eq!(guide_add(u32::MAX, CLEAN_PASS), (1 << FAMILY_COUNT) - 1);
    }
}
