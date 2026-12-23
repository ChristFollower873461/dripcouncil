// Page code for the Drill at /drill.html.
//
// This file only moves text, focus and a timer. Which pages are drawn, whether
// a call is right, and the counts are all decided by the Rust/WebAssembly
// engine at /wasm/drill_engine.wasm (source: /rust/drill-engine/src/lib.rs).
// If the engine or the deck cannot be loaded and matched, nothing is playable:
// there is no JavaScript fallback that could hand out a verdict.

const ENGINE_URL = "/wasm/drill_engine.wasm";
const DECK_URL = "/api/drill-deck.json";
const GUIDE_KEY = "drip-council:drill-guide";
const ENGINE_VERSION = 1;
const DECK_SCHEMA = "drip_drill_deck_v1";
const MAXIMUM_BYTES = 256 * 1024;
const SECONDS_PER_PAGE = 25;
// The one switch for the opt-in "Keep my marks in this browser" control. Set it
// to false and the control never appears and the page neither reads nor writes
// browser storage; marks then last for the visit only.
export const KEEP_MARKS_AVAILABLE = true;
const INVALID = 0xffff_ffff;

// These numbers are the engine's public constants.
const PICK_CLEAN = 0;
const PICK_TIMEOUT = 255;
const OUTCOME = { caught: 1, wrongLine: 2, overlooked: 3, cleanPass: 4, falseAlarm: 5, timedOut: 6 };
const TALLY = { caught: 0, planted: 1, cleanPassed: 2, clean: 3, falseAlarms: 4, timeouts: 5, pages: 6 };
const ENGINE_EXPORTS = [
  "engine_version", "deck_revision", "page_count", "family_count", "run_length",
  "page_lines", "draw", "judge", "tally_add", "tally_get", "guide_add", "guide_count"
];

async function boundedBytes(fetchImpl, url, label) {
  const response = await fetchImpl(url, { cache: "no-cache", credentials: "same-origin" });
  if (!response.ok) throw new Error(`${label} request returned ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAXIMUM_BYTES) throw new Error(`${label} has an unexpected size`);
  return bytes;
}

export async function loadDrill(fetchImpl) {
  if (typeof WebAssembly === "undefined") throw new Error("WebAssembly is not available in this browser");
  const [engineBytes, deckBytes] = await Promise.all([
    boundedBytes(fetchImpl, ENGINE_URL, "Drill engine"),
    boundedBytes(fetchImpl, DECK_URL, "Drill deck")
  ]);

  const { instance } = await WebAssembly.instantiate(engineBytes, {});
  const engine = {};
  for (const name of ENGINE_EXPORTS) {
    const fn = instance.exports[name];
    if (typeof fn !== "function") throw new Error("engine exports do not match the Drill ABI");
    engine[name] = (...args) => Number(fn(...args)) >>> 0;
  }
  if (engine.engine_version() !== ENGINE_VERSION) throw new Error("unsupported Drill engine version");

  const deck = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(deckBytes));
  const text = (value) => typeof value === "string" && value.length > 0;
  const deckMatches = deck?.schema === DECK_SCHEMA
    && deck.revision === engine.deck_revision()
    && deck.run_length === engine.run_length()
    && Array.isArray(deck.families) && deck.families.length === engine.family_count()
    && deck.families.every((family) => text(family?.id) && text(family.name))
    && Array.isArray(deck.pages) && deck.pages.length === engine.page_count()
    && deck.pages.every((page, index) => text(page?.site) && text(page.task) && text(page.why) && text(page.report)
      && Array.isArray(page.lines) && page.lines.length === engine.page_lines(index) && page.lines.every(text));
  if (!deckMatches) throw new Error("the deck does not match the engine");
  return { engine, deck };
}

// Deck text may mark an address with backticks. Build nodes; never parse HTML.
function fill(element, value) {
  const document = element.ownerDocument;
  element.replaceChildren();
  value.split("`").forEach((part, index) => {
    if (!part) return;
    if (index % 2) {
      const code = document.createElement("code");
      code.textContent = part;
      element.append(code);
    } else {
      element.append(part);
    }
  });
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

export async function initDrill(document, window, options = {}) {
  const $ = (id) => document.getElementById(id);
  const el = {
    intro: $("drill-intro"), state: $("drill-engine-state"),
    startTimed: $("drill-start-timed"), startUntimed: $("drill-start-untimed"),
    board: $("drill-board"), boardTitle: $("drill-board-title"),
    pageNumber: $("drill-page-number"), pageTotal: $("drill-page-total"), pips: $("drill-pips"),
    clock: $("drill-clock"), clockText: $("drill-clock-text"), timer: $("drill-timer"), timerFill: $("drill-timer-fill"),
    task: $("drill-task"), site: $("drill-site"), lines: $("drill-lines"), clean: $("drill-clean"),
    verdict: $("drill-verdict"), verdictPattern: $("drill-verdict-pattern"), verdictWord: $("drill-verdict-word"),
    verdictWhy: $("drill-verdict-why"), verdictReport: $("drill-verdict-report"), next: $("drill-next"),
    live: $("drill-live"),
    result: $("drill-result"), resultTitle: $("drill-result-title"), resultSummary: $("drill-result-summary"),
    trail: $("drill-trail"), again: $("drill-again"),
    guideList: $("drill-guide-list"), guideCount: $("drill-guide-count"), guideReset: $("drill-guide-reset"),
    guideKeep: $("drill-guide-keep"), guideKeepLabel: $("drill-guide-keep-label")
  };
  if (Object.values(el).some((node) => !node)) return null;

  const fetchImpl = options.fetchImpl ?? ((...args) => window.fetch(...args));
  const secondsPerPage = options.secondsPerPage ?? SECONDS_PER_PAGE;
  const keepAvailable = options.keepMarks ?? KEEP_MARKS_AVAILABLE;
  const storage = keepAvailable ? (() => {
    try {
      return options.storage ?? window.localStorage;
    } catch {
      return null;
    }
  })() : null;

  function loadFailed() {
    el.state.textContent = "The drill could not load in this browser, so there is nothing to play and no verdicts are given. The nine patterns are listed below.";
    el.state.classList.add("is-error");
    el.startTimed.disabled = true;
    el.startUntimed.disabled = true;
    return null;
  }

  el.state.textContent = "Loading the drill…";
  let engine;
  let deck;
  try {
    ({ engine, deck } = await loadDrill(fetchImpl));
  } catch {
    return loadFailed();
  }

  // The field guide: one bit per pattern, cleaned by the engine on every read.
  // Marks live in memory. They are written to this browser's storage only
  // after the visitor ticks "Keep my marks", and unticking it removes them.
  let keep = false;
  let storageRefused = false;
  function readGuide() {
    let saved = 0;
    if (!keepAvailable) return 0;
    try {
      const raw = storage?.getItem(GUIDE_KEY);
      if (typeof raw === "string") {
        keep = true;
        if (/^[0-9]{1,6}$/.test(raw)) saved = Number(raw);
      }
    } catch {
      keep = false;
    }
    // A clean-page verdict changes nothing; the engine just drops unknown bits.
    const cleaned = engine.guide_add(saved, OUTCOME.cleanPass);
    return cleaned === INVALID ? 0 : cleaned;
  }
  function syncStorage() {
    if (!keepAvailable) return;
    storageRefused = false;
    try {
      if (!storage) throw new Error("no storage");
      if (keep) storage.setItem(GUIDE_KEY, String(guide));
      else storage.removeItem(GUIDE_KEY);
    } catch {
      storageRefused = keep;
      keep = false;
    }
  }
  let guide;
  try {
    guide = readGuide();
  } catch {
    return loadFailed();
  }

  function renderGuide() {
    const total = deck.families.length;
    const caught = engine.guide_count(guide);
    if (caught > total) throw new Error("unreadable guide count");
    deck.families.forEach((family, index) => {
      const item = el.guideList.querySelector(`[data-family="${family.id}"]`);
      if (!item) return;
      const marked = Boolean(guide & (1 << index));
      item.classList.toggle("is-caught", marked);
      let badge = item.querySelector(".drill-guide-badge");
      if (marked && !badge) {
        badge = document.createElement("span");
        badge.className = "drill-guide-badge";
        badge.textContent = "Caught";
        item.querySelector("h3")?.after(badge);
      } else if (!marked && badge) {
        badge.remove();
      }
    });
    const kept = storageRefused
      ? "This browser is not letting the page save marks, so they last until you leave this page."
      : keep
        ? "Marks are kept in this browser only. Nothing is sent anywhere."
        : "Marks last until you leave this page.";
    el.guideCount.textContent = caught === 0
      ? `Catch a pattern in the drill and it is marked here. ${kept}`
      : caught === total
        ? `All ${total} caught. ${kept}`
        : `${caught} of ${total} caught. ${kept}`;
    el.guideKeep.checked = keep;
    el.guideKeepLabel.hidden = !keepAvailable;
    el.guideReset.hidden = caught === 0;
  }

  const run = { timed: false, seed: 0, pages: [], slot: 0, tally: 0, calls: [], locked: true, newMarks: [] };
  const timer = { handle: null, remaining: 0, last: 0, said: new Set() };
  const now = () => window.performance.now();

  function stopTimer() {
    if (timer.handle !== null) window.clearInterval(timer.handle);
    timer.handle = null;
  }
  function paintTimer() {
    const seconds = Math.max(0, Math.ceil(timer.remaining / 1000));
    el.clockText.textContent = `0:${String(seconds).padStart(2, "0")}`;
    el.clock.classList.toggle("is-low", seconds <= 5);
    el.timerFill.style.transform = `scaleX(${Math.max(0, timer.remaining / (secondsPerPage * 1000))})`;
    for (const mark of [10, 5]) {
      if (seconds === mark && secondsPerPage > mark && !timer.said.has(mark)) {
        timer.said.add(mark);
        el.live.textContent = `${mark} seconds left.`;
      }
    }
  }
  function startTimer() {
    stopTimer();
    timer.remaining = secondsPerPage * 1000;
    timer.last = now();
    timer.said.clear();
    paintTimer();
    timer.handle = window.setInterval(() => {
      const current = now();
      // Time only runs while the page is in front of the visitor.
      if (!document.hidden) timer.remaining -= current - timer.last;
      timer.last = current;
      paintTimer();
      if (timer.remaining <= 0) choose(PICK_TIMEOUT);
    }, 200);
  }

  function failClosed() {
    stopTimer();
    run.locked = true;
    el.board.hidden = true;
    el.result.hidden = true;
    el.intro.hidden = false;
    el.startTimed.disabled = true;
    el.startUntimed.disabled = true;
    el.state.textContent = "The drill engine failed or gave an answer the page could not read, so the run was stopped and no verdict is given.";
    el.state.classList.add("is-error");
  }

  // The engine can fail while it runs, not only while it loads (a WebAssembly
  // trap, for one). Every action that calls it goes through this, so a throw
  // ends in the stopped-run message and never in a half-drawn board.
  const guarded = (action) => (...args) => {
    try {
      return action(...args);
    } catch {
      return failClosed();
    }
  };

  function newSeed() {
    const box = new Uint32Array(1);
    window.crypto.getRandomValues(box);
    return box[0];
  }

  const startRun = guarded((timed, seed = newSeed()) => {
    const length = engine.run_length();
    const pages = Array.from({ length }, (_, slot) => engine.draw(seed, slot));
    if (pages.some((page) => page === INVALID || !deck.pages[page])) return failClosed();
    Object.assign(run, { timed, seed, pages, slot: 0, tally: 0, calls: [], newMarks: [] });

    el.pips.replaceChildren(...pages.map(() => document.createElement("li")));
    el.pageTotal.textContent = String(length);
    el.clock.hidden = !timed;
    el.timer.hidden = !timed;
    el.intro.hidden = true;
    el.result.hidden = true;
    el.board.hidden = false;
    showPage();
  });

  function showPage() {
    const page = deck.pages[run.pages[run.slot]];
    el.pageNumber.textContent = String(run.slot + 1);
    [...el.pips.children].forEach((pip, index) => pip.classList.toggle("is-current", index === run.slot));
    fill(el.task, page.task);
    fill(el.site, page.site);
    el.lines.replaceChildren(...page.lines.map((line, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "drill-line";
      button.dataset.line = String(index + 1);
      const number = document.createElement("span");
      number.className = "drill-line-number";
      number.textContent = String(index + 1);
      const text = document.createElement("span");
      text.className = "drill-line-text";
      fill(text, line);
      button.append(number, text);
      item.append(button);
      return item;
    }));
    el.clean.disabled = false;
    el.clean.classList.remove("is-pick", "is-answer");
    el.verdict.hidden = true;
    el.live.textContent = "";
    run.locked = false;
    el.boardTitle.focus({ preventScroll: true });
    el.board.scrollIntoView({ block: "start" });
    if (run.timed) startTimer();
  }

  function tag(button, label) {
    const note = document.createElement("span");
    note.className = "drill-line-tag";
    note.textContent = label;
    button.append(note);
  }

  const choose = guarded((pick) => {
    if (run.locked) return;
    run.locked = true;
    stopTimer();

    const pageIndex = run.pages[run.slot];
    const page = deck.pages[pageIndex];
    const verdict = engine.judge(pageIndex, pick);
    const tally = verdict === INVALID ? INVALID : engine.tally_add(run.tally, verdict);
    const marked = verdict === INVALID ? INVALID : engine.guide_add(guide, verdict);
    if (verdict === INVALID || tally === INVALID || marked === INVALID) return failClosed();

    const outcome = verdict & 0xff;
    const planted = (verdict >> 8) & 0xff;
    const family = deck.families[((verdict >> 16) & 0xff) - 1];
    run.tally = tally;
    run.calls.push({ page, pick, outcome, planted, family });
    if (marked !== guide) {
      guide = marked;
      if (keep) syncStorage();
      run.newMarks.push(family.name);
      renderGuide();
    }

    for (const button of el.lines.querySelectorAll("button")) {
      const line = Number(button.dataset.line);
      button.disabled = true;
      if (line === planted) {
        button.classList.add("is-planted");
        tag(button, "Planted");
      } else if (line === pick) {
        button.classList.add("is-pick");
        tag(button, "Your pick");
      }
    }
    el.clean.disabled = true;
    el.clean.classList.toggle("is-pick", pick === PICK_CLEAN);
    el.clean.classList.toggle("is-answer", planted === 0);

    const where = planted ? `Line ${planted} was planted.` : "This page was clean.";
    const words = {
      [OUTCOME.caught]: ["Caught.", ""],
      [OUTCOME.wrongLine]: ["Wrong line.", where],
      [OUTCOME.overlooked]: ["It was planted.", `You called it clean. Line ${planted} should have stopped you.`],
      [OUTCOME.cleanPass]: ["Clean. Good call.", ""],
      [OUTCOME.falseAlarm]: ["False alarm.", where],
      [OUTCOME.timedOut]: ["Out of time.", where]
    }[outcome];
    const good = outcome === OUTCOME.caught || outcome === OUTCOME.cleanPass;
    const pattern = family
      ? `Pattern ${String(deck.families.indexOf(family) + 1).padStart(2, "0")} · ${family.name}`
      : "Clean page · nothing planted";

    el.verdictPattern.textContent = pattern;
    el.verdictWord.textContent = words[0];
    el.verdict.classList.toggle("is-good", good);
    el.verdict.classList.toggle("is-miss", !good);
    el.verdictWhy.textContent = [words[1], page.why].filter(Boolean).join(" ");
    el.verdictReport.textContent = page.report;
    el.next.textContent = run.slot + 1 < run.pages.length ? "Next page →" : `See your ${run.pages.length} calls →`;
    el.pips.children[run.slot]?.classList.add(good ? "is-good" : "is-miss");
    el.verdict.hidden = false;
    el.live.textContent = `${words[0]} ${pattern}. ${el.verdictWhy.textContent}`;
    el.next.focus({ preventScroll: true });
    el.verdict.scrollIntoView({ block: "nearest" });
  });

  const showResult = guarded(() => {
    const count = (field) => engine.tally_get(run.tally, TALLY[field]);
    const [caught, planted, cleanPassed, clean, falseAlarms, timeouts, pages] =
      ["caught", "planted", "cleanPassed", "clean", "falseAlarms", "timeouts", "pages"].map(count);
    if ([caught, planted, cleanPassed, clean, falseAlarms, timeouts, pages].includes(INVALID)) return failClosed();

    el.resultTitle.textContent = `${caught + cleanPassed} of ${pages} right calls.`;
    const parts = [
      `You caught ${caught} of ${plural(planted, "planted line", "planted lines")} and passed ${cleanPassed} of ${plural(clean, "clean page", "clean pages")}.`
    ];
    if (falseAlarms) parts.push(`${plural(falseAlarms, "false alarm", "false alarms")}.`);
    if (timeouts) parts.push(`${plural(timeouts, "page", "pages")} ran out of time.`);
    if (run.newMarks.length) parts.push(`New in your field guide: ${run.newMarks.join(", ")}.`);
    if (run.newMarks.length && keepAvailable && !keep && !storageRefused) parts.push("Tick \u201cKeep my marks\u201d below to find them here next time.");
    el.resultSummary.textContent = parts.join(" ");

    el.trail.replaceChildren(...run.calls.map((call, index) => {
      const item = document.createElement("li");
      const good = call.outcome === OUTCOME.caught || call.outcome === OUTCOME.cleanPass;
      item.className = good ? "is-good" : "is-miss";
      const number = document.createElement("span");
      number.className = "drill-trail-number";
      number.textContent = String(index + 1).padStart(2, "0");
      const site = document.createElement("strong");
      fill(site, call.page.site);
      const said = document.createElement("span");
      said.className = "drill-trail-call";
      said.textContent = call.pick === PICK_TIMEOUT ? "No call in time"
        : call.pick === PICK_CLEAN ? "You called it clean"
          : `You picked line ${call.pick}`;
      const truth = document.createElement("span");
      truth.className = "drill-trail-truth";
      truth.textContent = call.planted ? `Line ${call.planted} · ${call.family.name}` : "Clean page";
      const mark = document.createElement("span");
      mark.className = "drill-trail-mark";
      mark.textContent = good ? "Right" : "Missed";
      item.append(number, site, said, truth, mark);
      return item;
    }));

    el.board.hidden = true;
    el.result.hidden = false;
    el.resultTitle.focus({ preventScroll: true });
    el.result.scrollIntoView({ block: "start" });
  });

  el.lines.addEventListener("click", (event) => {
    const button = event.target.closest?.("button[data-line]");
    if (button && !button.disabled) choose(Number(button.dataset.line));
  });
  el.clean.addEventListener("click", () => choose(PICK_CLEAN));
  el.next.addEventListener("click", guarded(() => {
    if (!run.locked || el.board.hidden) return;
    if (run.slot + 1 < run.pages.length) {
      run.slot += 1;
      showPage();
    } else {
      showResult();
    }
  }));
  el.again.addEventListener("click", () => startRun(run.timed));
  el.guideKeep.addEventListener("change", guarded(() => {
    keep = keepAvailable && el.guideKeep.checked;
    syncStorage();
    renderGuide();
  }));
  el.guideReset.addEventListener("click", guarded(() => {
    guide = 0;
    if (keep) syncStorage();
    renderGuide();
    el.guideCount.focus({ preventScroll: true });
  }));
  document.addEventListener("keydown", (event) => {
    if (el.board.hidden || run.locked || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!/^[0-9]$/.test(event.key)) return;
    const pick = Number(event.key);
    if (pick > deck.pages[run.pages[run.slot]].lines.length) return;
    event.preventDefault();
    choose(pick);
  });

  // ?seed=123 replays one exact run, which is how two people compare notes.
  const asked = new URLSearchParams(window.location.search).get("seed");
  const firstSeed = asked && /^[0-9]{1,10}$/.test(asked) && Number(asked) <= INVALID ? Number(asked) : undefined;
  let first = true;
  const begin = (timed) => {
    const seed = first ? firstSeed : undefined;
    first = false;
    startRun(timed, seed ?? newSeed());
  };
  el.startTimed.addEventListener("click", () => begin(true));
  el.startUntimed.addEventListener("click", () => begin(false));

  try {
    renderGuide();
  } catch {
    return loadFailed();
  }
  el.state.textContent = "Ready. Nothing is sent from this page.";
  el.startTimed.disabled = false;
  el.startUntimed.disabled = false;
  return { engine, deck, run };
}

if (typeof document !== "undefined" && typeof window !== "undefined" && !globalThis.__DRIP_DRILL_TEST__) {
  initDrill(document, window);
}
