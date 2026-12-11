import assert from 'node:assert/strict';
import test from 'node:test';
import { createCaptureServer } from './capture.ts';
import { seedOwnerBrandKits } from './brandKits.ts';
import { MAX_PRIVATE_VIDEO_BYTES } from '../privateUpload.ts';

const ownerId = 'owner-a';
const target = { projectId: 'project-a', projectRevision: 5, clipRevision: 1 };
const studioSessionId = 'tab-1';
const file = new File(['test video'], 'video.mp4', { type: 'video/mp4' });

function harness(stageVideo, now = Date.now) {
  let record = { ...target, ownerId, creativeRevision: 4, pairing: null };
  const discarded = [];
  let staged = 0;
  const projects = {
    getProject: async (id) => id === record.projectId ? structuredClone(record) : null,
    findPairingsByTokenHash: async (hash) => hash === record.pairing?.tokenHash ? [structuredClone(record)] : [],
    async compareAndSet(expected, pairing, attachment) {
      if (expected.projectId !== record.projectId || expected.ownerId !== record.ownerId
        || expected.projectRevision !== record.projectRevision || expected.clipRevision !== record.clipRevision
        || expected.creativeRevision !== record.creativeRevision
        || expected.pairing?.ref.pairingId !== record.pairing?.ref.pairingId
        || expected.pairing?.status !== record.pairing?.status) return false;

      record = attachment
        ? { ...record, ...attachment.current, creativeRevision: attachment.creativeRevision, pairing }
        : { ...record, pairing };
      return true;
    },
  };
  const assets = {
    async stageVideo() {
      const clip = { assetId: `asset-${++staged}`, fileName: file.name, contentType: file.type, sizeBytes: file.size };
      await stageVideo?.(clip);
      return clip;
    },
    async discardUnattached(asset) { discarded.push(asset.assetId); },
  };
  return { server: createCaptureServer(projects, assets, now), record: () => record, staged: () => staged, discarded };
}

test('stores the token hash, authorizes the owner, and recovers the original upload receipt', async () => {
  const { server, record, staged } = harness();
  const issued = await server.createPairing(ownerId, { target, studioSessionId, requestId: 'issue-1' });
  assert.equal(issued.status, 'ready');
  const pairing = issued.value;
  assert.equal(record().pairing.tokenHash.length, 64);
  assert.equal(JSON.stringify(record()).includes(pairing.token), false);
  assert.equal((await server.pollPairing('owner-b', pairing.ref)).error.code, 'not_found');
  const input = { pairingToken: pairing.token, requestId: 'attempt-1', file };
  assert.equal((await server.uploadCapture('owner-b', input)).error.code, 'not_found');
  assert.equal(staged(), 0);
  const received = await server.uploadCapture(ownerId, input);
  assert.equal(received.status, 'ready');
  assert.equal(received.value.current.clipRevision, target.clipRevision + 1);
  assert.equal(received.value.studioSessionId, studioSessionId);
  assert.equal(received.value.uploadRequestId, input.requestId);
  assert.deepEqual(await server.uploadCapture(ownerId, { ...input, file: new File(['test video'], file.name, { type: file.type }) }), received);
  assert.equal(record().pairing.uploadProof.length, 64);
  const substitute = new File(['fake video'], file.name, { type: file.type });
  assert.equal(substitute.size, file.size);
  assert.equal((await server.uploadCapture(ownerId, { ...input, file: substitute })).error.code, 'conflict');
  assert.equal((await server.uploadCapture(ownerId, { ...input, requestId: 'competing-upload' })).error.code, 'conflict');
  assert.equal(staged(), 1);
  assert.deepEqual((await server.pollPairing(ownerId, pairing.ref)).value.receipt, received.value);
});

test('decodes the entire capture boundary before any repository access or hashing', async () => {
  const failRead = () => { throw new Error('Malformed input must not read private records'); };
  const server = createCaptureServer({ getProject: failRead, findPairingsByTokenHash: failRead }, {});
  const validRef = { pairingId: 'pairing', studioSessionId, target };
  const token = 'a'.repeat(64);
  class OversizedFile extends File {
    get size() { return MAX_PRIVATE_VIDEO_BYTES + 1; }
    arrayBuffer() { throw new Error('Must not hash oversized video'); }
  }
  const invalid = [
    server.createPairing(ownerId, null),
    server.createPairing(ownerId, { studioSessionId, requestId: 'id', target: { ...target, clipRevision: -1 } }),
    server.createPairing(ownerId, { studioSessionId, requestId: '', target }),
    server.pollPairing(ownerId, { ...validRef, token }),
    server.cancelPairing(ownerId, { ...validRef, target: { ...target, clipRevision: '1' } }),
    server.uploadCapture(ownerId, { pairingToken: token, file }),
    server.uploadCapture(ownerId, { pairingToken: token, requestId: 'oversized', file: new OversizedFile(['x'], file.name, { type: file.type }) }),
  ];
  for (const result of await Promise.all(invalid)) assert.equal(result.error.code, 'invalid_input');
});

test('competing stages can produce only one attachment and discard the losing asset', async () => {
  let release;
  let bothStaged;
  const waitForRelease = new Promise((resolve) => { release = resolve; });
  const waitForBoth = new Promise((resolve) => { bothStaged = resolve; });
  let count = 0;
  const { server, discarded } = harness(async () => {
    if (++count === 2) bothStaged();
    await waitForRelease;
  });
  const { value: pairing } = await server.createPairing(ownerId, { target, studioSessionId, requestId: 'issue-1' });
  const uploads = ['one', 'two'].map((requestId) => server.uploadCapture(ownerId, {
    requestId, file, pairingToken: pairing.token,
  }));
  await waitForBoth;
  release();
  const results = await Promise.all(uploads);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['failed', 'ready']);
  assert.equal(discarded.length, 1);
  assert.notEqual(results.find(({ status }) => status === 'ready').value.clip.assetId, discarded[0]);
});

test('superseded and expired links cannot attach a staged clip to a newer pairing', async () => {
  let now = Date.now();
  const { server, staged } = harness(undefined, () => now);
  const { value: first } = await server.createPairing(ownerId, { target, studioSessionId, requestId: 'issue-1' });
  const { value: second } = await server.createPairing(ownerId, { target, studioSessionId: 'tab-2', requestId: 'issue-2' });
  assert.equal((await server.pollPairing(ownerId, first.ref)).value.status, 'cancelled');
  assert.equal((await server.uploadCapture(ownerId, { pairingToken: first.token, file, requestId: 'old' })).error.code, 'not_found');
  now = Date.parse(second.expiresAt);
  assert.equal((await server.pollPairing(ownerId, second.ref)).value.status, 'expired');
  assert.equal((await server.uploadCapture(ownerId, { pairingToken: second.token, file, requestId: 'expired' })).error.code, 'expired');
  assert.equal(staged(), 0);
});

test('seed operations target stable owner and seed keys and preserve existing creator edits', async () => {
  let inserts = 0;
  const rows = new Map();
  const store = {
    ensureOwnerKit: async (actor, seed) => {
      const key = `${actor}:${seed.seedKey}`;
      if (!rows.has(key)) rows.set(key, { ...seed, kitId: `kit-${++inserts}`, kitRevision: 0, ownerId: actor });
      return rows.get(key);
    },
  };
  assert.equal((await seedOwnerBrandKits(null, store)).error.code, 'unauthenticated');
  assert.equal(inserts, 0);
  const first = await seedOwnerBrandKits(ownerId, store);
  first.value[0].tone = 'My updated tone';
  const second = await seedOwnerBrandKits(ownerId, store);
  assert.equal(inserts, 2);
  assert.deepEqual(second.value.map(({ kitId }) => kitId), first.value.map(({ kitId }) => kitId));
  assert.equal(second.value[0].tone, 'My updated tone');
  assert.deepEqual(second.value.map(({ brandName }) => brandName), ['Sportsbook', 'Energy Drink']);
});
