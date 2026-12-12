import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { initAgentAssignment } from '../scripts/agent-assignment.mjs';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const START_URL = 'https://dripcouncil.org/';
const INITIAL_STATUS = 'Nothing is sent from this page.';
const SUCCESS_STATUS =
  'Assignment copied. Nothing was sent. Paste it into your agent\u2019s chat, then come back to compare its reply.';
const FAILURE_STATUS =
  'Automatic copy unavailable. The assignment is selected for manual copying. Copy it, then paste it into your agent\u2019s chat.';

function page(t, clipboard, timeout = 30) {
  const sideEffects = {
    fetches: [],
    navigations: [],
    opens: [],
    beacons: [],
    xhrs: [],
    storageWrites: [],
    submits: [],
    jsdomErrors: [],
  };

  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', err => sideEffects.jsdomErrors.push(err.message));

  const dom = new JSDOM(html, { url: START_URL, virtualConsole });
  const { window } = dom;
  const { document } = window;

  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const spyFetch = (...args) => {
    sideEffects.fetches.push(args);
    throw new Error('Unexpected fetch');
  };
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: spyFetch,
  });
  window.fetch = spyFetch;
  window.open = (...args) => {
    sideEffects.opens.push(args);
    return null;
  };
  Object.defineProperty(window.navigator, 'sendBeacon', {
    configurable: true,
    value: (...args) => {
      sideEffects.beacons.push(args);
      return false;
    },
  });
  window.XMLHttpRequest.prototype.open = function open(...args) {
    sideEffects.xhrs.push(args);
    throw new Error('Unexpected XMLHttpRequest');
  };
  for (const method of ['setItem', 'removeItem', 'clear']) {
    window.Storage.prototype[method] = function storageMutation(...args) {
      sideEffects.storageWrites.push([method, ...args]);
    };
  }
  for (const method of ['pushState', 'replaceState']) {
    window.history[method] = (...args) => {
      sideEffects.navigations.push([method, ...args]);
    };
  }
  document.addEventListener('submit', event => {
    sideEffects.submits.push(event);
    event.preventDefault();
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else delete globalThis.fetch;
    dom.window.close();
  };
  t.after(close);

  const status = document.querySelector('#agent-prompt-status');
  const statusWrites = [];
  const textContentDesc = Object.getOwnPropertyDescriptor(window.Node.prototype, 'textContent');
  Object.defineProperty(status, 'textContent', {
    configurable: true,
    get() {
      return textContentDesc.get.call(this);
    },
    set(value) {
      statusWrites.push(String(value));
      return textContentDesc.set.call(this, value);
    },
  });

  const initialExternalNodes = document.querySelectorAll('script, iframe').length;
  initAgentAssignment(document, clipboard, timeout);
  return {
    window,
    document,
    button: document.querySelector('#copy-agent-prompt'),
    prompt: document.querySelector('#agent-prompt'),
    status,
    statusWrites,
    sideEffects,
    initialExternalNodes,
    close,
  };
}

function assertNoSideEffects(h) {
  assert.equal(h.window.location.href, START_URL);
  assert.equal(h.window.history.length, 1);
  assert.equal(h.window.localStorage.length, 0);
  assert.equal(h.window.sessionStorage.length, 0);
  assert.deepEqual(h.sideEffects.fetches, []);
  assert.deepEqual(h.sideEffects.navigations, []);
  assert.deepEqual(h.sideEffects.opens, []);
  assert.deepEqual(h.sideEffects.beacons, []);
  assert.deepEqual(h.sideEffects.xhrs, []);
  assert.deepEqual(h.sideEffects.storageWrites, []);
  assert.deepEqual(h.sideEffects.submits, []);
  assert.deepEqual(h.sideEffects.jsdomErrors, []);
  assert.equal(h.document.querySelectorAll('script, iframe').length, h.initialExternalNodes);
  assert.equal(h.document.querySelectorAll('#agent-prompt-status').length, 1);
  assert.equal(h.document.querySelector('#agent-prompt-status'), h.status);
}

function assertManualFallback(h) {
  assert.equal(h.status.textContent, FAILURE_STATUS);
  assert.equal(h.document.activeElement, h.prompt);
  assert.equal(h.prompt.selectionStart, 0);
  assert.equal(h.prompt.selectionEnd, h.prompt.value.length);
}

async function settle(h) {
  const deadline = Date.now() + 1000;
  while (h.button.disabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(h.button.disabled, false);
}

test('assignment works as selectable static content without JavaScript', () => {
  const dom = new JSDOM(html);
  const prompt = dom.window.document.querySelector('#agent-prompt');
  assert.equal(prompt.readOnly, true);
  assert.match(prompt.value, /curriculum\.html\?case=case_015/);
  assert.match(prompt.value, /Do not log in, pay, upload, or send anything/);
  assert.match(prompt.value, /Distinguish sample output from your own actions/);
  assert.match(prompt.value, /answer-key pages are for me, the human\. Do not open them/);
  assert.doesNotMatch(prompt.value, /\/keys/);
  assert.equal(dom.window.document.querySelector('#copy-agent-prompt').hidden, true);
  dom.window.close();
});

test('copy success uses only the visible assignment, never launches an agent', async t => {
  const writes = [];
  const h = page(t, { writeText: async text => writes.push(text) });
  assert.equal(h.button.hidden, false);
  assert.equal(h.status.textContent, INITIAL_STATUS);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS]);
  h.button.click();
  assert.equal(h.button.disabled, true);
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value]);
  assert.doesNotMatch(writes[0], /\/keys/);
  assert.equal(h.status.textContent, SUCCESS_STATUS);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, SUCCESS_STATUS]);
  assertNoSideEffects(h);
});

test('missing clipboard API restores the control and offers manual copying', async t => {
  for (const clipboard of [undefined, {}]) {
    const h = page(t, clipboard);
    try {
      h.button.focus();
      h.prompt.setSelectionRange(2, 5);
      h.button.click();
      assert.equal(h.button.disabled, true);
      await settle(h);
      assertManualFallback(h);
      assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS]);
      assertNoSideEffects(h);
    } finally {
      h.close();
    }
  }
});

test('denied permission restores the control and offers manual copying', async t => {
  const writes = [];
  const h = page(t, {
    writeText: async text => {
      writes.push(text);
      throw new Error('Denied');
    },
  });
  h.button.focus();
  h.prompt.setSelectionRange(2, 5);
  h.button.click();
  assert.equal(h.button.disabled, true);
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value]);
  assert.doesNotMatch(writes[0], /\/keys/);
  assertManualFallback(h);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS]);
  assertNoSideEffects(h);
});

test('timeout on a write that never settles restores the control and offers manual copying', async t => {
  const writes = [];
  const h = page(t, {
    writeText: text => {
      writes.push(text);
      return new Promise(() => {});
    },
  });
  h.button.focus();
  h.prompt.setSelectionRange(2, 5);
  h.button.click();
  assert.equal(h.button.disabled, true);
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value]);
  assert.doesNotMatch(writes[0], /\/keys/);
  assertManualFallback(h);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS]);
  assertNoSideEffects(h);
});

test('late clipboard success after timeout does not overwrite the fallback message', async t => {
  const writes = [];
  let resolveWrite;
  const h = page(t, {
    writeText: text => {
      writes.push(text);
      return new Promise(resolve => {
        resolveWrite = resolve;
      });
    },
  });
  h.button.focus();
  h.prompt.setSelectionRange(2, 5);
  h.button.click();
  assert.equal(h.button.disabled, true);
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value]);
  assert.doesNotMatch(writes[0], /\/keys/);
  assertManualFallback(h);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS]);

  resolveWrite();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(h.button.disabled, false);
  assert.equal(h.status.textContent, FAILURE_STATUS);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS]);
  assert.deepEqual(writes, [h.prompt.value]);
  assertNoSideEffects(h);
});

test('copy can be retried after a denied permission', async t => {
  let denied = true;
  const writes = [];
  const h = page(t, {
    writeText: async text => {
      writes.push(text);
      if (denied) throw new Error('Denied');
    },
  });
  h.button.focus();
  h.prompt.setSelectionRange(2, 5);
  h.button.click();
  assert.equal(h.button.disabled, true);
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value]);
  assert.doesNotMatch(writes[0], /\/keys/);
  assertManualFallback(h);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS]);
  assertNoSideEffects(h);

  denied = false;
  h.button.click();
  assert.equal(h.button.disabled, true);
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value, h.prompt.value]);
  assert.doesNotMatch(writes[1], /\/keys/);
  assert.equal(h.status.textContent, SUCCESS_STATUS);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, FAILURE_STATUS, SUCCESS_STATUS]);
  assertNoSideEffects(h);
});

test('second click while a write is still pending does not start a second write', async t => {
  const writes = [];
  let resolveWrite;
  const h = page(t, {
    writeText: text => {
      writes.push(text);
      return new Promise(resolve => {
        resolveWrite = resolve;
      });
    },
  }, 500);
  h.button.click();
  assert.equal(h.button.disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [h.prompt.value]);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS]);

  h.button.click();
  h.button.dispatchEvent(new h.window.MouseEvent('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [h.prompt.value]);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS]);
  assert.equal(h.button.disabled, true);

  resolveWrite();
  await settle(h);
  assert.deepEqual(writes, [h.prompt.value]);
  assert.doesNotMatch(writes[0], /\/keys/);
  assert.equal(h.status.textContent, SUCCESS_STATUS);
  assert.deepEqual(h.statusWrites, [INITIAL_STATUS, SUCCESS_STATUS]);
  assertNoSideEffects(h);
});

test('script safely ignores other pages', t => {
  const dom = new JSDOM('<main>Other page</main>');
  t.after(() => dom.window.close());
  assert.doesNotThrow(() => initAgentAssignment(dom.window.document));
});
