import type { CapturePairing, CapturePairingRef, CapturePoll, CaptureReceipt, ClipCommit } from '../../../backend/base44/shared/contracts/capture.ts';
import { isCapturePairingToken } from '../../../backend/base44/shared/contracts/capture.ts';
import type {
  BrandKit, BrandLook, CreativeProject, Project, ProjectClipRevision, StoredAsset,
} from '../../../backend/base44/shared/contracts/project.ts';
import {
  isAiScore, isClipImpactList, isFreezeOffsetSec, isStylePreset, isVariantSlot, VARIANT_SLOTS,
} from '../../../backend/base44/shared/contracts/project.ts';
import type { ServiceError, ServiceResult } from '../../contracts/services.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && value.trim().length > 0;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isFingerprint(value: unknown): boolean {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

function isStoredAsset(value: unknown): value is StoredAsset {
  return isRecord(value) && isId(value.assetId) && isId(value.fileName)
    && isId(value.contentType) && isRevision(value.sizeBytes) && value.sizeBytes > 0;
}

export function isProjectClipRevision(value: unknown): value is ProjectClipRevision {
  return isRecord(value) && isId(value.projectId)
    && isRevision(value.projectRevision) && isRevision(value.clipRevision);
}

function isLook(value: unknown): value is BrandLook {
  return isRecord(value) && isId(value.brandName) && isId(value.primaryHex)
    && isId(value.accentHex) && isId(value.fontFamily) && isNullableText(value.logoAssetId);
}

export function isBrandKit(value: unknown): value is BrandKit {
  return isLook(value) && isRecord(value) && isId(value.kitId) && isId(value.ownerId)
    && isRevision(value.kitRevision) && isId(value.category) && isId(value.tone)
    && isStringArray(value.bannedWords) && isStringArray(value.fallbackSfx);
}

function isUnitNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isCreative(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.analysis) || !isRecord(value.variants)
    || !isLook(value.look) || typeof value.showSafeZones !== 'boolean' || typeof value.showWatermark !== 'boolean') {
    return false;
  }

  const { analysis, director, variants } = value;
  if (typeof analysis.peakTimeSec !== 'number' || !Number.isFinite(analysis.peakTimeSec) || analysis.peakTimeSec < 0
    || (analysis.impactPeaks !== undefined && !isClipImpactList(analysis.impactPeaks))
    || !isUnitNumber(analysis.impactX) || !isUnitNumber(analysis.impactY)
    || typeof analysis.motionType !== 'string' || typeof analysis.dominantColorName !== 'string') return false;

  if (director !== null && (!isRecord(director) || !isId(director.detectedAction)
    || !isVariantSlot(director.recommendedSlot) || !isAiScore(director.aiScore)
    || !isId(director.winnerRationale))) return false;

  return Object.keys(variants).length === VARIANT_SLOTS.length && VARIANT_SLOTS.every((slot) => {
    const variant = variants[slot];
    if (!isRecord(variant) || variant.slot !== slot || !isStylePreset(variant.stylePreset)
      || !isFreezeOffsetSec(variant.freezeOffsetSec) || !isNullableText(variant.directorsNote)
      || !isNullableText(variant.exportedVideoAssetId) || !isRecord(variant.copy)
      || typeof variant.copy.draftSfx !== 'string') return false;

    const { wasBlocked, blockedReason, finalSfx } = variant.copy;
    return wasBlocked === true
      ? isId(blockedReason) && isNullableText(finalSfx)
      : wasBlocked === false && blockedReason === null && typeof finalSfx === 'string';
  });
}

export function isProject(value: unknown): value is Project {
  if (!isProjectClipRevision(value) || !isRecord(value) || !isId(value.ownerId)
    || !isId(value.title) || !isTimestamp(value.createdAt) || !isTimestamp(value.updatedAt)
    || !isId(value.kitId) || !isRevision(value.kitRevision) || !isRevision(value.creativeRevision)) return false;

  if (value.status !== 'creative_ready') {
    return value.creative === null && value.approval === null && value.oasisSyncedFingerprint === null
      && ((value.status === 'awaiting_clip' && value.clip === null)
        || (value.status === 'clip_ready' && isStoredAsset(value.clip)));
  }

  const { approval } = value;
  return isStoredAsset(value.clip) && isCreative(value.creative)
    && (value.oasisSyncedFingerprint === null || isFingerprint(value.oasisSyncedFingerprint))
    && (approval === null || (isRecord(approval) && approval.creativeRevision === value.creativeRevision
      && isFingerprint(approval.fingerprint) && isId(approval.approvedBy) && isTimestamp(approval.approvedAt)));
}

export function isCreativeProject(value: unknown): value is CreativeProject {
  return isProject(value) && value.status === 'creative_ready';
}

export function isPairingRef(value: unknown): value is CapturePairingRef {
  return isRecord(value) && isId(value.pairingId) && isId(value.studioSessionId) && isProjectClipRevision(value.target);
}

export function isPairing(value: unknown): value is CapturePairing {
  return isRecord(value) && isPairingRef(value.ref) && isCapturePairingToken(value.token) && isTimestamp(value.expiresAt);
}

export function isClipCommit(value: unknown): value is ClipCommit {
  return isRecord(value) && isProjectClipRevision(value.previous) && isProjectClipRevision(value.current)
    && value.previous.projectId === value.current.projectId
    && value.current.projectRevision === value.previous.projectRevision + 1
    && value.current.clipRevision === value.previous.clipRevision + 1 && isStoredAsset(value.clip);
}

export function isCaptureReceipt(value: unknown): value is CaptureReceipt {
  return isClipCommit(value) && isRecord(value) && isId(value.pairingId)
    && isId(value.studioSessionId) && isId(value.uploadRequestId);
}

export function isCapturePoll(value: unknown): value is CapturePoll {
  return isRecord(value) && (value.status === 'expired' || value.status === 'cancelled'
    || (value.status === 'waiting' && isRevision(value.retryAfterMs))
    || (value.status === 'received' && isCaptureReceipt(value.receipt)));
}

function isServiceError(value: unknown): value is ServiceError {
  return isRecord(value) && typeof value.code === 'string' && typeof value.message === 'string'
    && (value.retryAfterMs === undefined || isRevision(value.retryAfterMs))
    && ['invalid_input', 'unauthenticated', 'forbidden', 'not_found', 'stale_revision', 'expired', 'conflict',
      'rate_limited', 'cancelled', 'unexpected'].includes(value.code);
}

export function decodeServiceResult(value: unknown): ServiceResult<unknown> | null {
  if (!isRecord(value)) return null;
  if (value.status === 'ready') return { status: 'ready', value: value.value };
  if (value.status === 'failed' && isServiceError(value.error)) return { status: 'failed', error: value.error };
  if (value.status === 'unavailable' && typeof value.reason === 'string') return { status: 'unavailable', reason: value.reason };
  return null;
}
