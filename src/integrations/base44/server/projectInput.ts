import {
  isAiScore, isClipImpactList, isFreezeOffsetSec, isStylePreset, isVariantSlot, VARIANT_SLOTS,
  type ApproveCreativeRequest, type BrandKitRevision, type CreativeEdits, type CreativeMutation,
} from '../../../../backend/base44/shared/contracts/project.ts';
import { isId, isProjectClipRevision, isRecord } from '../decode.ts';

function isText(value: unknown, max: number, allowBlank = false): value is string {
  return typeof value === 'string' && value.length <= max && (allowBlank || value.trim().length > 0);
}

function isNatural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isUnit(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function isKitVersion(value: unknown): value is BrandKitRevision {
  return isRecord(value) && isId(value.kitId) && isNatural(value.kitRevision);
}

export function isProjectMutation(value: unknown): value is CreativeMutation {
  if (!isRecord(value) || !isText(value.requestId, 128) || !isRecord(value.expected)) return false;
  return isNatural(value.expected.creativeRevision) && isProjectClipRevision(value.expected) && isKitVersion(value.expected);
}

export function isCreateProjectInput(value: unknown): value is { requestId: string; title: string; kit: BrandKitRevision } {
  return isRecord(value) && isText(value.requestId, 128) && isText(value.title, 160) && isKitVersion(value.kit);
}

export function isApprovalInput(value: unknown): value is ApproveCreativeRequest {
  return isRecord(value) && typeof value.fingerprint === 'string' && /^sha256:[0-9a-f]{64}$/.test(value.fingerprint)
    && isProjectMutation(value);
}

export function isCreativeEdits(value: unknown): value is CreativeEdits {
  if (!isRecord(value) || !isRecord(value.analysis) || !isRecord(value.look) || !isRecord(value.variants)
    || typeof value.showSafeZones !== 'boolean' || typeof value.showWatermark !== 'boolean') return false;

  const { analysis, look, director, variants } = value;
  if (typeof analysis.peakTimeSec !== 'number' || !Number.isFinite(analysis.peakTimeSec) || analysis.peakTimeSec < 0
    || !isUnit(analysis.impactX) || !isUnit(analysis.impactY)
    || (analysis.impactPeaks !== undefined && !isClipImpactList(analysis.impactPeaks))
    || !isText(analysis.motionType, 120) || !isText(analysis.dominantColorName, 120, true)) return false;

  if (!isText(look.brandName, 160) || !isText(look.fontFamily, 200) || typeof look.primaryHex !== 'string'
    || !/^#[\da-f]{6}$/i.test(look.primaryHex) || typeof look.accentHex !== 'string'
    || !/^#[\da-f]{6}$/i.test(look.accentHex) || (look.logoAssetId !== null && !isId(look.logoAssetId))) return false;

  if (director !== null && (!isRecord(director) || !isText(director.detectedAction, 120)
    || !isVariantSlot(director.recommendedSlot) || !isAiScore(director.aiScore)
    || !isText(director.winnerRationale, 500))) return false;

  return Object.keys(variants).length === VARIANT_SLOTS.length && VARIANT_SLOTS.every((slot) => {
    const variant = variants[slot];
    return Object.hasOwn(variants, slot) && isRecord(variant) && variant.slot === slot
      && isStylePreset(variant.stylePreset) && isFreezeOffsetSec(variant.freezeOffsetSec)
      && isText(variant.draftSfx, 1024, true)
      && (variant.directorsNote === null || isText(variant.directorsNote, 280, true))
      && !Object.hasOwn(variant, 'copy') && !Object.hasOwn(variant, 'exportedVideoAssetId');
  });
}
