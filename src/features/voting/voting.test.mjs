import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprintCreative, VARIANT_SLOTS } from '../../../backend/base44/shared/contracts/project.ts';
import { createBallotController } from './ballot-controller.ts';
import { createDemoVotingService } from './demo.ts';
import { buildPublicBallotUrl, readBallotLink } from './links.ts';
import { createVotingHandlers } from './server.ts';
import { createVotingService } from './service.ts';
import { tallyRoomVotes } from './tally.ts';
import { createVoterSessionProvider } from './voter-session.ts';

const ref = { projectId: 'project', voteSessionId: 'round', creativeRevision: 4, fingerprint: 'sha256:' + 'f'.repeat(64) };
const ready = (value) => ({ status: 'ready', value });
const failed = (code, message = 'Request failed.') => ({ status: 'failed', error: { code, message } });
const timestamp = (seconds) => new Date(Date.UTC(2026, 11, 11, 12, 0, seconds)).toISOString();
const entry = (voteId, voterSessionId, choice, time, session = ref) => (
  { voteId, voterSessionId, choice, createdAt: timestamp(time), session }
);

test('validates exact session and count shape and projects public data', async () => {
  const calls = [];
  const controller = new AbortController();
  const service = createVotingService({
    async invoke(endpoint, body, options) {
      calls.push({ endpoint, body, signal: options?.signal });
      if (endpoint === 'voting/getBallot') {
        return ready({ status: 'open', session: { ...ref, ownerId: 'private' }, voterSessionId: 'private' });
      }
      if (endpoint === 'voting/submitVote') return ready({ session: { ...ref, creativeRevision: 3 }, choice: 'A' });
      return ready({ session: ref, counts: { RAW: 1, A: 0, B: 0, C: 0, D: 0, E: 0 }, totalVotes: 0 });
    },
  });
  const id = { projectId: ref.projectId, voteSessionId: ref.voteSessionId };
  assert.deepEqual(await service.getBallot(id, { signal: controller.signal }), ready({ status: 'open', session: ref }));
  assert.deepEqual(calls[0], { endpoint: 'voting/getBallot', body: id, signal: controller.signal });
  const wrong = await service.submitVote({ session: ref, choice: 'A', voterSessionId: 'browser' });
  assert.equal(wrong.error.code, 'stale_revision');
  assert.equal((await service.getResults(ref)).error.code, 'unexpected');
  controller.abort();
  assert.equal((await service.getBallot(id, { signal: controller.signal })).error.code, 'cancelled');
  assert.equal(calls.length, 3);
});

test('decodes the recorded choice from vote receipts and rejects missing or invalid choices', async () => {
  const payloads = [
    { session: ref },
    { session: ref, choice: 'F' },
    { session: { ...ref, privateAsset: 'private' }, choice: 'RAW', voterSessionId: 'private' },
  ];
  const service = createVotingService({ async invoke() { return ready(payloads.shift()); } });
  const attempt = { session: ref, voterSessionId: 'browser', choice: 'A' };
  assert.equal((await service.submitVote(attempt)).error.code, 'unexpected');
  assert.equal((await service.submitVote(attempt)).error.code, 'unexpected');
  assert.deepEqual(await service.submitVote(attempt), ready({ session: ref, choice: 'RAW' }));
});

test('counts the earliest exact-session row per browser and excludes the closure race', () => {
  const session = { session: ref, status: 'closed', openedAt: timestamp(2), closedAt: timestamp(9) };
  const votes = [
    entry('z', 'browser-1', 'B', 4),
    entry('b', 'browser-1', 'C', 3),
    entry('a', 'browser-1', 'A', 3),
    entry('c', 'browser-2', 'RAW', 8),
    entry('d', 'browser-3', 'RAW', 9),
    entry('e', 'browser-4', 'RAW', 11),
    entry('f', 'browser-4', 'RAW', 1),
    entry('g', 'browser-4', 'RAW', 5, { ...ref, creativeRevision: 3 }),
    entry('h', 'browser-4', 'RAW', 5, { ...ref, voteSessionId: 'other' }),
    entry('i', 'browser-4', 'RAW', 5, { ...ref, fingerprint: 'sha256:' + '0'.repeat(64) }),
  ];
  const expected = { session: ref, counts: { RAW: 1, A: 1, B: 0, C: 0, D: 0, E: 0 }, totalVotes: 2 };
  assert.deepEqual(tallyRoomVotes(session, votes), expected);
  assert.deepEqual(tallyRoomVotes(session, [...votes].reverse()), expected);
});

async function serverFixture() {
  const creative = {
    analysis: { peakTimeSec: 1.25, impactX: 0.5, impactY: 0.5, motionType: 'run', dominantColorName: 'blue' },
    look: { brandName: 'Demo', primaryHex: '#332211', accentHex: '#ffeeff', fontFamily: 'system-ui', logoAssetId: null },
    showSafeZones: false,
    showWatermark: true,
    variants: Object.fromEntries(VARIANT_SLOTS.map((slot) => [slot, {
      slot, stylePreset: 'black_ink', freezeOffsetSec: 0,
      copy: { wasBlocked: false, draftSfx: 'GO', finalSfx: 'GO', blockedReason: null },
      directorsNote: null, exportedVideoAssetId: null,
    }])),
    director: null,
  };
  const expected = { projectId: 'project', projectRevision: 7, clipRevision: 2, kitId: 'kit', kitRevision: 1, creativeRevision: 4 };
  const project = {
    ...expected, ownerId: 'owner', title: 'private title', createdAt: timestamp(1), updatedAt: timestamp(1),
    status: 'creative_ready', clip: { assetId: 'private clip', fileName: 'x.mp4', contentType: 'video/mp4', sizeBytes: 10 },
    creative, approval: null, oasisSyncedFingerprint: null,
  };
  const fingerprint = await fingerprintCreative(project);
  project.approval = { creativeRevision: expected.creativeRevision, fingerprint, approvedBy: 'owner', approvedAt: timestamp(2) };
  let record = { project, published: null };
  let currentTime = 3;
  let serial = 0;
  const rows = [];
  let beforeWrite = () => {};
  const handlers = createVotingHandlers({
    async readProject(id) { return id === expected.projectId ? record : null; },
    async replacePublication(previous, published) {
      if (record !== previous) return false;
      record = { ...record, published };
      return true;
    },
    async listVotes(session, voterSessionId) {
      return rows.filter((row) => row.session.voteSessionId === session.voteSessionId
        && (!voterSessionId || row.voterSessionId === voterSessionId));
    },
    async appendVote(input) {
      await beforeWrite();
      const row = { ...input, voteId: String(++serial), createdAt: timestamp(currentTime) };
      rows.push(row);
      return row;
    },
  }, () => timestamp(currentTime), () => 'id-' + ++serial);
  return {
    handlers, rows,
    request: { expected, fingerprint, requestId: 'open-request' },
    setTime(time) { currentTime = time; },
    enrichStoredSession(fields) {
      const { published } = record;
      const ballot = { ...published.ballot, session: { ...published.ballot.session, ...fields } };
      record = { ...record, published: { ...published, ballot } };
    },
    changeCreative() {
      record = { ...record, project: { ...project, creativeRevision: 5, projectRevision: 8, approval: null } };
    },
    raceOnAppend(run) { beforeWrite = run; },
  };
}

test('server applies owner permissions, validates approval, and returns a minimal public ballot', async () => {
  const fixture = await serverFixture();
  const { handlers, request } = fixture;
  assert.equal((await handlers.openSession(request, null)).error.code, 'unauthenticated');
  assert.equal((await handlers.openSession(request, 'other')).error.code, 'not_found');
  assert.equal((await handlers.openSession({ ...request, fingerprint: ref.fingerprint }, 'owner')).error.code, 'conflict');
  assert.equal((await handlers.openSession({ ...request, expected: { ...request.expected, clipRevision: 0 } }, 'owner')).error.code, 'stale_revision');
  const opened = await handlers.openSession(request, 'owner');
  assert.deepEqual(await handlers.openSession(request, 'owner'), opened);
  const { session } = opened.value;
  const lookup = { projectId: session.projectId, voteSessionId: session.voteSessionId };
  fixture.enrichStoredSession({ ownerId: 'owner', privateAsset: 'private clip' });
  assert.deepEqual(await handlers.getBallot({ ...lookup, projectTitle: 'ignore this' }), ready({ session, status: 'open' }));
  assert.deepEqual(await handlers.getResults(session, 'owner'), ready({
    session, counts: { RAW: 0, A: 0, B: 0, C: 0, D: 0, E: 0 }, totalVotes: 0,
  }));
  assert.equal((await handlers.getResults(session, 'other')).error.code, 'not_found');
  assert.equal((await handlers.closeSession(session, null)).error.code, 'unauthenticated');
  const input = { session, voterSessionId: 'browser', choice: 'A' };
  assert.equal((await handlers.submitVote({ ...input, choice: 'F' })).error.code, 'invalid_input');
  assert.equal((await handlers.submitVote({ ...input, session: { ...session, creativeRevision: 3 } })).error.code, 'expired');
  assert.equal(fixture.rows.length, 0);
  fixture.changeCreative();
  assert.deepEqual(await handlers.getBallot(lookup), ready({ session, status: 'closed' }));
  assert.equal((await handlers.submitVote(input)).error.code, 'expired');
  assert.equal((await handlers.getResults(session, 'owner')).error.code, 'stale_revision');
});

test('server returns idempotent submission receipts and excludes writes that race closure', async () => {
  const { handlers, request, rows, setTime, raceOnAppend } = await serverFixture();
  const { value: { session } } = await handlers.openSession(request, 'owner');
  setTime(4);
  const input = { session, voterSessionId: 'first-browser', choice: 'RAW' };
  assert.deepEqual(await handlers.submitVote(input), ready({ session, choice: 'RAW' }));
  assert.deepEqual(await handlers.submitVote({ ...input, choice: 'A' }), ready({ session, choice: 'RAW' }));
  assert.equal(rows.length, 1);

  raceOnAppend(async () => {
    setTime(5);
    assert.deepEqual(await handlers.closeSession(session, 'owner'), ready({ session, status: 'closed' }));
  });
  assert.equal((await handlers.submitVote({ ...input, voterSessionId: 'second-browser' })).error.code, 'expired');
  assert.equal(rows.length, 2);
  assert.deepEqual(await handlers.getResults(session, 'owner'), ready({
    session, counts: { RAW: 1, A: 0, B: 0, C: 0, D: 0, E: 0 }, totalVotes: 1,
  }));
  assert.deepEqual(await handlers.openSession(request, 'owner'), ready({ session, status: 'closed' }));
  const next = await handlers.openSession({ ...request, requestId: 'new-round' }, 'owner');
  assert.notEqual(next.value.session.voteSessionId, session.voteSessionId);
  assert.equal((await handlers.getResults(session, 'owner')).error.code, 'expired');
});

test('concurrent writes for one browser return the canonical choice when both rows are visible', async () => {
  const { handlers, request, rows, setTime, raceOnAppend } = await serverFixture();
  const { value: { session } } = await handlers.openSession(request, 'owner');
  setTime(4);
  let appenders = 0;
  let release;
  const bothAppending = new Promise((resolve) => { release = resolve; });
  raceOnAppend(async () => {
    if (++appenders === 2) release();
    await bothAppending;
  });

  const results = await Promise.all([
    handlers.submitVote({ session, voterSessionId: 'browser', choice: 'A' }),
    handlers.submitVote({ session, voterSessionId: 'browser', choice: 'B' }),
  ]);
  assert.deepEqual(results, [ready({ session, choice: 'A' }), ready({ session, choice: 'A' })]);
  assert.equal(rows.length, 2);
  rows.reverse();
  assert.deepEqual(await handlers.submitVote({ session, voterSessionId: 'browser', choice: 'C' }), ready({ session, choice: 'A' }));
  assert.deepEqual(await handlers.getResults(session, 'owner'), ready({
    session, counts: { RAW: 0, A: 1, B: 0, C: 0, D: 0, E: 0 }, totalVotes: 1,
  }));
});

test('ballot load rejects the wrong session and resubmits the same authorized choice on retry', async () => {
  const phases = [];
  const submissions = [];
  let reads = 0;
  const controller = createBallotController({
    session: ref,
    getVoterSessionId: () => 'browser',
    onState: (phase) => phases.push(phase),
    service: {
      async getBallot() {
        return ready({ status: 'open', session: reads++ ? ref : { ...ref, voteSessionId: 'different' } });
      },
      async submitVote(input) {
        submissions.push(input);
        return submissions.length === 1 ? failed('rate_limited') : ready({ session: ref, choice: input.choice });
      },
    },
  });
  await controller.load();
  assert.equal(phases.at(-1).status, 'load_failed');
  await controller.load();
  controller.select('A');
  const first = controller.submit();
  await controller.submit();
  await first;
  assert.equal(phases.at(-1).status, 'submit_failed');
  controller.select('C');
  await controller.submit();
  assert.deepEqual(submissions, [
    { session: ref, choice: 'A', voterSessionId: 'browser' },
    { session: ref, choice: 'A', voterSessionId: 'browser' },
  ]);
  assert.deepEqual(phases.at(-1), { status: 'submitted', choice: 'A', recordedChoice: 'A' });
  controller.dispose();
});

test('ballot rejects malformed and stale receipts then reports the previous choice for a repeat vote', async (t) => {
  const phases = [];
  const receipts = [
    { session: ref },
    { session: { ...ref, voteSessionId: 'previous-round' }, choice: 'RAW' },
    { session: ref, choice: 'RAW' },
  ];
  const controller = createBallotController({
    session: ref,
    getVoterSessionId: () => 'browser',
    onState: (phase) => phases.push(phase),
    service: {
      async getBallot() { return ready({ status: 'open', session: ref }); },
      async submitVote() { return ready(receipts.shift()); },
    },
  });
  t.after(controller.dispose);
  await controller.load();
  controller.select('A');
  await controller.submit();
  assert.equal(phases.at(-1).status, 'submit_failed');
  await controller.submit();
  assert.equal(phases.at(-1).status, 'submit_failed');
  await controller.submit();
  assert.deepEqual(phases.at(-1), { status: 'submitted', choice: 'A', recordedChoice: 'RAW' });
});

test('ballot disposal aborts outstanding loads and suppresses late responses', async () => {
  const phases = [];
  let resolve;
  let signal;
  const controller = createBallotController({
    session: ref, getVoterSessionId: () => 'unused',
    onState: (phase) => phases.push(phase),
    service: {
      getBallot(_request, options) {
        signal = options.signal;
        return new Promise((settle) => { resolve = settle; });
      },
      async submitVote() { throw new Error('unused'); },
    },
  });
  const loading = controller.load();
  await Promise.resolve();
  controller.dispose();
  assert(signal.aborted);
  await loading;
  resolve(ready({ session: ref, status: 'open' }));
  await Promise.resolve();
  assert.deepEqual(phases.map(({ status }) => status), ['loading']);
});

test('hung ballot loads and submissions release for retry and ignore late results', async (t) => {
  const phases = [];
  const loads = [];
  const submissions = [];
  const controller = createBallotController({
    session: ref,
    timeoutMs: 10,
    getVoterSessionId: () => 'browser',
    onState: (phase) => phases.push(phase),
    service: {
      getBallot(_request, { signal }) {
        if (loads.length) return Promise.resolve(ready({ status: 'open', session: ref }));
        return new Promise((resolve) => loads.push({ signal, resolve }));
      },
      submitVote(input, { signal }) {
        if (!submissions.length) return new Promise((resolve) => submissions.push({ input, signal, resolve }));
        submissions.push({ input, signal });
        return Promise.resolve(ready({ session: ref, choice: input.choice }));
      },
    },
  });
  t.after(controller.dispose);
  await controller.load();
  assert(loads[0].signal.aborted);
  assert.deepEqual(phases.at(-1), { status: 'load_failed', message: 'Loading the ballot timed out.' });
  await controller.load();
  loads[0].resolve(ready({ status: 'closed', session: ref }));
  await Promise.resolve();
  assert.equal(phases.at(-1).status, 'choosing');

  controller.select('C');
  await controller.submit();
  assert(submissions[0].signal.aborted);
  assert.deepEqual(phases.at(-1), { status: 'submit_failed', choice: 'C', message: 'Submitting the vote timed out.' });
  controller.select('B');
  await controller.submit();
  assert.deepEqual(submissions.map(({ input }) => input), [
    { session: ref, voterSessionId: 'browser', choice: 'C' },
    { session: ref, voterSessionId: 'browser', choice: 'C' },
  ]);
  submissions[0].resolve(failed('expired'));
  await Promise.resolve();
  assert.equal(phases.at(-1).status, 'submitted');
});

test('voter storage is namespaced by mode and exact ballot and tolerates denied storage', () => {
  const map = new Map();
  const storage = { getItem: (key) => map.get(key), setItem: (key, value) => map.set(key, value) };
  let count = 0;
  const mint = () => 'voter-' + ++count;
  const live = createVoterSessionProvider('live', storage, mint);
  const demo = createVoterSessionProvider('demo', storage, mint);
  assert.equal(live(ref), 'voter-1');
  assert.equal(createVoterSessionProvider('live', storage, mint)(ref), 'voter-1');
  assert.equal(demo(ref), 'voter-2');
  assert.equal(live({ ...ref, creativeRevision: 5 }), 'voter-3');
  assert.equal(live({ ...ref, voteSessionId: 'next' }), 'voter-4');
  const disabled = createVoterSessionProvider('live', {
    getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); },
  }, mint);
  assert.equal(disabled(ref), 'voter-5');
  assert.equal(disabled(ref), 'voter-5');
});

test('ballot links contain the chosen session and require a configured HTTPS public origin', () => {
  const parts = { projectId: 'project/+?x', voteSessionId: 'round & friends' };
  const link = buildPublicBallotUrl('https://studio.example.com', parts);
  assert.equal(link.origin, 'https://studio.example.com');
  assert.deepEqual(readBallotLink(link), parts);
  for (const origin of [null, '', 'http://studio.example.com', 'https://localhost.', 'https://192.168.0.3',
    'https://studio.example.com/private', 'https://account@studio.example.com', 'https://studio.example.com/#token']) {
    assert.equal(buildPublicBallotUrl(origin, parts), null);
  }
  assert.equal(readBallotLink(new URL('https://studio.example.com/vote/p?session=a&session=b')), null);
});

test('demo votes stay in their own store and retain the first browser choice after closure', async () => {
  const a = createDemoVotingService();
  const b = createDemoVotingService();
  const request = {
    requestId: 'demo',
    expected: { projectId: 'demo-project', creativeRevision: 0 },
    fingerprint: ref.fingerprint,
  };
  const { value: { session } } = await a.openSession(request);
  assert(session.voteSessionId.startsWith('demo-'));
  assert.equal((await b.getBallot(session)).error.code, 'expired');
  assert.deepEqual(await a.submitVote({ session, voterSessionId: 'browser', choice: 'RAW' }), ready({ session, choice: 'RAW' }));
  assert.deepEqual(await a.submitVote({ session, voterSessionId: 'browser', choice: 'B' }), ready({ session, choice: 'RAW' }));
  await a.closeSession(session);
  const { value: results } = await a.getResults(session);
  assert.equal(results.counts.RAW, 1);
  assert.equal(results.counts.B, 0);
  assert.equal(results.totalVotes, 1);
  assert.equal((await a.submitVote({ session, voterSessionId: 'new', choice: 'C' })).error.code, 'expired');
});
