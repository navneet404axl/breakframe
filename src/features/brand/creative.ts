import {
  fingerprintCreative,
  VARIANT_SLOTS,
  type BrandKit,
  type CreativeEdits,
  type CreativeProject,
  type CreativeSnapshot,
  type HookVariant,
  type VariantSlot,
} from '../../../backend/base44/shared/contracts/project.ts';
import { brandGuardrails } from './guardrails.ts';

function guardVariant<Slot extends VariantSlot>(
  variant: CreativeEdits['variants'][Slot],
  kit: BrandKit,
): HookVariant<Slot> {
  return {
    slot: variant.slot,
    stylePreset: variant.stylePreset,
    freezeOffsetSec: variant.freezeOffsetSec,
    directorsNote: variant.directorsNote,
    copy: brandGuardrails.reviewCopy(variant.draftSfx, kit),
    exportedVideoAssetId: null,
  };
}

export function guardCreativeEdits(edits: CreativeEdits, kit: BrandKit): CreativeSnapshot {
  return {
    analysis: edits.analysis,
    look: edits.look,
    showSafeZones: edits.showSafeZones,
    showWatermark: edits.showWatermark,
    director: edits.director,
    variants: {
      A: guardVariant(edits.variants.A, kit),
      B: guardVariant(edits.variants.B, kit),
      C: guardVariant(edits.variants.C, kit),
      D: guardVariant(edits.variants.D, kit),
      E: guardVariant(edits.variants.E, kit),
    },
  };
}

export async function invalidateStaleApproval(project: CreativeProject): Promise<CreativeProject> {
  if (project.approval === null && project.oasisSyncedFingerprint === null) return project;
  const copyIsReady = VARIANT_SLOTS.every((slot) => {
    const { finalSfx } = project.creative.variants[slot].copy;
    return typeof finalSfx === 'string' && finalSfx.trim().length > 0;
  });
  const fingerprint = copyIsReady ? await fingerprintCreative(project) : null;
  const approval = project.approval?.creativeRevision === project.creativeRevision
    && project.approval.fingerprint === fingerprint ? project.approval : null;
  const oasisSyncedFingerprint = project.oasisSyncedFingerprint === fingerprint ? fingerprint : null;

  return { ...project, approval, oasisSyncedFingerprint };
}
