import type { DirectorResponse } from '../../../backend/base44/shared/contracts/director.ts';
import {
  isFreezeOffsetSec,
  sameBrandKitRevision,
  type BrandKit,
  type CreativeEdits,
  type CreativeSnapshot,
  type VariantSlot,
} from '../../../backend/base44/shared/contracts/project.ts';
import { createDefaultVariants, MOTION_HOOKS, type StudioVariant } from '../../ui/state.ts';
import { guardCreativeEdits } from '../brand/creative.ts';

type CreativeBase = Omit<CreativeEdits, 'director' | 'variants'>;

interface DirectorDraft {
  readonly mode: 'local' | 'live';
  readonly label: string;
  readonly edits: CreativeEdits;
  readonly creative: CreativeSnapshot;
}

export function buildDirectedCreative(base: CreativeBase, response: DirectorResponse, kit: BrandKit): DirectorDraft {
  if (!sameBrandKitRevision(response.targetKit, kit)) {
    throw new Error('The recommendation was made for a different brand kit revision.');
  }
  const { variants, ...director } = response.output;
  const edits: CreativeEdits = {
    ...base,
    director,
    variants: {
      A: { slot: 'A', ...variants.A },
      B: { slot: 'B', ...variants.B },
      C: { slot: 'C', ...variants.C },
      D: { slot: 'D', ...variants.D },
      E: { slot: 'E', ...variants.E },
    },
  };
  return { mode: 'live', label: 'AI director', edits, creative: guardCreativeEdits(edits, kit) };
}

function localVariant<Slot extends VariantSlot>(slot: Slot, preset: StudioVariant, draftSfx: string) {
  if (!isFreezeOffsetSec(preset.freezeOffsetSec)) {
    throw new Error('The local freeze offset is outside the supported range.');
  }
  return {
    slot,
    stylePreset: preset.stylePreset,
    freezeOffsetSec: preset.freezeOffsetSec,
    draftSfx,
    directorsNote: null,
  };
}

export function buildLocalCreative(base: CreativeBase, kit: BrandKit): DirectorDraft {
  const { motionType } = base.analysis;
  const hooks = Object.hasOwn(MOTION_HOOKS, motionType)
    ? MOTION_HOOKS[motionType as keyof typeof MOTION_HOOKS] : MOTION_HOOKS.burst;
  const [presetA, presetB, presetC, presetD, presetE] = createDefaultVariants();
  const edits: CreativeEdits = {
    ...base,
    director: null,
    variants: {
      A: localVariant('A', presetA, hooks[0]),
      B: localVariant('B', presetB, hooks[1]),
      C: localVariant('C', presetC, hooks[2]),
      D: localVariant('D', presetD, hooks[3]),
      E: localVariant('E', presetE, hooks[4]),
    },
  };
  return { mode: 'local', label: 'Local motion presets', edits, creative: guardCreativeEdits(edits, kit) };
}
