import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOOK_PRESETS, fingerprintCreative, sameCreativeRevision,
} from '../../../../backend/base44/shared/contracts/project.ts';
import { createProjectServer } from './projects.ts';

const stamp = '2026-12-11T09:00:00.000Z';
const creatorId = 'creator-1';
const looks = { brandName: 'Sportsbook', primaryHex: '#ffcc88', accentHex: '#222222', fontFamily: 'system-ui', logoAssetId: null };
const kit = {
  ...looks, ownerId: creatorId, kitId: 'kit-1', kitRevision: 1, category: 'Sportsbook', tone: 'Energetic',
  bannedWords: ['EASY MONEY!'], fallbackSfx: ['CLUTCH!'],
};
const alternate = { ...kit, kitId: 'kit-2', brandName: 'Energy Drink' };
const outsider = { ...kit, kitId: 'foreign-kit', ownerId: 'creator-2' };
const clip = { assetId: 'clip', fileName: 'clip.mp4', contentType: 'video/mp4', sizeBytes: 12 };
const project = {
  projectId: 'project-1', projectRevision: 4, kitId: kit.kitId, kitRevision: kit.kitRevision, creativeRevision: 3,
  ownerId: creatorId, title: 'Original project', createdAt: stamp, updatedAt: stamp,
  clip, clipRevision: 1, status: 'clip_ready', creative: null, approval: null, oasisSyncedFingerprint: null,
};
const makeVariant = (slot, draftSfx) => ({
  slot, draftSfx, freezeOffsetSec: 0, stylePreset: 'halftone_comic', directorsNote: null,
});
const edits = {
  analysis: { peakTimeSec: 0.5, impactX: 0.2, impactY: 0.8, motionType: 'burst', dominantColorName: 'peach' },
  look: looks,
  director: null,
  showSafeZones: false,
  showWatermark: false,
  variants: { A: makeVariant('A', 'EASY MONEY!'), B: makeVariant('B', 'GO!'), C: makeVariant('C', 'POWER UP!'), D: makeVariant('D', 'LOCKED IN'), E: makeVariant('E', 'LIFT OFF') },
};
const guardrails = {
  reviewCopy(draftSfx) {
    if (draftSfx === 'EASY MONEY!') {
      return { draftSfx, wasBlocked: true, blockedReason: 'Banned claim', finalSfx: 'CLUTCH!' };
    }
    return { draftSfx, wasBlocked: false, blockedReason: null, finalSfx: draftSfx };
  },
};

function harness(media) {
  const records = new Map([[project.projectId, { project: structuredClone(project), lastMutation: null }]]);
  const created = new Map();
  const commits = [];
  const repository = {
    listOwnerKits: async () => [kit, alternate, outsider],
    getBrandKit: async (id) => [kit, alternate, outsider].find((value) => value.kitId === id) ?? null,
    getProject: async (id) => structuredClone(records.get(id) ?? null),
    ensureProject: async (input) => {
      const key = `${input.ownerId}/${input.requestId}`;
      if (!created.has(key)) {
        const value = {
          ...project, projectId: `new-${created.size}`, ownerId: input.ownerId, title: input.title, ...input.kit,
          projectRevision: 0, clipRevision: 0, creativeRevision: 0, clip: null, status: 'awaiting_clip',
        };
        created.set(key, value);
        records.set(value.projectId, { project: value, lastMutation: null });
      }
      return structuredClone(created.get(key));
    },
    compareAndSet: async (before, after, lastMutation, retireVote) => {
      const stored = records.get(before.projectId);
      if (stored.project.ownerId !== before.ownerId || !sameCreativeRevision(stored.project, before)) return false;
      records.set(before.projectId, { project: structuredClone(after), lastMutation });
      commits.push({ after, retireVote });
      return true;
    },
  };
  return { server: createProjectServer(repository, guardrails, () => Date.parse(stamp), media), records, created, commits };
}

test('requires creator ownership for project reads, kit selection, and idempotent creation', async () => {
  const { server, created } = harness();
  assert.equal((await server.getProject(null, { projectId: project.projectId })).error.code, 'unauthenticated');
  assert.equal((await server.getProject('creator-2', { projectId: project.projectId })).error.code, 'not_found');
  assert.deepEqual((await server.listBrandKits(creatorId)).value.map(({ kitId }) => kitId), ['kit-1', 'kit-2']);
  assert.equal((await server.selectBrandKit(creatorId, { expected: project, requestId: 'foreign', kit: outsider })).error.code, 'stale_revision');
  const input = { title: ' Shoot 2 ', kit, requestId: 'create-1' };
  const first = await server.createProject(creatorId, input);
  assert.equal(first.status, 'ready');
  assert.equal(first.value.title, 'Shoot 2');
  assert.deepEqual(await server.createProject(creatorId, input), first);
  assert.equal((await server.createProject(creatorId, { ...input, title: 'Different' })).error.code, 'conflict');
  assert.equal(created.size, 1);
});

test('rejects forged copy, invalid slots, invalid offsets and stale mutations', async () => {
  const { server, commits } = harness();
  const input = { expected: project, requestId: 'save-1', creative: edits };
  assert.equal((await server.saveCreative('creator-2', input)).error.code, 'not_found');
  assert.equal((await server.saveCreative(creatorId, { ...input, expected: { ...project, clipRevision: 0 } })).error.code, 'stale_revision');
  for (const variants of [
    { ...edits.variants, F: makeVariant('F', 'EXTRA') },
    { ...edits.variants, A: { ...edits.variants.A, slot: 'B' } },
    { ...edits.variants, A: { ...edits.variants.A, freezeOffsetSec: 3 } },
    { ...edits.variants, A: { ...edits.variants.A, copy: { finalSfx: 'FORGED' } } },
    { ...edits.variants, A: { ...edits.variants.A, exportedVideoAssetId: 'unowned' } },
  ]) {
    assert.equal((await server.saveCreative(creatorId, { ...input, creative: { ...edits, variants } })).error.code, 'invalid_input');
  }
  assert.equal(commits.length, 0);
});

test('saves guarded originals once, approves only their fingerprint, and retires on kit change', async () => {
  const { server, commits } = harness();
  const input = { expected: project, requestId: 'save-1', creative: edits };
  const [first, repeat] = await Promise.all([server.saveCreative(creatorId, input), server.saveCreative(creatorId, input)]);
  assert.equal(first.status, 'ready');
  assert.deepEqual(repeat, first);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].retireVote, true);
  assert.deepEqual(first.value.creative.variants.A.copy, {
    draftSfx: 'EASY MONEY!', wasBlocked: true, blockedReason: 'Banned claim', finalSfx: 'CLUTCH!',
  });
  const reused = await server.saveCreative(creatorId, { ...input, creative: { ...edits, showWatermark: true } });
  assert.equal(reused.error.code, 'conflict');

  const fingerprint = await fingerprintCreative(first.value);
  const approval = { expected: first.value, requestId: 'approve-1', fingerprint };
  assert.equal((await server.approveCreative(creatorId, { ...approval, fingerprint: `sha256:${'0'.repeat(64)}` })).error.code, 'stale_revision');
  const approved = await server.approveCreative(creatorId, approval);
  assert.equal(approved.value.approval.fingerprint, fingerprint);
  assert.equal(approved.value.approval.approvedBy, creatorId);
  assert.equal(approved.value.creativeRevision, first.value.creativeRevision);
  assert.deepEqual(await server.approveCreative(creatorId, approval), approved);
  assert.equal(commits[1].retireVote, false);

  assert.deepEqual(await server.selectBrandKit(creatorId, { expected: approved.value, kit, requestId: 'unchanged' }), approved);
  const changed = await server.selectBrandKit(creatorId, { expected: approved.value, kit: alternate, requestId: 'kit-2' });
  assert.equal(changed.value.approval, null);
  assert.equal(changed.value.creative, null);
  assert.equal(changed.value.status, 'clip_ready');
  assert.equal(commits[2].retireVote, true);
});

test('rechecks stored decisions before approval even if the submitted fingerprint matches them', async () => {
  const { server, records } = harness();
  const { value } = await server.saveCreative(creatorId, { expected: project, requestId: 'save-1', creative: edits });
  const stored = records.get(project.projectId).project;
  stored.creative.variants.A.copy.finalSfx = 'EASY MONEY!';
  const fingerprint = await fingerprintCreative(stored);
  assert.equal((await server.approveCreative(creatorId, {
    expected: value, requestId: 'approve-tampered', fingerprint,
  })).error.code, 'invalid_input');
});

test('Oasis sync requires current owner approval and records success once without retiring votes', async () => {
  const { server, commits } = harness();
  const saved = (await server.saveCreative(creatorId, { expected: project, requestId: 'save', creative: edits })).value;
  const fingerprint = await fingerprintCreative(saved);
  const approval = { expected: saved, requestId: 'approve', fingerprint };
  let sends = 0;
  const send = async (creative, selectedKit, sentFingerprint) => {
    sends++;
    assert.equal(creative.creative.variants.A.copy.finalSfx, 'CLUTCH!');
    assert.equal(selectedKit.kitId, kit.kitId);
    assert.equal(sentFingerprint, fingerprint);
    return sends === 1 ? { status: 'unavailable', reason: 'Test failure' } : { status: 'ready', value: true };
  };
  assert.equal((await server.reviewInOasis(creatorId, approval, send)).error.code, 'invalid_input');
  const approved = (await server.approveCreative(creatorId, approval)).value;
  const input = { expected: approved, fingerprint, requestId: 'review' };
  assert.equal((await server.reviewInOasis('creator-2', input, send)).error.code, 'not_found');
  assert.equal((await server.reviewInOasis(creatorId, { ...input, expected: saved }, send)).error.code, 'stale_revision');
  assert.equal(sends, 0);
  assert.equal((await server.reviewInOasis(creatorId, input, send)).status, 'unavailable');
  assert.equal(commits.length, 2);
  const synced = await server.reviewInOasis(creatorId, input, send);
  assert.equal(synced.value.oasisSyncedFingerprint, fingerprint);
  assert.deepEqual(synced.value.approval, approved.approval);
  assert.equal(synced.value.creativeRevision, approved.creativeRevision);
  assert.equal(commits.at(-1).retireVote, false);
  assert.deepEqual(await server.reviewInOasis(creatorId, input, send), synced);
  assert.deepEqual(await server.reviewInOasis(creatorId, { ...input, expected: synced.value, requestId: 'review-again' }, send), synced);
  assert.equal(sends, 2);
});

test('an Oasis receipt cannot mark a newer creative as sent', async () => {
  const { server, records } = harness();
  const saved = (await server.saveCreative(creatorId, { expected: project, requestId: 'save', creative: edits })).value;
  const fingerprint = await fingerprintCreative(saved);
  const approved = (await server.approveCreative(creatorId, { expected: saved, fingerprint, requestId: 'approve' })).value;
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const pending = server.reviewInOasis(creatorId, { expected: approved, fingerprint, requestId: 'review' }, () => {
    started.resolve();
    return response.promise;
  });
  await started.promise;
  const newer = await server.saveCreative(creatorId, {
    expected: approved, requestId: 'new-edit', creative: { ...edits, showWatermark: true },
  });
  assert.equal(newer.status, 'ready');
  response.resolve({ status: 'ready', value: true });
  assert.equal((await pending).error.code, 'stale_revision');
  assert.deepEqual(records.get(project.projectId).project, newer.value);
  assert.equal(newer.value.oasisSyncedFingerprint, null);
});

test('stores new looks in the existing ballot slots and reads legacy looks alongside them', async () => {
  const { server } = harness();
  let current = project;
  for (const stylePreset of LOOK_PRESETS) {
    const creative = {
      ...edits,
      variants: {
        A: { ...edits.variants.A, stylePreset },
        B: { ...edits.variants.B, stylePreset: 'neon_pulse' },
        C: edits.variants.C,
        D: edits.variants.D,
        E: edits.variants.E,
      },
    };
    const saved = await server.saveCreative(creatorId, { expected: current, requestId: stylePreset, creative });
    assert.equal(saved.status, 'ready');
    current = saved.value;
    const reloaded = await server.getProject(creatorId, { projectId: current.projectId });
    assert.deepEqual(Object.keys(reloaded.value.creative.variants), ['A', 'B', 'C', 'D', 'E']);
    assert.deepEqual(Object.values(reloaded.value.creative.variants).map((cut) => cut.stylePreset),
      [stylePreset, 'neon_pulse', 'halftone_comic', 'halftone_comic', 'halftone_comic']);
  }
});

test('persists peak edits, requires the current peak list on save, and invalidates creative approval', async () => {
  const { server } = harness();
  const peaks = [
    { peakTimeSec: 3, impactX: 0.2, impactY: 0.8, motionScore: 7.2 },
    { peakTimeSec: 1, impactX: 0.4, impactY: 0.5, motionScore: 0.4 },
  ];
  const creative = { ...edits, analysis: { ...edits.analysis, impactPeaks: peaks } };
  const request = { expected: project, requestId: 'peak-project', creative };
  const overlap = [peaks[0], { ...peaks[1], peakTimeSec: 2.5 }];
  assert.equal((await server.saveCreative(creatorId, { ...request, creative: {
    ...creative, analysis: { ...creative.analysis, impactPeaks: overlap },
  } })).error.code, 'invalid_input');
  const { value } = await server.saveCreative(creatorId, request);
  assert.deepEqual(value.creative.analysis.impactPeaks, peaks);
  const legacySave = await server.saveCreative(creatorId, { expected: value, requestId: 'older-tab', creative: edits });
  assert.equal(legacySave.error.code, 'conflict');
  assert.deepEqual((await server.getProject(creatorId, { projectId: project.projectId })).value.creative.analysis.impactPeaks, peaks);
  const fingerprint = await fingerprintCreative(value);
  const changed = structuredClone(value);
  changed.creative.analysis.impactPeaks[1].peakTimeSec = 1.3;
  assert.notEqual(await fingerprintCreative(changed), fingerprint);
  const approval = await server.approveCreative(creatorId, { expected: value, fingerprint, requestId: 'peak-approval' });
  assert.equal(approval.status, 'ready');
  const cleared = await server.saveCreative(creatorId, { expected: approval.value, requestId: 'peak-removal',
    creative: { ...creative, analysis: { ...creative.analysis, impactPeaks: [] } } });
  assert.deepEqual(cleared.value.creative.analysis.impactPeaks, []);
  assert.equal(cleared.value.approval, null);
});

test('requires the owned asset reference before signing and returns a short-lived HTTPS link', async () => {
  const signed = [];
  const { server } = harness({
    findOwnedAsset: async (_ownerId, assetId) => ({
      assetId, ownerId: creatorId, storageKey: 'canonical-private-key',
    }),
    signPrivate: async (asset, ttl) => {
      signed.push([asset.storageKey, ttl]);
      return 'https://files.example/private?signature=local-fixture';
    },
  });
  assert.equal((await server.getAssetSource('creator-2', { assetId: 'clip' })).error.code, 'not_found');
  assert.equal(signed.length, 0);
  const source = await server.getAssetSource(creatorId, { assetId: 'clip' });
  assert.equal(source.value.assetId, 'clip');
  assert.equal(source.value.expiresAt, '2026-12-11T09:05:00.000Z');
  assert.deepEqual(signed, [['canonical-private-key', 300]]);
  assert.equal(Object.hasOwn(source.value, 'storageKey'), false);
});

test('attaches private clip and export to the exact revision while a store failure preserves local export', async () => {
  let staged = 0;
  const { server, commits, records } = harness({
    stagePrivate: async (owner, file) => {
      assert.equal(owner, creatorId);
      if (file.name === 'fails.webm') throw new Error('Storage offline');
      return { assetId: `stage-${++staged}`, fileName: file.name, contentType: file.type, sizeBytes: file.size };
    },
  });
  const source = new File(['remote clip'], 'new-video.mp4', { type: 'video/mp4' });
  const put = { expected: project, requestId: 'clip-1' };
  assert.equal((await server.uploadLocalClip('creator-2', put, source)).error.code, 'not_found');
  assert.equal(staged, 0);
  const committed = await server.uploadLocalClip(creatorId, put, source);
  assert.equal(committed.value.current.clipRevision, 2);
  assert.equal(commits[0].retireVote, true);
  assert.deepEqual(await server.uploadLocalClip(creatorId, put, source), committed);
  const otherSource = new File(['other video'], source.name, { type: source.type });
  assert.equal(otherSource.size, source.size);
  assert.equal((await server.uploadLocalClip(creatorId, put, otherSource)).error.code, 'conflict');
  assert.equal(records.get(project.projectId).lastMutation.uploadProof.length, 64);
  assert.equal(staged, 1);

  const next = records.get(project.projectId).project;
  assert.equal(next.status, 'clip_ready');
  assert.equal(next.creativeRevision, project.creativeRevision + 1);
  const saved = (await server.saveCreative(creatorId, { expected: next, requestId: 'save-2', creative: edits })).value;
  const fingerprint = await fingerprintCreative(saved);
  const approved = (await server.approveCreative(creatorId, { expected: saved, requestId: 'approve-2', fingerprint })).value;
  const exportRequest = { expected: approved, slot: 'A', requestId: 'export-2' };
  const failure = await server.uploadVariantExport(creatorId, exportRequest,
    new File(['webm'], 'fails.webm', { type: 'video/webm' }));
  assert.equal(failure.error.code, 'unexpected');
  assert.deepEqual(records.get(project.projectId).project, approved);
  const file = new File(['webm'], 'variant-A.webm', { type: 'video/webm' });
  const exported = await server.uploadVariantExport(creatorId, exportRequest, file);
  assert.equal(exported.value.creative.variants.A.exportedVideoAssetId, 'stage-2');
  assert.equal(exported.value.approval.fingerprint, fingerprint);
  assert.equal(exported.value.creativeRevision, approved.creativeRevision);
  assert.equal(commits.at(-1).retireVote, false);
  assert.deepEqual(await server.uploadVariantExport(creatorId, exportRequest, file), exported);
  const otherExport = new File(['fake'], file.name, { type: file.type });
  assert.equal(otherExport.size, file.size);
  assert.equal((await server.uploadVariantExport(creatorId, exportRequest, otherExport)).error.code, 'conflict');
  assert.equal(staged, 2);
});
