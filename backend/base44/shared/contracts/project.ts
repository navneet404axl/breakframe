export const VARIANT_SLOTS = ['A', 'B', 'C', 'D', 'E'] as const;
export type VariantSlot = (typeof VARIANT_SLOTS)[number];

export const LOOK_PRESETS = ['black_ink', 'manga_impact', 'painted_cel', 'oil_paint', 'retro_comic'] as const;
export type LookPreset = (typeof LOOK_PRESETS)[number];

export const STYLE_PRESETS = [...LOOK_PRESETS, 'neon_pulse', 'halftone_comic'] as const;
export type StylePreset = (typeof STYLE_PRESETS)[number];

export const FREEZE_OFFSET_SEC = { min: -0.10, max: 0.04 } as const;
export const AI_SCORE_SCALE = { min: 0, max: 100 } as const;
export const MAX_SFX_LENGTH = 48;

declare const freezeOffsetBrand: unique symbol;
declare const aiScoreBrand: unique symbol;
export type FreezeOffsetSec = number & { readonly [freezeOffsetBrand]: true };
export type AiScore = number & { readonly [aiScoreBrand]: true };

export function isVariantSlot(value: unknown): value is VariantSlot {
  return VARIANT_SLOTS.some((slot) => slot === value);
}

export function isStylePreset(value: unknown): value is StylePreset {
  return STYLE_PRESETS.some((style) => style === value);
}

export function isFreezeOffsetSec(value: unknown): value is FreezeOffsetSec {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= FREEZE_OFFSET_SEC.min && value <= FREEZE_OFFSET_SEC.max;
}

export function isAiScore(value: unknown): value is AiScore {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= AI_SCORE_SCALE.min && value <= AI_SCORE_SCALE.max;
}

export type VariantSlots<T> = Readonly<Record<VariantSlot, T>>;

export interface BrandKitRevision {
  readonly kitId: string;
  readonly kitRevision: number;
}

export interface ProjectClipRevision {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly clipRevision: number;
}

export interface CreativeRevision extends ProjectClipRevision, BrandKitRevision {
  readonly creativeRevision: number;
}

export function sameProjectClipRevision(a: ProjectClipRevision, b: ProjectClipRevision): boolean {
  return a.projectId === b.projectId && a.projectRevision === b.projectRevision
    && a.clipRevision === b.clipRevision;
}

export function sameBrandKitRevision(a: BrandKitRevision, b: BrandKitRevision): boolean {
  return a.kitId === b.kitId && a.kitRevision === b.kitRevision;
}

export function sameCreativeRevision(a: CreativeRevision, b: CreativeRevision): boolean {
  return sameProjectClipRevision(a, b) && sameBrandKitRevision(a, b)
    && a.creativeRevision === b.creativeRevision;
}

export interface BrandLook {
  readonly brandName: string;
  readonly primaryHex: string;
  readonly accentHex: string;
  readonly fontFamily: string;
  readonly logoAssetId: string | null;
}

export interface BrandKit extends BrandKitRevision, BrandLook {
  readonly ownerId: string;
  readonly category: string;
  readonly tone: string;
  readonly bannedWords: readonly string[];
  readonly fallbackSfx: readonly string[];
}

export interface StoredAsset {
  readonly assetId: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface ClipImpact {
  readonly peakTimeSec: number;
  readonly impactX: number;
  readonly impactY: number;
  readonly motionScore?: number;
}

export interface ClipAnalysis extends ClipImpact {
  readonly motionType: string;
  readonly dominantColorName: string;
  readonly impactPeaks?: readonly ClipImpact[];
}

export function isClipImpactList(value: unknown): value is readonly ClipImpact[] {
  if (!Array.isArray(value) || value.length > 3) return false;
  const isUnit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  return value.every((peak, index) => (
    peak !== null && typeof peak === 'object'
    && Number.isFinite(peak.peakTimeSec) && peak.peakTimeSec >= 0 && isUnit(peak.impactX) && isUnit(peak.impactY)
    && (peak.motionScore === undefined || (Number.isFinite(peak.motionScore) && peak.motionScore >= 0))
    && value.slice(0, index).every((other) => other !== null && typeof other === 'object'
      && Math.abs(peak.peakTimeSec - other.peakTimeSec) >= 1 - 0.000001)
  ));
}

export type GuardedCopy = {
  readonly draftSfx: string;
} & (
  | { readonly wasBlocked: false; readonly blockedReason: null; readonly finalSfx: string }
  | { readonly wasBlocked: true; readonly blockedReason: string; readonly finalSfx: string | null }
);

export interface BrandGuardrails {
  reviewCopy(draftSfx: string, kit: BrandKit): GuardedCopy;
}

export interface HookVariant<Slot extends VariantSlot = VariantSlot> {
  readonly slot: Slot;
  readonly stylePreset: StylePreset;
  readonly freezeOffsetSec: FreezeOffsetSec;
  readonly copy: GuardedCopy;
  readonly directorsNote: string | null;
  readonly exportedVideoAssetId: string | null;
}

export interface DirectorSummary {
  readonly detectedAction: string;
  readonly recommendedSlot: VariantSlot;
  readonly aiScore: AiScore;
  readonly winnerRationale: string;
}

export interface CreativeSnapshot {
  readonly analysis: ClipAnalysis;
  readonly look: BrandLook;
  readonly showSafeZones: boolean;
  readonly showWatermark: boolean;
  readonly variants: { readonly [Slot in VariantSlot]: HookVariant<Slot> };
  readonly director: DirectorSummary | null;
}

export type CreativeEdits = Omit<CreativeSnapshot, 'variants'> & {
  readonly variants: {
    readonly [Slot in VariantSlot]: Omit<HookVariant<Slot>, 'copy' | 'exportedVideoAssetId'> & {
      readonly draftSfx: string;
    };
  };
};

export type CreativeFingerprint = `sha256:${string}`;

export interface CreativeMutation {
  readonly requestId: string;
  readonly expected: CreativeRevision;
}

export interface SaveCreativeRequest extends CreativeMutation {
  readonly creative: CreativeEdits;
}

export interface ApproveCreativeRequest extends CreativeMutation {
  readonly fingerprint: CreativeFingerprint;
}

export interface CreativeApproval {
  readonly creativeRevision: number;
  readonly fingerprint: CreativeFingerprint;
  readonly approvedBy: string;
  readonly approvedAt: string;
}

interface ProjectDetails extends CreativeRevision {
  readonly ownerId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreativeProject extends ProjectDetails {
  readonly status: 'creative_ready';
  readonly clip: StoredAsset;
  readonly creative: CreativeSnapshot;
  readonly approval: CreativeApproval | null;
  readonly oasisSyncedFingerprint: CreativeFingerprint | null;
}

export type Project = CreativeProject | (ProjectDetails & (
  | { readonly status: 'awaiting_clip'; readonly clip: null }
  | { readonly status: 'clip_ready'; readonly clip: StoredAsset }
) & {
  readonly creative: null;
  readonly approval: null;
  readonly oasisSyncedFingerprint: null;
});

export async function fingerprintCreative(project: CreativeProject): Promise<CreativeFingerprint> {
  const { creative } = project;
  const { analysis, look } = creative;
  const payload: unknown[] = [
    'breakframe-creative-v2',
    project.projectId,
    project.clipRevision,
    project.clip.assetId,
    project.kitId,
    project.kitRevision,
    project.creativeRevision,
    [analysis.peakTimeSec, analysis.impactX, analysis.impactY],
    [look.brandName, look.primaryHex, look.accentHex, look.fontFamily, look.logoAssetId],
    [creative.showSafeZones, creative.showWatermark],
    VARIANT_SLOTS.map((slot) => {
      const { stylePreset, freezeOffsetSec, copy } = creative.variants[slot];
      return [slot, stylePreset, freezeOffsetSec, copy.finalSfx];
    }),
  ];
  if (analysis.impactPeaks !== undefined) {
    payload.push(analysis.impactPeaks.map(({ peakTimeSec, impactX, impactY }) => [peakTimeSec, impactX, impactY]));
  }
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}
