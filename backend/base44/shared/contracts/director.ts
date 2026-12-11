import {
  MAX_SFX_LENGTH,
  VARIANT_SLOTS,
  isAiScore,
  isFreezeOffsetSec,
  isStylePreset,
  isVariantSlot,
  sameBrandKitRevision,
  sameCreativeRevision,
  type BrandKitRevision,
  type ClipAnalysis,
  type CreativeRevision,
  type DirectorSummary,
  type FreezeOffsetSec,
  type StylePreset,
  type VariantSlot,
  type VariantSlots,
} from './project.ts';

export const DIRECTOR_FRAME_LIMIT = { maxDimensionPx: 512, maxBytes: 256 * 1024 } as const;

export interface DirectorContext {
  readonly requestId: string;
  readonly basis: CreativeRevision;
  readonly targetKit: BrandKitRevision;
}

export interface DirectorRequest extends DirectorContext {
  readonly analysis: ClipAnalysis;
  readonly frameJpegBase64: string;
}

interface DirectorVariant {
  readonly stylePreset: StylePreset;
  readonly freezeOffsetSec: FreezeOffsetSec;
  readonly draftSfx: string;
  readonly directorsNote: string;
}

export interface ValidatedDirectorOutput extends DirectorSummary {
  readonly variants: VariantSlots<DirectorVariant>;
}

export interface DirectorResponse extends DirectorContext {
  readonly output: ValidatedDirectorOutput;
}

export function matchesDirectorContext(response: DirectorContext, current: DirectorContext): boolean {
  return response.requestId === current.requestId
    && sameCreativeRevision(response.basis, current.basis)
    && sameBrandKitRevision(response.targetKit, current.targetKit);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && value.trim().length > 0;
}

function readDirectorVariant(value: unknown): DirectorVariant | null {
  if (!isRecord(value)) return null;

  const { stylePreset, freezeOffsetSec, draftSfx, directorsNote } = value;
  if (
    !isStylePreset(stylePreset) || !isFreezeOffsetSec(freezeOffsetSec)
    || !isText(draftSfx, MAX_SFX_LENGTH) || !isText(directorsNote, 280)
  ) {
    return null;
  }

  return { stylePreset, freezeOffsetSec, draftSfx, directorsNote };
}

export function validateDirectorOutput(value: unknown): ValidatedDirectorOutput | null {
  if (!isRecord(value)) return null;

  const { detectedAction, recommendedSlot, aiScore, winnerRationale, variants } = value;
  if (
    !isText(detectedAction, 120) || !isVariantSlot(recommendedSlot) || !isAiScore(aiScore)
    || !isText(winnerRationale, 500) || !isRecord(variants)
    || Object.keys(variants).length !== VARIANT_SLOTS.length
    || !VARIANT_SLOTS.every((slot) => Object.hasOwn(variants, slot))
  ) {
    return null;
  }

  const read: Partial<Record<VariantSlot, DirectorVariant>> = {};
  for (const slot of VARIANT_SLOTS) {
    const variant = readDirectorVariant(variants[slot]);
    if (!variant) return null;
    read[slot] = variant;
  }

  return {
    detectedAction, recommendedSlot, aiScore, winnerRationale,
    variants: read as VariantSlots<DirectorVariant>,
  };
}
