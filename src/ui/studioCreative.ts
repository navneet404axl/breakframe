import { isFreezeOffsetSec, type BrandKit, type BrandLook, type CreativeEdits, type CreativeSnapshot, type HookVariant, type VariantSlot } from '../../backend/base44/shared/contracts/project.ts';
import { guardCreativeEdits } from '../features/brand/creative';
import { STYLE_LABELS, createDefaultVariants, type StudioState, type StudioVariant } from './state';

export function lookFromKit(kit: BrandKit): BrandLook {
  const { brandName, primaryHex, accentHex, fontFamily, logoAssetId } = kit;
  return { brandName, primaryHex, accentHex, fontFamily, logoAssetId };
}

function variantEdits<Slot extends VariantSlot>(slot: Slot, variant: StudioVariant) {
  const { stylePreset, freezeOffsetSec, copy, directorNote } = variant;
  if (!isFreezeOffsetSec(freezeOffsetSec)) throw new Error('This cut has an unsupported freeze offset.');
  return { slot, stylePreset, freezeOffsetSec, draftSfx: copy.draftSfx, directorsNote: directorNote };
}

export function creativeEdits(state: StudioState): CreativeEdits {
  const [a, b, c, d, e] = state.variants;
  return {
    analysis: {
      peakTimeSec: state.peakTimeSec, impactX: state.impactX, impactY: state.impactY,
      motionType: state.motionType ?? 'burst', dominantColorName: state.dominantColorName,
      ...(state.impactPeaks !== null && { impactPeaks: state.impactPeaks }),
    },
    look: state.brandLook,
    showSafeZones: state.showSafeZones,
    showWatermark: state.showWatermark,
    director: state.director,
    variants: {
      A: variantEdits('A', a), B: variantEdits('B', b), C: variantEdits('C', c),
      D: variantEdits('D', d), E: variantEdits('E', e),
    },
  };
}

export function reviewStoredCreative(snapshot: CreativeSnapshot, kit: BrandKit, look: BrandLook): CreativeSnapshot {
  function draft<Slot extends VariantSlot>(variant: HookVariant<Slot>) {
    const { slot, stylePreset, freezeOffsetSec, directorsNote, copy } = variant;
    return { slot, stylePreset, freezeOffsetSec, directorsNote, draftSfx: copy.draftSfx };
  }
  return guardCreativeEdits({
    analysis: snapshot.analysis, look, director: snapshot.director, showSafeZones: snapshot.showSafeZones,
    showWatermark: snapshot.showWatermark,
    variants: {
      A: draft(snapshot.variants.A), B: draft(snapshot.variants.B), C: draft(snapshot.variants.C),
      D: draft(snapshot.variants.D), E: draft(snapshot.variants.E),
    },
  }, kit);
}

export function studioCreativeFields(
  snapshot: CreativeSnapshot, previous: StudioState | null = null,
): Pick<StudioState, 'brandLook' | 'director' | 'variants' | 'peakTimeSec' | 'impactX' | 'impactY' | 'impactPeaks' | 'showSafeZones' | 'showWatermark'> {
  const [a, b, c, d, e] = previous?.variants ?? createDefaultVariants();
  const { analysis, look, director, showSafeZones, showWatermark, variants } = snapshot;
  const updateVariant = (base: StudioVariant, next: HookVariant): StudioVariant => ({
    ...base, stylePreset: next.stylePreset, label: STYLE_LABELS[next.stylePreset], freezeOffsetSec: next.freezeOffsetSec,
    copy: next.copy, directorNote: next.directorsNote,
  });
  return {
    brandLook: look, director, showSafeZones, showWatermark,
    peakTimeSec: analysis.peakTimeSec, impactX: analysis.impactX, impactY: analysis.impactY,
    impactPeaks: analysis.impactPeaks ?? null,
    variants: [
      updateVariant(a, variants.A), updateVariant(b, variants.B), updateVariant(c, variants.C),
      updateVariant(d, variants.D), updateVariant(e, variants.E),
    ],
  };
}

export function renderInputsChanged(next: StudioState, previous: StudioState): boolean {
  return next.peakTimeSec !== previous.peakTimeSec || next.impactX !== previous.impactX || next.impactY !== previous.impactY
    || next.impactPeaks !== previous.impactPeaks
    || next.brandLook !== previous.brandLook || next.logoUrl !== previous.logoUrl || next.showWatermark !== previous.showWatermark
    || next.variants.some(({ copy, stylePreset, freezeOffsetSec }, index) => {
      const variant = previous.variants[index];
      return copy.finalSfx !== variant.copy.finalSfx || stylePreset !== variant.stylePreset || freezeOffsetSec !== variant.freezeOffsetSec;
    });
}

export function authoringChanged(next: StudioState, previous: StudioState): boolean {
  return renderInputsChanged(next, previous) || next.showSafeZones !== previous.showSafeZones
    || next.variants.some(({ copy }, index) => copy.draftSfx !== previous.variants[index].copy.draftSfx);
}
