import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprintCreative } from '../../../backend/base44/shared/contracts/project.ts';
import { buildLocalCreative } from '../director/creative.ts';
import { invalidateStaleApproval } from './creative.ts';
import { brandGuardrails } from './guardrails.ts';

const look = {
  brandName: 'Sportsbook', primaryHex: '#002244', accentHex: '#ffffff',
  fontFamily: 'sans-serif', logoAssetId: null,
};
const kit = {
  ...look,
  kitId: 'kit', kitRevision: 0, ownerId: 'owner', category: 'Sportsbook', tone: 'Bold',
  bannedWords: ['CASHED!', 'EASY MONEY!', 'GUARANTEED!', 'FREE CASH!', 'RISK FREE!'],
  fallbackSfx: ['R1SK-FRE3', 'F.R.E.E C@SH', ' CLUTCH! '],
};

test('blocks PRD claims disguised with leetspeak, Unicode, separators, and aliases', () => {
  for (const draft of ['c@sh3d', 'Ｅ＠ＳＹ\u200b—Ｍ０Ｎ３Ｙ!', 'e.z\t M O N E Y', 'GU4R4NT33D',
    'f.r.e.e c.a.s.h', 'R1ЅК / FRЕЕ', 'Try easy money now.', 'E@SY $ M0N3Y', 'R!SK F-R-E-E']) {
    const decision = brandGuardrails.reviewCopy(draft, kit);
    assert.deepEqual({ ...decision, blockedReason: Boolean(decision.blockedReason) }, {
      draftSfx: draft,
      finalSfx: 'CLUTCH!',
      wasBlocked: true,
      blockedReason: true,
    });
  }
});

test('honors either easy money alias in the kit and preserves compliant copy', () => {
  const policy = { ...kit, bannedWords: ['EZ MONEY!'] };
  assert.equal(brandGuardrails.reviewCopy('E@SY-M0N3Y', policy).wasBlocked, true);
  assert.deepEqual(brandGuardrails.reviewCopy('  Full send!  ', policy), {
    draftSfx: '  Full send!  ',
    finalSfx: 'Full send!',
    wasBlocked: false,
    blockedReason: null,
  });
});

test('recognizes leetspeak symbols and separators inside configured bans and aliases', () => {
  for (const [phrase, draft] of [
    ['R!SK FREE!', 'Risk free'],
    ['R|SK FREE!', 'R1SK FREE'],
    ['E@SY M0N3Y!', 'EZ MONEY'],
    ['FREE $ CASH!', 'FREE CA$H'],
    ['GUARANTEED!', 'Guaranteed'],
  ]) {
    const policy = { ...kit, bannedWords: [phrase], fallbackSfx: [draft, 'CLUTCH!'] };
    const decision = brandGuardrails.reviewCopy(draft, policy);
    assert.equal(decision.wasBlocked, true);
    assert.equal(decision.draftSfx, draft);
    assert.equal(decision.finalSfx, 'CLUTCH!');
    assert.ok(decision.blockedReason.includes(phrase));
  }
});

test('leaves final text unresolved when the configured fallbacks are unsafe', () => {
  const blocked = brandGuardrails.reviewCopy('Guaranteed!', {
    ...kit,
    fallbackSfx: [' ', 'é'.repeat(49), 'F.R.E.E CA$H', 'E@SY  M0N3Y'],
  });
  assert.equal(blocked.wasBlocked, true);
  assert.equal(blocked.finalSfx, null);
  assert.match(blocked.blockedReason, /GUARANTEED/);
});

test('uses guarded existing local presets without model metadata', () => {
  const result = buildLocalCreative({
    analysis: { peakTimeSec: 1, impactX: 0.5, impactY: 0.7, motionType: 'burst', dominantColorName: 'red' },
    look, showSafeZones: false, showWatermark: true,
  }, { ...kit, bannedWords: [...kit.bannedWords, 'FULL SEND'] });
  assert.equal(result.mode, 'local');
  assert.match(result.label, /local/i);
  assert.equal(result.creative.director, null);
  assert.deepEqual(Object.keys(result.creative.variants), ['A', 'B', 'C', 'D', 'E']);
  assert.equal(result.edits.variants.B.draftSfx, 'FULL SEND');
  assert.equal(result.creative.variants.B.copy.finalSfx, 'CLUTCH!');
  assert.ok(Object.values(result.creative.variants).every((item) => item.directorsNote === null));
});

test('clears stale approval and sync after a render change or an unusable copy', async () => {
  const { creative } = buildLocalCreative({
    analysis: { peakTimeSec: 1, impactX: 0.5, impactY: 0.7, motionType: 'strike', dominantColorName: 'blue' },
    look, showSafeZones: false, showWatermark: true,
  }, kit);
  const project = {
    projectId: 'project', projectRevision: 1, creativeRevision: 2, clipRevision: 1,
    kitId: kit.kitId, kitRevision: kit.kitRevision, ownerId: kit.ownerId,
    status: 'creative_ready', creative,
    clip: { assetId: 'clip', fileName: 'source.mp4', sizeBytes: 4096, contentType: 'video/mp4' },
    approval: null, oasisSyncedFingerprint: null,
  };
  const fingerprint = await fingerprintCreative(project);
  const approved = {
    ...project,
    approval: { creativeRevision: 2, fingerprint, approvedBy: kit.ownerId, approvedAt: '2026-12-11' },
    oasisSyncedFingerprint: fingerprint,
  };
  assert.deepEqual(await invalidateStaleApproval(approved), approved);

  const changed = await invalidateStaleApproval({
    ...approved, creative: { ...creative, showWatermark: false },
  });
  assert.equal(changed.approval, null);
  assert.equal(changed.oasisSyncedFingerprint, null);
  assert.equal((await invalidateStaleApproval({ ...approved, creativeRevision: 3 })).approval, null);

  const unusable = await invalidateStaleApproval({
    ...approved,
    creative: {
      ...creative,
      variants: {
        ...creative.variants,
        A: { ...creative.variants.A, copy: brandGuardrails.reviewCopy('FREE CASH!', { ...kit, fallbackSfx: [] }) },
      },
    },
  });
  assert.equal(unusable.approval, null);

  const blankCreative = {
    ...approved,
    creative: {
      ...creative,
      variants: {
        ...creative.variants,
        A: { ...creative.variants.A, copy: { ...creative.variants.A.copy, finalSfx: '  \t ' } },
      },
    },
  };
  const blankFingerprint = await fingerprintCreative(blankCreative);
  const blank = await invalidateStaleApproval({
    ...blankCreative,
    approval: { ...approved.approval, fingerprint: blankFingerprint },
    oasisSyncedFingerprint: blankFingerprint,
  });
  assert.equal(blank.approval, null);
  assert.equal(blank.oasisSyncedFingerprint, null);
});
