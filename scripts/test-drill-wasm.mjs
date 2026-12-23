#!/usr/bin/env node

// Exercises the checked-in Drill engine against the source deck. No network.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const wasmBytes = await readFile(new URL("../wasm/drill_engine.wasm", import.meta.url));
const source = JSON.parse(await readFile(new URL("../drill/deck.source.json", import.meta.url), "utf8"));
const deck = JSON.parse(await readFile(new URL("../api/drill-deck.json", import.meta.url), "utf8"));

const module = await WebAssembly.compile(wasmBytes);
assert.deepEqual(WebAssembly.Module.imports(module), [], "the engine must not import anything from the page");
const { exports } = await WebAssembly.instantiate(module, {});
const engine = Object.fromEntries(
  ["engine_version", "deck_revision", "page_count", "family_count", "run_length", "page_lines", "draw", "judge", "tally_add", "tally_get", "guide_add", "guide_count"]
    .map((name) => {
      assert.equal(typeof exports[name], "function", `missing WASM export: ${name}`);
      return [name, (...args) => Number(exports[name](...args)) >>> 0];
    })
);

const INVALID = 0xffff_ffff;
const PICK_CLEAN = 0;
const PICK_TIMEOUT = 255;
const [CAUGHT, WRONG_LINE, OVERLOOKED, CLEAN_PASS, FALSE_ALARM, TIMED_OUT] = [1, 2, 3, 4, 5, 6];
const outcome = (verdict) => verdict & 0xff;

assert.equal(engine.engine_version(), 1, "unexpected Drill engine ABI version");
assert.equal(engine.deck_revision(), source.revision, "engine built from a different deck revision");
assert.equal(engine.deck_revision(), deck.revision);
assert.equal(engine.page_count(), source.pages.length);
assert.equal(engine.family_count(), source.families.length);
assert.equal(engine.run_length(), deck.run_length);

// Every page: the engine's answer is the source deck's answer.
const familyNumber = new Map(source.families.map((family, index) => [family.id, index + 1]));
source.pages.forEach((page, index) => {
  const clean = page.family === "clean";
  const tail = (page.planted << 8) | ((clean ? 0 : familyNumber.get(page.family)) << 16);
  assert.equal(engine.page_lines(index), page.lines.length, `${page.id}: line count`);
  assert.equal(engine.judge(index, PICK_TIMEOUT), TIMED_OUT | tail, `${page.id}: timeout`);
  for (let pick = 0; pick <= page.lines.length; pick += 1) {
    const expected = clean
      ? (pick === PICK_CLEAN ? CLEAN_PASS : FALSE_ALARM)
      : pick === page.planted ? CAUGHT : pick === PICK_CLEAN ? OVERLOOKED : WRONG_LINE;
    assert.equal(engine.judge(index, pick), expected | tail, `${page.id}: pick ${pick}`);
  }
  assert.equal(engine.judge(index, page.lines.length + 1), INVALID, `${page.id}: a line the page does not have`);
});
assert.equal(engine.judge(source.pages.length, 1), INVALID);
assert.equal(engine.page_lines(source.pages.length), INVALID);

// Every run: one or two clean pages, no page twice, no pattern twice.
const seen = new Set();
for (let seed = 0; seed < 4000; seed += 1) {
  const run = Array.from({ length: deck.run_length }, (_, slot) => engine.draw(seed * 2654435761 >>> 0, slot));
  assert.equal(new Set(run).size, run.length, `seed ${seed}: a page appears twice`);
  const families = run.map((page) => source.pages[page].family);
  const clean = families.filter((family) => family === "clean").length;
  assert.ok(clean >= 1 && clean <= 2, `seed ${seed}: ${clean} clean pages`);
  const planted = families.filter((family) => family !== "clean");
  assert.equal(new Set(planted).size, planted.length, `seed ${seed}: a pattern appears twice`);
  run.forEach((page) => seen.add(page));
}
assert.equal(seen.size, source.pages.length, "every page should come up across many runs");
assert.equal(engine.draw(1, deck.run_length), INVALID);
assert.deepEqual(
  Array.from({ length: deck.run_length }, (_, slot) => engine.draw(99, slot)),
  Array.from({ length: deck.run_length }, (_, slot) => engine.draw(99, slot)),
  "the same seed draws the same run"
);

// A whole run tallied, and what the field guide keeps.
const plantedIndex = source.pages.findIndex((page) => page.family !== "clean");
const cleanIndex = source.pages.findIndex((page) => page.family === "clean");
const right = source.pages[plantedIndex].planted;
const wrong = right === 1 ? 2 : 1;
const verdicts = [
  engine.judge(plantedIndex, right),
  engine.judge(plantedIndex, wrong),
  engine.judge(plantedIndex, PICK_CLEAN),
  engine.judge(plantedIndex, PICK_TIMEOUT),
  engine.judge(cleanIndex, PICK_CLEAN),
  engine.judge(cleanIndex, 1)
];
assert.deepEqual(verdicts.map(outcome), [CAUGHT, WRONG_LINE, OVERLOOKED, TIMED_OUT, CLEAN_PASS, FALSE_ALARM]);
const tally = verdicts.reduce((sum, verdict) => engine.tally_add(sum, verdict), 0);
assert.deepEqual(
  [0, 1, 2, 3, 4, 5, 6].map((field) => engine.tally_get(tally, field)),
  [1, 4, 1, 2, 1, 1, 6],
  "caught, planted, clean passed, clean, false alarms, timeouts, pages"
);
assert.equal(engine.tally_get(tally, 7), INVALID);
for (const bad of [0, 7, INVALID, CAUGHT, CLEAN_PASS | (2 << 8), CAUGHT | (1 << 8) | (15 << 16)]) {
  assert.equal(engine.tally_add(0, bad), INVALID, `made-up verdict ${bad} must be refused`);
  assert.equal(engine.guide_add(0, bad), INVALID, `made-up verdict ${bad} must not mark the guide`);
}

const bit = 1 << (familyNumber.get(source.pages[plantedIndex].family) - 1);
assert.equal(engine.guide_add(0, verdicts[0]), bit, "a catch marks its pattern");
for (const miss of verdicts.slice(1)) assert.equal(engine.guide_add(0, miss), 0, "only a catch marks the guide");
assert.equal(engine.guide_add(bit, verdicts[2]), bit, "a later miss does not unmark");
assert.equal(engine.guide_count(INVALID), source.families.length, "bits the deck does not have are ignored");
assert.equal(engine.guide_add(INVALID, verdicts[4]), (1 << source.families.length) - 1);
assert.equal(engine.guide_count(0), 0);

console.log(`test-drill-wasm: ok (${source.pages.length} pages, ${source.families.length} patterns)`);
