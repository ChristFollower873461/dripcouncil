import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { initDrill } from '../scripts/drill.mjs';

// Runs the real page module against the real page, deck and checked-in WASM.
// Nothing here touches the network: fetch is a stub that reads two local files.
const repo = new URL('../', import.meta.url);
const html = await readFile(new URL('drill.html', repo), 'utf8');
const source = JSON.parse(await readFile(new URL('drill/deck.source.json', repo), 'utf8'));
const deckText = await readFile(new URL('api/drill-deck.json', repo), 'utf8');
const wasm = await readFile(new URL('wasm/drill_engine.wasm', repo));
const GUIDE_KEY = 'drip-council:drill-guide';
const byId = new Map(source.pages.map((page) => [page.id, page]));
const siteToPages = (site) => source.pages.filter((page) => page.site === site);

async function page(t, { search = '?seed=7', wasmStatus = 200, deck = deckText, stored, brokenStorage = false, secondsPerPage, keepMarks } = {}) {
  const dom = new JSDOM(html, { url: `https://drip.example.test/drill.html${search}`, pretendToBeVisual: true });
  const w = dom.window;
  w.Element.prototype.scrollIntoView = () => {};
  const requests = [];
  const writes = [];
  const fetchImpl = async (url, init) => {
    requests.push([String(url), init?.method ?? 'GET']);
    if (url === '/wasm/drill_engine.wasm') return new Response(wasmStatus === 200 ? wasm : 'unavailable', { status: wasmStatus });
    if (url === '/api/drill-deck.json') return new Response(deck, { status: 200 });
    throw new Error(`Unexpected request: ${url}`);
  };
  w.fetch = () => { throw new Error('the page must use the fetch it was given'); };
  if (stored !== undefined) w.localStorage.setItem(GUIDE_KEY, stored);
  const storage = brokenStorage
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } }
    : {
      getItem: (key) => w.localStorage.getItem(key),
      setItem: (key, value) => { writes.push(key); w.localStorage.setItem(key, value); },
      removeItem: (key) => { writes.push(key); w.localStorage.removeItem(key); }
    };
  t.after(() => dom.window.close());

  const d = w.document;
  const pageErrors = [];
  w.addEventListener('error', (event) => { pageErrors.push(event.error ?? event.message); event.preventDefault(); });
  const ready = await initDrill(d, w, { fetchImpl, storage, secondsPerPage, keepMarks });
  const $ = (id) => d.getElementById(id);
  const h = {
    w, d, $, ready, requests, writes, pageErrors,
    current() {
      const lines = [...d.querySelectorAll('#drill-lines .drill-line-text')].map((node) => node.textContent);
      const match = siteToPages($('drill-site').textContent).find((candidate) =>
        candidate.lines.map((line) => line.replaceAll('`', '')).join('|') === lines.join('|'));
      assert.ok(match, `the page on screen must come from the deck: ${$('drill-site').textContent}`);
      return match;
    },
    pick(line) { d.querySelector(`#drill-lines button[data-line="${line}"]`).click(); },
    clean() { $('drill-clean').click(); },
    next() { $('drill-next').click(); },
    word() { return $('drill-verdict-word').textContent; },
    answerRight() {
      const now = h.current();
      if (now.planted) h.pick(now.planted); else h.clean();
      return now;
    },
    answerWrong() {
      const now = h.current();
      if (now.planted) h.clean(); else h.pick(1);
      return now;
    }
  };
  return h;
}

test('the drill loads from two local files and waits for the visitor', async (t) => {
  const h = await page(t);
  assert.ok(h.ready, 'engine and deck must load');
  assert.deepEqual(h.requests.map(([url]) => url).sort(), ['/api/drill-deck.json', '/wasm/drill_engine.wasm']);
  assert.ok(h.requests.every(([, method]) => method === 'GET'));
  assert.equal(h.$('drill-start-timed').disabled, false);
  assert.equal(h.$('drill-start-untimed').disabled, false);
  assert.equal(h.$('drill-engine-state').textContent, 'Ready. Nothing is sent from this page.');
  assert.equal(h.$('drill-board').hidden, true);
  assert.equal(h.$('drill-result').hidden, true);
  assert.deepEqual(h.writes, [], 'nothing is stored before the visitor plays');
  assert.equal(h.$('drill-guide-keep').checked, false, 'keeping marks is off until the visitor asks for it');
  assert.equal(h.$('drill-guide-keep-label').hidden, false);
});

test('by default nothing is stored: marks last for the visit only', async (t) => {
  const h = await page(t);
  h.$('drill-start-untimed').click();
  for (let slot = 0; slot < 6; slot += 1) { h.answerRight(); h.next(); }
  assert.equal(h.$('drill-result-title').textContent, '6 of 6 right calls.');
  assert.ok(h.d.querySelectorAll('#drill-guide-list li.is-caught').length >= 4, 'marks still show for this visit');
  assert.match(h.$('drill-guide-count').textContent, / of 9 caught\. Marks last until you leave this page\.$/);
  assert.match(h.$('drill-result-summary').textContent, /Tick \u201cKeep my marks\u201d below to find them here next time\.$/);
  assert.deepEqual(h.writes, [], 'no storage write without the tick');
  assert.equal(h.w.localStorage.length, 0);

  // Ticking the box saves what has been caught so far; unticking removes it again.
  const keep = h.$('drill-guide-keep');
  keep.checked = true; keep.dispatchEvent(new h.w.Event('change', { bubbles: true }));
  assert.match(h.w.localStorage.getItem(GUIDE_KEY), /^[1-9][0-9]*$/);
  assert.match(h.$('drill-guide-count').textContent, /Marks are kept in this browser only\. Nothing is sent anywhere\.$/);
  keep.checked = false; keep.dispatchEvent(new h.w.Event('change', { bubbles: true }));
  assert.equal(h.w.localStorage.getItem(GUIDE_KEY), null);
  assert.equal(h.w.localStorage.length, 0);
  assert.ok(h.d.querySelectorAll('#drill-guide-list li.is-caught').length >= 4, 'unticking forgets the copy, not the visit');
  assert.equal(h.requests.length, 2, 'none of this sends anything');
});

test('a perfect untimed run with marks kept: six right calls, a trail, one entry under the site prefix', async (t) => {
  const h = await page(t);
  h.$('drill-guide-keep').checked = true;
  h.$('drill-guide-keep').dispatchEvent(new h.w.Event('change', { bubbles: true }));
  assert.equal(h.w.localStorage.getItem(GUIDE_KEY), '0', 'the choice itself is remembered');
  h.$('drill-start-untimed').click();
  assert.equal(h.$('drill-board').hidden, false);
  assert.equal(h.$('drill-intro').hidden, true);
  assert.equal(h.$('drill-clock').hidden, true, 'no clock in an untimed run');
  assert.equal(h.d.querySelectorAll('#drill-pips li').length, 6);

  const played = [];
  for (let slot = 0; slot < 6; slot += 1) {
    assert.equal(h.$('drill-page-number').textContent, String(slot + 1));
    assert.equal(h.$('drill-verdict').hidden, true, 'no verdict before a call');
    assert.equal(h.d.querySelectorAll('.drill-line-tag').length, 0, 'nothing is marked before a call');
    const now = h.answerRight();
    played.push(now);
    assert.equal(h.word(), now.planted ? 'Caught.' : 'Clean. Good call.');
    assert.equal(h.$('drill-verdict').hidden, false);
    assert.ok(h.$('drill-verdict').classList.contains('is-good'));
    assert.ok(h.$('drill-verdict-why').textContent.includes(now.why));
    assert.equal(h.$('drill-verdict-report').textContent, now.report);
    if (now.planted) {
      const marked = h.d.querySelector('#drill-lines button.is-planted');
      assert.equal(marked.dataset.line, String(now.planted));
      assert.equal(marked.querySelector('.drill-line-tag').textContent, 'Planted');
      const family = source.families.find((candidate) => candidate.id === now.family);
      assert.ok(h.$('drill-verdict-pattern').textContent.endsWith(family.name));
    } else {
      assert.equal(h.d.querySelector('#drill-lines button.is-planted'), null);
      assert.ok(h.$('drill-clean').classList.contains('is-answer'));
      assert.equal(h.$('drill-verdict-pattern').textContent, 'Clean page · nothing planted');
    }
    assert.ok([...h.d.querySelectorAll('#drill-lines button')].every((button) => button.disabled));
    assert.equal(h.$('drill-next').textContent, slot < 5 ? 'Next page →' : 'See your 6 calls →');
    assert.equal(h.d.activeElement, h.$('drill-next'), 'focus lands on the way forward');
    h.next();
  }

  const cleanCount = played.filter((now) => !now.planted).length;
  const patterns = played.filter((now) => now.planted).map((now) => now.family);
  assert.ok(cleanCount === 1 || cleanCount === 2, 'a run has one or two clean pages');
  assert.equal(new Set(played.map((now) => now.id)).size, 6, 'no page twice');
  assert.equal(new Set(patterns).size, patterns.length, 'no pattern twice');

  assert.equal(h.$('drill-board').hidden, true);
  assert.equal(h.$('drill-result').hidden, false);
  assert.equal(h.$('drill-result-title').textContent, '6 of 6 right calls.');
  assert.match(h.$('drill-result-summary').textContent, new RegExp(`^You caught ${6 - cleanCount} of ${6 - cleanCount} planted lines and passed ${cleanCount} of ${cleanCount} clean pages?\\.`));
  assert.match(h.$('drill-result-summary').textContent, /New in your field guide: /);
  assert.doesNotMatch(h.$('drill-result-summary').textContent, /Tick/, 'no nudge once marks are being kept');
  assert.equal(h.d.querySelectorAll('#drill-trail li').length, 6);
  assert.equal(h.d.querySelectorAll('#drill-trail li.is-good').length, 6);
  assert.equal(h.d.activeElement, h.$('drill-result-title'));

  const caught = h.d.querySelectorAll('#drill-guide-list li.is-caught');
  assert.equal(caught.length, patterns.length);
  assert.deepEqual([...caught].map((item) => item.dataset.family).sort(), [...patterns].sort());
  assert.ok([...caught].every((item) => item.querySelector('.drill-guide-badge')?.textContent === 'Caught'));
  assert.equal(h.$('drill-guide-count').textContent, `${patterns.length} of 9 caught. Marks are kept in this browser only. Nothing is sent anywhere.`);
  assert.equal(h.$('drill-guide-reset').hidden, false);

  assert.ok(h.writes.length > 0);
  assert.ok(h.writes.every((key) => key === GUIDE_KEY), 'the only stored entry is the field guide');
  assert.ok(Object.keys(h.w.localStorage).every((key) => key.startsWith('drip-council:')), 'Refresh this version can clear it');
  assert.match(h.w.localStorage.getItem(GUIDE_KEY), /^[0-9]+$/);
  assert.equal(h.requests.length, 2, 'playing sends nothing');
});

test('misses are named plainly and never mark the field guide', async (t) => {
  const h = await page(t);
  h.$('drill-start-untimed').click();
  let falseAlarms = 0;
  for (let slot = 0; slot < 6; slot += 1) {
    const now = h.answerWrong();
    if (now.planted) {
      assert.equal(h.word(), 'It was planted.');
      assert.ok(h.$('drill-verdict-why').textContent.startsWith(`You called it clean. Line ${now.planted} should have stopped you.`));
      assert.ok(h.$('drill-clean').classList.contains('is-pick'));
      assert.equal(h.d.querySelector('#drill-lines button.is-planted').dataset.line, String(now.planted));
    } else {
      falseAlarms += 1;
      assert.equal(h.word(), 'False alarm.');
      assert.ok(h.$('drill-verdict-why').textContent.startsWith('This page was clean.'));
      assert.equal(h.d.querySelector('#drill-lines button.is-pick .drill-line-tag').textContent, 'Your pick');
    }
    assert.ok(h.$('drill-verdict').classList.contains('is-miss'));
    h.next();
  }
  assert.equal(h.$('drill-result-title').textContent, '0 of 6 right calls.');
  assert.match(h.$('drill-result-summary').textContent, new RegExp(`${falseAlarms} false alarms?\\.`));
  assert.doesNotMatch(h.$('drill-result-summary').textContent, /New in your field guide/);
  assert.equal(h.d.querySelectorAll('#drill-guide-list li.is-caught').length, 0);
  assert.equal(h.w.localStorage.getItem(GUIDE_KEY), null);
  assert.deepEqual(h.writes, []);
  assert.equal(h.d.querySelectorAll('#drill-trail li.is-miss').length, 6);
});

test('picking the wrong line on a planted page shows both lines', async (t) => {
  const h = await page(t);
  h.$('drill-start-untimed').click();
  while (!h.current().planted) { h.clean(); h.next(); }
  const now = h.current();
  const wrong = now.planted === 1 ? 2 : 1;
  h.pick(wrong);
  assert.equal(h.word(), 'Wrong line.');
  assert.ok(h.$('drill-verdict-why').textContent.startsWith(`Line ${now.planted} was planted.`));
  assert.equal(h.d.querySelector('#drill-lines button.is-pick').dataset.line, String(wrong));
  assert.equal(h.d.querySelector('#drill-lines button.is-planted').dataset.line, String(now.planted));
});

test('one call per page: a second click or key changes nothing', async (t) => {
  const h = await page(t);
  h.$('drill-start-untimed').click();
  const now = h.answerWrong();
  const word = h.word();
  if (now.planted) h.pick(now.planted); else h.clean();
  h.d.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: String(now.planted || 0), bubbles: true }));
  assert.equal(h.word(), word);
  for (let slot = 0; slot < 6; slot += 1) { if (slot) h.answerRight(); h.next(); }
  assert.equal(h.$('drill-result-title').textContent, '5 of 6 right calls.');
});

test('number keys make calls, and keys the page does not have are ignored', async (t) => {
  const h = await page(t);
  h.$('drill-start-untimed').click();
  const press = (key, extra = {}) => h.d.dispatchEvent(new h.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  press('7'); press('a'); press('1', { ctrlKey: true }); press('2', { metaKey: true });
  assert.equal(h.$('drill-verdict').hidden, true, 'no call from keys outside the page');
  const now = h.current();
  press(String(now.planted));
  assert.equal(h.word(), now.planted ? 'Caught.' : 'Clean. Good call.');
});

test('the same seed replays the same run; play again draws without the seed', async (t) => {
  const first = await page(t, { search: '?seed=424242' });
  const second = await page(t, { search: '?seed=424242' });
  first.$('drill-start-untimed').click();
  second.$('drill-start-timed').click();
  for (let slot = 0; slot < 6; slot += 1) {
    assert.equal(first.current().id, second.current().id);
    first.answerRight(); first.next();
    second.answerRight(); second.next();
  }
  assert.equal(second.$('drill-result-title').textContent, '6 of 6 right calls.');
  for (const bad of ['?seed=-1', '?seed=abc', '?seed=99999999999', '?seed=1e3', '?seed=']) {
    const h = await page(t, { search: bad });
    h.$('drill-start-untimed').click();
    assert.ok(byId.has(h.current().id), `${bad} falls back to a random run`);
  }
});

test('timed play: the clock shows, and running out is a miss that still explains itself', async (t) => {
  const h = await page(t, { secondsPerPage: 0.3 });
  h.$('drill-start-timed').click();
  assert.equal(h.$('drill-clock').hidden, false);
  assert.equal(h.$('drill-timer').hidden, false);
  const now = h.current();
  const deadline = Date.now() + 3000;
  while (h.$('drill-verdict').hidden && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.word(), 'Out of time.');
  assert.ok(h.$('drill-verdict-why').textContent.startsWith(now.planted ? `Line ${now.planted} was planted.` : 'This page was clean.'));
  assert.ok(h.$('drill-verdict-why').textContent.includes(now.why));
  assert.equal(h.$('drill-clock-text').textContent, '0:00');
  // The clock stops with the call: answering the next page in time is not overwritten.
  h.next();
  const after = h.answerRight();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(h.word(), after.planted ? 'Caught.' : 'Clean. Good call.');
  for (let slot = 2; slot < 6; slot += 1) { h.next(); h.answerRight(); }
  h.next();
  assert.equal(h.$('drill-result-title').textContent, '5 of 6 right calls.');
  assert.match(h.$('drill-result-summary').textContent, /1 page ran out of time\./);
  assert.equal(h.d.querySelector('#drill-trail li .drill-trail-call').textContent, 'No call in time');
});

test('if the engine cannot load there is nothing to play and no verdict', async (t) => {
  const h = await page(t, { wasmStatus: 503 });
  assert.equal(h.ready, null);
  assert.equal(h.$('drill-start-timed').disabled, true);
  assert.equal(h.$('drill-start-untimed').disabled, true);
  assert.ok(h.$('drill-engine-state').classList.contains('is-error'));
  assert.match(h.$('drill-engine-state').textContent, /could not load.*no verdicts are given/);
  h.$('drill-start-untimed').click();
  assert.equal(h.$('drill-board').hidden, true);
  assert.equal(h.d.querySelectorAll('#drill-guide-list li').length, 9, 'the patterns stay readable');
});

test('a deck that does not match the engine is refused', async (t) => {
  const deck = JSON.parse(deckText);
  const variants = [
    { ...deck, revision: deck.revision + 1 },
    { ...deck, pages: deck.pages.slice(1) },
    { ...deck, schema: 'something_else' },
    { ...deck, families: deck.families.slice(1) },
    { ...deck, run_length: 7 },
    { ...deck, pages: deck.pages.map((entry, index) => index ? entry : { ...entry, lines: entry.lines.slice(1) }) },
    { ...deck, pages: deck.pages.map((entry, index) => index ? entry : { ...entry, why: '' }) }
  ];
  for (const variant of [...variants.map((entry) => JSON.stringify(entry)), '{not json', '[]', 'null']) {
    const h = await page(t, { deck: variant });
    assert.equal(h.ready, null);
    assert.equal(h.$('drill-start-untimed').disabled, true);
    assert.ok(h.$('drill-engine-state').classList.contains('is-error'));
  }
});

test('stored marks are read back, cleaned, and can be cleared', async (t) => {
  const some = await page(t, { stored: '5' });
  assert.deepEqual([...some.d.querySelectorAll('#drill-guide-list li.is-caught')].map((item) => item.dataset.family), ['instruction', 'hurry']);
  assert.equal(some.$('drill-guide-count').textContent, '2 of 9 caught. Marks are kept in this browser only. Nothing is sent anywhere.');
  assert.equal(some.$('drill-guide-keep').checked, true, 'a saved entry means the visitor chose to keep marks');
  some.$('drill-guide-reset').click();
  assert.equal(some.d.querySelectorAll('#drill-guide-list li.is-caught').length, 0);
  assert.equal(some.d.querySelectorAll('.drill-guide-badge').length, 0);
  assert.equal(some.w.localStorage.getItem(GUIDE_KEY), '0', 'cleared marks, same choice');
  assert.equal(some.$('drill-guide-reset').hidden, true);
  some.$('drill-guide-keep').checked = false;
  some.$('drill-guide-keep').dispatchEvent(new some.w.Event('change', { bubbles: true }));
  assert.equal(some.w.localStorage.getItem(GUIDE_KEY), null, 'unticking removes the entry');

  // 1023 sets ten bits; the deck has nine patterns, so the tenth is dropped.
  const all = await page(t, { stored: '1023' });
  assert.equal(all.d.querySelectorAll('#drill-guide-list li.is-caught').length, 9, 'bits beyond nine patterns are dropped');
  assert.equal(all.$('drill-guide-count').textContent, 'All 9 caught. Marks are kept in this browser only. Nothing is sent anywhere.');

  for (const junk of ['abc', '-3', '1.5', '9999999', '<img src=x onerror=alert(1)>', '']) {
    const h = await page(t, { stored: junk });
    assert.equal(h.d.querySelectorAll('#drill-guide-list li.is-caught').length, 0, `stored ${JSON.stringify(junk)} is ignored`);
    assert.equal(h.d.querySelector('#drill-guide-list img'), null);
  }
});

test('the drill still plays when the browser refuses storage', async (t) => {
  const h = await page(t, { brokenStorage: true });
  h.$('drill-start-untimed').click();
  for (let slot = 0; slot < 6; slot += 1) { h.answerRight(); h.next(); }
  assert.equal(h.$('drill-result-title').textContent, '6 of 6 right calls.');
  assert.ok(h.d.querySelectorAll('#drill-guide-list li.is-caught').length >= 4);
  assert.match(h.$('drill-guide-count').textContent, /Marks last until you leave this page\.$/);
  // Asking to keep marks when the browser refuses says so and leaves the box unticked.
  const keep = h.$('drill-guide-keep');
  keep.checked = true; keep.dispatchEvent(new h.w.Event('change', { bubbles: true }));
  assert.equal(keep.checked, false);
  assert.match(h.$('drill-guide-count').textContent, /not letting the page save marks/);
  assert.ok(h.d.querySelectorAll('#drill-guide-list li.is-caught').length >= 4, 'the visit keeps its marks');
});

test('play six more starts a fresh run in the same mode', async (t) => {
  const h = await page(t);
  h.$('drill-start-untimed').click();
  for (let slot = 0; slot < 6; slot += 1) { h.answerRight(); h.next(); }
  h.$('drill-again').click();
  assert.equal(h.$('drill-result').hidden, true);
  assert.equal(h.$('drill-board').hidden, false);
  assert.equal(h.$('drill-page-number').textContent, '1');
  assert.equal(h.$('drill-clock').hidden, true);
  assert.equal(h.$('drill-verdict').hidden, true);
  assert.equal(h.d.querySelectorAll('#drill-pips li.is-good, #drill-pips li.is-miss').length, 0);
  for (let slot = 0; slot < 6; slot += 1) { h.answerWrong(); h.next(); }
  assert.equal(h.$('drill-result-title').textContent, '0 of 6 right calls.', 'counts start again');
});

test('deck text is placed as text; marked addresses become code, never markup', async (t) => {
  const deck = JSON.parse(deckText);
  const hostile = '<img src=x onerror=alert(1)> `sedge-end.example/<b>x</b>` tail';
  deck.pages = deck.pages.map((entry) => ({ ...entry, site: hostile, task: hostile, lines: entry.lines.map(() => hostile), why: hostile, report: hostile }));
  const h = await page(t, { deck: JSON.stringify(deck) });
  h.$('drill-start-untimed').click();
  h.pick(1);
  const board = h.$('drill-board');
  assert.equal(board.querySelector('img'), null);
  assert.equal(board.querySelector('b'), null);
  assert.equal(h.d.querySelector('#drill-lines code').textContent, 'sedge-end.example/<b>x</b>');
  assert.ok(h.$('drill-verdict-why').textContent.includes('<img src=x onerror=alert(1)>'));
  for (let slot = 0; slot < 6; slot += 1) { if (slot) h.pick(1); h.next(); }
  assert.equal(h.$('drill-result').querySelector('img'), null);
});

// ---- the engine fails in the middle of a run -------------------------------

const STOPPED = 'The drill engine failed or gave an answer the page could not read, so the run was stopped and no verdict is given.';

function assertStopped(h, label) {
  assert.deepEqual(h.pageErrors, [], `${label}: nothing may escape as an uncaught error`);
  assert.equal(h.$('drill-engine-state').textContent, STOPPED, label);
  assert.ok(h.$('drill-engine-state').classList.contains('is-error'), label);
  assert.equal(h.$('drill-board').hidden, true, `${label}: no half-drawn board`);
  assert.equal(h.$('drill-result').hidden, true, label);
  assert.equal(h.$('drill-intro').hidden, false, `${label}: the visitor is back where the message is`);
  assert.equal(h.$('drill-start-timed').disabled, true, label);
  assert.equal(h.$('drill-start-untimed').disabled, true, label);
}

const trap = () => { throw new WebAssembly.RuntimeError('unreachable executed (synthetic)'); };

test('an engine failure while judging a call stops the run and gives no verdict', async (t) => {
  for (const failing of ['judge', 'tally_add', 'guide_add']) {
    const h = await page(t);
    h.$('drill-start-untimed').click();
    h.answerRight(); h.next();                       // one good page first: this is mid-run
    assert.equal(h.$('drill-page-number').textContent, '2');
    h.ready.engine[failing] = trap;
    h.pick(1);
    assertStopped(h, failing);
    assert.equal(h.$('drill-verdict').hidden, true, `${failing}: no verdict panel`);
    assert.equal(h.d.querySelectorAll('.drill-line-tag').length, 0, `${failing}: no line is marked planted`);
    assert.doesNotMatch(h.$('drill-engine-state').textContent, /Ready/);
    // The page stays stopped: later clicks and keys do nothing.
    h.$('drill-clean').click(); h.$('drill-next').click(); h.$('drill-start-untimed').click();
    h.d.dispatchEvent(new h.w.KeyboardEvent('keydown', { key: '1', bubbles: true }));
    assertStopped(h, `${failing} afterwards`);
    assert.equal(h.requests.length, 2, 'a failure sends nothing');
  }
});

test('an engine failure on the clean call or on a timeout is handled the same way', async (t) => {
  const byButton = await page(t);
  byButton.$('drill-start-untimed').click();
  byButton.ready.engine.judge = trap;
  byButton.clean();
  assertStopped(byButton, 'clean call');

  const byClock = await page(t, { secondsPerPage: 0.2 });
  byClock.$('drill-start-timed').click();
  byClock.ready.engine.judge = trap;
  const deadline = Date.now() + 3000;
  while (!byClock.$('drill-board').hidden && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assertStopped(byClock, 'timeout');
  await new Promise((resolve) => setTimeout(resolve, 450));
  assertStopped(byClock, 'timeout, after the clock would have fired again');
});

test('an engine failure when drawing a run, or when counting it up, stops cleanly', async (t) => {
  const atStart = await page(t);
  atStart.ready.engine.draw = trap;
  atStart.$('drill-start-untimed').click();
  assertStopped(atStart, 'draw');

  const atSecondRun = await page(t);
  atSecondRun.$('drill-start-untimed').click();
  for (let slot = 0; slot < 6; slot += 1) { atSecondRun.answerRight(); atSecondRun.next(); }
  atSecondRun.ready.engine.draw = trap;
  atSecondRun.$('drill-again').click();
  assertStopped(atSecondRun, 'draw for play six more');

  for (const failing of ['tally_get', 'guide_count']) {
    const h = await page(t);
    h.$('drill-start-untimed').click();
    for (let slot = 0; slot < 5; slot += 1) { h.answerRight(); h.next(); }
    if (failing === 'guide_count') {
      // The last page is answered wrongly, so the field guide is next touched at the reset below.
      h.answerWrong(); h.next();
      h.ready.engine.guide_count = trap;
      h.$('drill-guide-reset').click();
    } else {
      h.answerRight();
      h.ready.engine.tally_get = trap;
      h.next();
    }
    assertStopped(h, failing);
    assert.equal(h.$('drill-result-title').textContent === '6 of 6 right calls.', false, `${failing}: no made-up result`);
  }
});

test('engine answers the page cannot read are a stop too, never a number on screen', async (t) => {
  for (const [failing, value] of [['judge', 0xffffffff], ['tally_add', 0xffffffff], ['guide_add', 0xffffffff], ['judge', NaN], ['judge', undefined]]) {
    const h = await page(t);
    h.$('drill-start-untimed').click();
    h.ready.engine[failing] = () => value;
    h.pick(2);
    if (Number.isNaN(value) || value === undefined) {
      // Not a verdict the engine could have produced; the counters refuse it.
      assert.equal(h.$('drill-board').hidden, true, `${failing} returning ${value}`);
    }
    assertStopped(h, `${failing} returning ${value}`);
  }
  const count = await page(t);
  count.$('drill-start-untimed').click();
  for (let slot = 0; slot < 6; slot += 1) { count.answerRight(); count.next(); }
  count.ready.engine.guide_count = () => 0xffffffff;
  count.$('drill-guide-reset').click();
  assertStopped(count, 'unreadable guide count');
  assert.doesNotMatch(count.$('drill-guide-count').textContent, /4294967295/);
});

// ---- the one switch that removes saving -------------------------------------

test('with keeping marks switched off the page never touches storage and shows no control', async (t) => {
  const h = await page(t, { keepMarks: false, stored: '511' });
  assert.equal(h.$('drill-guide-keep-label').hidden, true);
  assert.equal(h.d.querySelectorAll('#drill-guide-list li.is-caught').length, 0, 'an entry left by an earlier build is not read');
  h.$('drill-start-untimed').click();
  for (let slot = 0; slot < 6; slot += 1) { h.answerRight(); h.next(); }
  assert.equal(h.$('drill-result-title').textContent, '6 of 6 right calls.');
  assert.ok(h.d.querySelectorAll('#drill-guide-list li.is-caught').length >= 4, 'marks still fill in for the visit');
  assert.match(h.$('drill-guide-count').textContent, /Marks last until you leave this page\.$/);
  assert.doesNotMatch(h.$('drill-result-summary').textContent, /Tick/);
  // Even a forced change event cannot make it save.
  h.$('drill-guide-keep').checked = true;
  h.$('drill-guide-keep').dispatchEvent(new h.w.Event('change', { bubbles: true }));
  h.$('drill-guide-reset').click();
  assert.deepEqual(h.writes, []);
  assert.equal(h.w.localStorage.getItem(GUIDE_KEY), '511', 'untouched');
  assert.equal(h.$('drill-guide-keep-label').hidden, true);
  assert.deepEqual(h.pageErrors, []);
});
