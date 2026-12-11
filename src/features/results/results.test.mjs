import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as flush, setTimeout as wait } from 'node:timers/promises';
import { createResultsPoller } from './polling.ts';
import { ballotForCreative, summarizeAudience } from './summary.ts';

const ref = { projectId: 'project', voteSessionId: 'one', creativeRevision: 2, fingerprint: 'sha256:' + '0'.repeat(64) };
const empty = (session) => ({
  status: 'ready', value: { session, counts: { RAW: 0, A: 0, B: 0, C: 0, D: 0, E: 0 }, totalVotes: 0 },
});

test('results correlate to the approved displayed creative and handle zero votes and ties', () => {
  const ballot = { session: ref, status: 'open' };
  assert.equal(ballotForCreative(ref, ballot), ballot);
  assert.equal(ballotForCreative({ ...ref, creativeRevision: 3 }, ballot), null);
  assert.equal(ballotForCreative({ ...ref, fingerprint: null }, ballot), null);
  assert.equal(ballotForCreative({ ...ref, fingerprint: 'sha256:' + '1'.repeat(64) }, ballot), null);
  assert.deepEqual(summarizeAudience(empty(ref).value), {
    leaders: [], preference: { RAW: 0, A: 0, B: 0, C: 0, D: 0, E: 0 },
  });
  assert.deepEqual(summarizeAudience({ session: ref, counts: { RAW: 2, A: 1, B: 2, C: 0, D: 0, E: 0 }, totalVotes: 5 }), {
    leaders: ['RAW', 'B'], preference: { RAW: 0.4, A: 0.2, B: 0.4, C: 0, D: 0, E: 0 },
  });
});

test('switching targets releases an aborted request even when the provider ignores cancellation', async (t) => {
  const states = [];
  const requests = [];
  const poller = createResultsPoller({
    getResults(session, { signal }) {
      return new Promise((resolve) => requests.push({ session, signal, resolve }));
    },
  }, (state) => states.push(state));
  t.after(() => poller.dispose());

  poller.setTarget('live', { session: ref, status: 'open' });
  const next = { ...ref, voteSessionId: 'two', creativeRevision: 3 };
  poller.setTarget('live', { session: next, status: 'open' });
  assert.equal(requests.length, 1);
  assert(requests[0].signal.aborted);

  await flush();
  assert.equal(requests.length, 2);
  requests[0].resolve(empty(ref));
  await flush();
  assert.equal(states.filter(({ status }) => status === 'ready').length, 0);
  requests[1].resolve(empty(next));
  await flush();
  assert.deepEqual(states.at(-1), { mode: 'live', ...empty(next) });
});

test('changing targets does not overlap requests with a cooperative provider', async (t) => {
  let active = 0;
  let maximum = 0;
  const poller = createResultsPoller({
    getResults(_session, { signal }) {
      active++;
      maximum = Math.max(maximum, active);
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          active--;
          resolve({ status: 'failed', error: { code: 'cancelled', message: 'Cancelled.' } });
        }, { once: true });
      });
    },
  }, () => {});
  t.after(() => poller.dispose());
  poller.setTarget('live', { session: ref, status: 'open' });
  assert.equal(active, 1);
  poller.setTarget('live', { session: { ...ref, voteSessionId: 'two' }, status: 'open' });
  await flush();
  assert.equal(active, 1);
  assert.equal(maximum, 1);
});

test('failed results stay distinct from zero and closed results support manual retry', async (t) => {
  const states = [];
  const poller = createResultsPoller({
    async getResults(session) {
      if (states.some(({ status }) => status === 'failed')) return empty(session);
      return { status: 'failed', error: { code: 'unexpected', message: 'No connection' } };
    },
  }, (state) => states.push(state), { intervalMs: 100 });
  t.after(() => poller.dispose());
  poller.setTarget('live', { session: ref, status: 'closed' });
  await flush();
  assert.equal(states.at(-1).status, 'failed');
  poller.retry();
  await flush();
  assert.equal(states.at(-1).status, 'ready');
  assert.equal(states.at(-1).value.totalVotes, 0);
});

test('timeout releases a hung tally for manual retry and suppresses its late result', async (t) => {
  const states = [];
  let request;
  let observeAbort;
  const abortObserved = new Promise((resolve) => { observeAbort = resolve; });
  const poller = createResultsPoller({
    getResults(session, { signal }) {
      if (request) return Promise.resolve(empty(session));
      signal.addEventListener('abort', observeAbort, { once: true });
      return new Promise((resolve) => { request = { session, signal, resolve }; });
    },
  }, (state) => states.push(state), { timeoutMs: 10 });
  t.after(() => poller.dispose());
  poller.setTarget('live', { session: ref, status: 'open' });
  await abortObserved;
  assert(request.signal.aborted);
  assert.equal(states.at(-1).status, 'failed');
  poller.retry();
  await flush();
  assert.deepEqual(states.at(-1), { mode: 'live', ...empty(ref) });
  request.resolve(empty(request.session));
  await flush();
  assert.equal(states.filter(({ status }) => status === 'ready').length, 1);
});

test('demo label remains visible in the default AI-only results view', async (t) => {
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());
  class Element {
    children = [];
    style = {};
    dataset = {};
    append(...children) { this.children.push(...children); }
    addEventListener() {}
    setAttribute() {}
    remove() {}
  }
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  t.after(() => {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
  });
  const { mountResults } = await import('./results.ts');
  const host = new Element();
  const results = mountResults(host, { service: null });
  t.after(results.dispose);
  results.update({
    mode: 'demo',
    displayedCreative: ref,
    ballot: null,
    director: { recommendedSlot: 'B', aiScore: 75, winnerRationale: 'Demo recommendation.' },
  });
  const panel = host.children[0];
  const demoLabel = panel.children.find((child) => child.className === 'breakframe-demo-label');
  const audience = panel.children.find((child) => child.className === 'breakframe-audience');
  assert.equal(demoLabel.textContent, 'Demo results');
  assert.equal(demoLabel.hidden, false);
  assert.equal(audience.hidden, true);
});

test('closed tally reads once and polling rejects a mismatched response from an injected service', async (t) => {
  const states = [];
  let attempts = 0;
  const poller = createResultsPoller({
    async getResults(session) {
      attempts++;
      return attempts === 1 ? empty({ ...session, voteSessionId: 'stale' }) : empty(session);
    },
  }, (state) => states.push(state), { intervalMs: 2 });
  t.after(() => poller.dispose());
  poller.setTarget('live', { session: ref, status: 'closed' });
  await flush();
  assert.equal(states.at(-1).error.code, 'stale_revision');
  poller.retry();
  await wait(15);
  assert.equal(attempts, 2);
  assert.equal(states.at(-1).status, 'ready');
});
