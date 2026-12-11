import assert from 'node:assert/strict';
import test from 'node:test';
import { capturePhoneUrl, readCaptureToken } from './captureLink.ts';
import { createCaptureUpload, createPhoneCreatorCheck } from './phoneCapture.ts';
import { createStudioCaptureController } from './studioCapture.ts';

const target = { projectId: 'project-1', projectRevision: 3, clipRevision: 1 };
const token = 'b'.repeat(64);
const expiresAt = new Date(60_000).toISOString();
const ref = { pairingId: 'pair-1', studioSessionId: 'tab-1', target };
const receipt = {
  pairingId: ref.pairingId,
  studioSessionId: ref.studioSessionId,
  uploadRequestId: 'upload-id',
  previous: target,
  current: { ...target, projectRevision: 4, clipRevision: 2 },
  clip: { assetId: 'protected-clip', fileName: 'take.mov', contentType: 'video/quicktime', sizeBytes: 12 },
};
const ready = (value) => ({ status: 'ready', value });
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

function fakeClock() {
  let now = 0;
  const jobs = [];
  return {
    now: () => now,
    schedule(task, delay) {
      const job = { task, delay };
      jobs.push(job);
      return () => {
        const index = jobs.indexOf(job);
        if (index >= 0) jobs.splice(index, 1);
      };
    },
    jobs,
    next() {
      const job = jobs.shift();
      now += job.delay;
      job.task();
    },
  };
}

function setup(pollPairing, getAssetSource = async () => ready({
  assetId: receipt.clip.assetId, url: 'https://files.example/clip', expiresAt,
})) {
  let active = target;
  const states = [];
  const cancelled = [];
  const loaded = [];
  const videos = [];
  const clock = fakeClock();
  const controller = createStudioCaptureController({
    captures: {
      createPairing: async () => ready({ ref, token, expiresAt }),
      pollPairing,
      cancelPairing: async (value) => { cancelled.push(value); return ready(); },
    },
    uploads: { getAssetSource },
    publicOrigin: 'https://studio.example',
    studioSessionId: 'tab-1',
    getCurrentRevision: () => active,
    onState: (state) => states.push(state),
    onReady: (value, video) => loaded.push({ value, video }),
    loadVideo: async (url) => {
      const video = { url, removeAttribute() {}, load() {} };
      videos.push(video);
      return video;
    },
    clock,
  });
  return { controller, states, cancelled, loaded, videos, clock, switchTo: (revision) => { active = revision; } };
}

test('captures only public HTTPS links and restores the fragment token through same-tab sign-in', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  const link = capturePhoneUrl('https://studio.example', token);
  assert.equal(link.pathname, '/capture');
  assert.equal(link.search, '');
  assert.equal(readCaptureToken(link.hash, storage, 5), token);
  assert.equal(readCaptureToken('', storage, 6), token);
  assert.equal(readCaptureToken('', storage, 600_006), null);
  assert.equal(capturePhoneUrl('http://studio.example', token), null);
  assert.equal(capturePhoneUrl('https://localhost:8000', token), null);
  for (const origin of ['https://192.168.0.10', 'https://10.1.2.3', 'https://[fd00::1]', 'https://studio.internal']) {
    assert.equal(capturePhoneUrl(origin, token), null);
  }
  assert.equal(readCaptureToken(`#pair=${token}&pair=${token}`, storage, 7), null);
});

test('creator timeout exposes a retry and ignores a response from the stalled first attempt', async () => {
  const clock = fakeClock();
  const first = deferred();
  const second = deferred();
  const attempts = [];
  const creator = createPhoneCreatorCheck({
    getCreator({ signal }) {
      attempts.push(signal);
      return attempts.length === 1 ? first.promise : second.promise;
    },
  }, clock.schedule);
  const stalled = creator.check();
  assert.deepEqual(clock.jobs.map(({ delay }) => delay), [12_000]);
  clock.next();
  assert.match((await stalled).error.message, /timed out/i);
  assert.equal(attempts[0].aborted, true);
  const retry = creator.check();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].aborted, false);
  first.resolve(ready(null));
  second.resolve(ready({ creatorId: 'phone-creator' }));
  assert.deepEqual(await retry, ready({ creatorId: 'phone-creator' }));
  assert.equal(clock.jobs.length, 0);
});

test('phone upload does not overlap and retries the selected file with the same ID', async () => {
  const first = deferred();
  const input = [];
  let next = 0;
  const send = createCaptureUpload({ uploadCapture: async (request) => {
    input.push(request);
    return input.length === 1 ? first.promise : ready(receipt);
  } }, token, () => `id-${++next}`);
  const file = new File(['first'], 'clip.mov');
  const pending = send(file);
  assert.equal(send(file), pending);
  first.resolve({ status: 'failed', error: { code: 'unexpected', message: 'Network dropped' } });
  await pending;
  await send(file);
  await send(new File(['different'], 'other.mov'));
  assert.deepEqual(input.map(({ requestId }) => requestId), ['id-1', 'id-1', 'id-2']);
});

test('waits for each poll, respects retry hints, and restarts normal polling after recovery', async () => {
  const first = deferred();
  let polls = 0;
  const { controller, clock, states, cancelled } = setup(async () => {
    polls++;
    if (polls === 1) return first.promise;
    return ready({ status: 'waiting', retryAfterMs: 100 });
  });
  await controller.start();
  assert.equal(polls, 1);
  assert.deepEqual(clock.jobs.map(({ delay }) => delay), [12_000]);
  first.resolve({ status: 'failed', error: { code: 'rate_limited', message: 'Busy', retryAfterMs: 4500 } });
  await tick();
  assert.equal(clock.jobs[0].delay, 4500);
  assert.equal(states.at(-1).retry, 'scheduled');
  clock.next();
  await tick();
  assert.equal(polls, 2);
  assert.equal(clock.jobs[0].delay, 1000);
  controller.dispose();
  assert.equal(clock.jobs.length, 0);
  assert.deepEqual(cancelled, [ref]);
});

test('aborts a hung studio poll and a replacement pairing ignores the late receipt', async () => {
  const old = deferred();
  let oldSignal;
  let polls = 0;
  const { controller, clock, states, loaded } = setup(async (_ref, options) => {
    if (++polls === 1) {
      oldSignal = options.signal;
      return old.promise;
    }
    return ready({ status: 'waiting', retryAfterMs: 1000 });
  });
  await controller.start();
  clock.next();
  await tick();
  assert.equal(oldSignal.aborted, true);
  assert.equal(states.at(-1).retry, 'scheduled');
  controller.stop();
  await controller.start();
  await tick();
  assert.equal(polls, 2);
  old.resolve(ready({ status: 'received', receipt }));
  await tick();
  assert.equal(states.at(-1).status, 'waiting');
  assert.equal(loaded.length, 0);
  controller.dispose();
});

test('ignores a receipt after the studio replaces its current clip', async () => {
  const pending = deferred();
  const { controller, switchTo, states, cancelled, loaded, videos, clock } = setup(async () => pending.promise);
  await controller.start();
  switchTo({ ...target, projectRevision: 4, clipRevision: 2 });
  pending.resolve(ready({ status: 'received', receipt }));
  await tick();
  assert.equal(states.at(-1).status, 'idle');
  assert.equal(clock.jobs.length, 0);
  assert.equal(loaded.length, 0);
  assert.equal(videos.length, 0);
  assert.deepEqual(cancelled, [ref]);
});

test('loads a matching receipt once and retries signing without resuming polling', async () => {
  let polls = 0;
  let sourceCalls = 0;
  const { controller, states, loaded, videos, clock } = setup(async () => {
    polls++;
    return ready({ status: 'received', receipt });
  }, async () => {
    sourceCalls++;
    if (sourceCalls === 1) return { status: 'failed', error: { code: 'unexpected', message: 'Signed media unavailable' } };
    return ready({ assetId: receipt.clip.assetId, url: 'https://media.example/take', expiresAt });
  });
  await controller.start();
  await tick();
  assert.equal(states.at(-1).retry, 'clip');
  await controller.retry();
  assert.equal(polls, 1);
  assert.equal(sourceCalls, 2);
  assert.equal(clock.jobs.length, 0);
  assert.equal(videos[0].url, 'https://media.example/take');
  assert.equal(loaded[0].value, receipt);
  assert.equal(states.at(-1).status, 'ready');
});

test('expires hung signing without a stale clip load and allows a fresh private link', async () => {
  const old = deferred();
  let signSignal;
  let attempts = 0;
  const { controller, clock, loaded, states, videos } = setup(async () => ready({ status: 'received', receipt }),
    async (_assetId, options) => {
      if (++attempts === 1) {
        signSignal = options.signal;
        return old.promise;
      }
      return ready({ assetId: receipt.clip.assetId, url: 'https://files.example/new', expiresAt });
    });
  await controller.start();
  await tick();
  assert.deepEqual(clock.jobs.map(({ delay }) => delay), [12_000]);
  clock.next();
  await tick();
  assert.equal(signSignal.aborted, true);
  assert.equal(states.at(-1).retry, 'clip');
  await controller.retry();
  old.resolve(ready({ assetId: receipt.clip.assetId, url: 'https://files.example/old', expiresAt }));
  await tick();
  assert.deepEqual(videos.map(({ url }) => url), ['https://files.example/new']);
  assert.equal(loaded.length, 1);
  assert.equal(states.at(-1).status, 'ready');
});

test('phone upload timeout releases the in-flight state and keeps the same upload request ID', async () => {
  const old = deferred();
  const clock = fakeClock();
  const inputs = [];
  let oldSignal;
  const send = createCaptureUpload({
    uploadCapture: async (input, options) => {
      inputs.push(input.requestId);
      if (inputs.length === 1) {
        oldSignal = options.signal;
        return old.promise;
      }
      return ready(receipt);
    },
  }, token, () => 'same-upload', clock.schedule);
  const file = new File(['video'], 'clip.mov');
  const first = send(file);
  clock.next();
  assert.equal((await first).error.code, 'unexpected');
  assert.equal(oldSignal.aborted, true);
  assert.deepEqual(await send(file), ready(receipt));
  old.resolve(ready({ ...receipt, uploadRequestId: 'late-stale' }));
  assert.deepEqual(inputs, ['same-upload', 'same-upload']);
});
