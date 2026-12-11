import type { BrandLook, DirectorSummary, GuardedCopy, LookPreset, StylePreset, VariantSlot } from '../../backend/base44/shared/contracts/project.ts';
import type {
  ImpactPoint,
  MotionEnergySample,
  MotionType,
  VariantRenderConfig,
} from '../utils/breakframeEngine';

export type VariantId = VariantSlot;
export type VariantIndex = '01' | '02' | '03' | '04' | '05';
/** One ballot cut per look: A–E. */
export type StudioVariants = [StudioVariant, StudioVariant, StudioVariant, StudioVariant, StudioVariant];
export type { StylePreset };
export type AnalysisStep = 'loading' | 'detecting' | 'rendering' | 'ready';

export interface StudioVariant {
  id: VariantId;
  index: VariantIndex;
  label: string;
  stylePreset: StylePreset;
  freezeOffsetSec: number;
  copy: GuardedCopy;
  directorNote: string | null;
  thumbnailDataUrl?: string;
  exportBlob?: Blob;
  exportProgress?: number;
  isExporting?: boolean;
  exportError?: string;
}

export interface ColorPalette {
  id: string;
  primaryHex: string;
  accentHex: string;
  swatchHex: string;
}

export const PALETTES: readonly ColorPalette[] = [
  { id: 'peach', primaryHex: '#F6D5B0', accentHex: '#FCE8CF', swatchHex: '#F6D5B0' },
  { id: 'mint', primaryHex: '#B8EBD0', accentHex: '#DCF7E8', swatchHex: '#B8EBD0' },
  { id: 'sky', primaryHex: '#BAE0F5', accentHex: '#DCF0FA', swatchHex: '#BAE0F5' },
  { id: 'lavender', primaryHex: '#E2D4F8', accentHex: '#F0E8FC', swatchHex: '#E2D4F8' },
] as const;

export const MOTION_HOOKS: Record<MotionType, readonly [string, string, string, string, string]> = {
  aerial: ['SKY HIGH', 'WEIGHTLESS', 'ABOVE IT ALL', 'HANG TIME', 'LIFT OFF'],
  strike: ['DIRECT HIT', 'PURE FORCE', 'CONTACT', 'KNOCKOUT', 'NO MERCY'],
  drop: ['CLEAN DROP', 'LOCKED IN', 'TOUCHDOWN', 'STUCK IT', 'GRAVITY WINS'],
  burst: ['BREAKPOINT', 'FULL SEND', 'IMPACT', 'ALL GAS', 'LIGHTS OUT'],
};

export const STUDIO_LOOK: BrandLook = {
  primaryHex: PALETTES[0].primaryHex,
  accentHex: PALETTES[0].accentHex,
  fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif',
  brandName: 'BREAKFRAME',
  logoAssetId: null,
};

export const STYLE_LABELS: Record<StylePreset, string> = {
  black_ink: 'Anime',
  manga_impact: 'Manga Impact',
  painted_cel: 'Painted Cel',
  oil_paint: 'Oil Paint',
  retro_comic: 'Retro Comic',
  neon_pulse: 'Prism',
  halftone_comic: 'Editorial',
};

export interface LookPreview {
  readonly stylePreset: LookPreset;
  readonly progress?: number;
  readonly error?: string;
}

export interface StudioState {
  video: HTMLVideoElement | null;
  fileName: string;
  resolution: { width: number; height: number } | null;
  duration: number;
  motionType: MotionType | null;
  dominantColorName: string;
  detectedPeakTimeSec: number;
  peakTimeSec: number;
  impactX: number;
  impactY: number;
  impactPeaks: readonly ImpactPoint[] | null;
  detectedPeaks: readonly ImpactPoint[] | null;
  selectedPeakIndex: number;
  activeVariantId: VariantId;
  variants: StudioVariants;
  lookPreview: LookPreview | null;
  isPlaying: boolean;
  isMuted: boolean;
  isComparingRaw: boolean;
  compareSplit: number;
  showSafeZones: boolean;
  showWatermark: boolean;
  showPhoneFeedOverlay: boolean;
  activePaletteId: string;
  brandLook: BrandLook;
  logoUrl: string | undefined;
  director: DirectorSummary | null;
  motionCurve: MotionEnergySample[];
  playheadSec: number;
  isAnalyzing: boolean;
  analysisStep: AnalysisStep;
  analysisProgress: number;
  analysisLabel: string;
  status: 'idle' | 'analyzing' | 'rendering' | 'ready' | 'error';
  statusMessage: string;
  errorMessage: string | null;
}

export function createDefaultVariants(): StudioVariants {
  const presetCopy = (sfx: string): GuardedCopy => ({
    draftSfx: sfx, finalSfx: sfx, wasBlocked: false, blockedReason: null,
  });

  return [
    {
      id: 'A',
      index: '01',
      label: 'Anime',
      stylePreset: 'black_ink',
      freezeOffsetSec: -0.10,
      copy: presetCopy('DIRECT HIT'),
      directorNote: null,
    },
    {
      id: 'B',
      index: '02',
      label: STYLE_LABELS.manga_impact,
      stylePreset: 'manga_impact',
      freezeOffsetSec: 0.00,
      copy: presetCopy('PURE FORCE'),
      directorNote: null,
    },
    {
      id: 'C',
      index: '03',
      label: STYLE_LABELS.painted_cel,
      stylePreset: 'painted_cel',
      freezeOffsetSec: 0.04,
      copy: presetCopy('CONTACT'),
      directorNote: null,
    },
    {
      id: 'D',
      index: '04',
      label: STYLE_LABELS.oil_paint,
      stylePreset: 'oil_paint',
      freezeOffsetSec: -0.05,
      copy: presetCopy('KNOCKOUT'),
      directorNote: null,
    },
    {
      id: 'E',
      index: '05',
      label: STYLE_LABELS.retro_comic,
      stylePreset: 'retro_comic',
      freezeOffsetSec: 0.02,
      copy: presetCopy('NO MERCY'),
      directorNote: null,
    },
  ];
}

export function createInitialState(): StudioState {
  return {
    video: null,
    fileName: '',
    resolution: null,
    duration: 0,
    motionType: null,
    dominantColorName: '',
    detectedPeakTimeSec: 0,
    peakTimeSec: 0,
    impactX: 0.5,
    impactY: 0.5,
    impactPeaks: null,
    detectedPeaks: null,
    selectedPeakIndex: 0,
    activeVariantId: 'A',
    variants: createDefaultVariants(),
    lookPreview: null,
    isPlaying: false,
    isMuted: false,
    isComparingRaw: false,
    compareSplit: 0.5,
    showSafeZones: false,
    showWatermark: false,
    showPhoneFeedOverlay: false,
    activePaletteId: PALETTES[0].id,
    brandLook: STUDIO_LOOK,
    logoUrl: undefined,
    director: null,
    motionCurve: [],
    playheadSec: 0,
    isAnalyzing: false,
    analysisStep: 'loading',
    analysisProgress: 0,
    analysisLabel: '',
    status: 'idle',
    statusMessage: 'No clip',
    errorMessage: null,
  };
}

export function getActiveVariant(state: StudioState): StudioVariant {
  return state.variants.find((v) => v.id === state.activeVariantId) ?? state.variants[0];
}

export function studioImpactPeaks(state: StudioState): readonly ImpactPoint[] {
  const { peakTimeSec, impactX, impactY, impactPeaks } = state;
  return impactPeaks ?? [{ peakTimeSec, impactX, impactY }];
}

export function studioPeakEdits(
  impactPeaks: readonly ImpactPoint[], selectedPeakIndex: number,
): Partial<StudioState> {
  const primary = impactPeaks[0];
  return {
    impactPeaks, selectedPeakIndex,
    ...(primary && { peakTimeSec: primary.peakTimeSec, impactX: primary.impactX, impactY: primary.impactY }),
  };
}

export function buildVariantRenderConfig(
  state: StudioState,
  variant: StudioVariant,
  overrideSafeZones?: boolean,
): VariantRenderConfig {
  return {
    slot: variant.id,
    stylePreset: variant.stylePreset,
    freezeOffsetSec: variant.freezeOffsetSec,
    peakTimeSec: state.peakTimeSec,
    impactX: state.impactX,
    impactY: state.impactY,
    impactPeaks: state.impactPeaks ?? undefined,
    sfxText: variant.copy.finalSfx ?? '',
    primaryHex: state.brandLook.primaryHex,
    accentHex: state.brandLook.accentHex,
    fontFamily: state.brandLook.fontFamily,
    brandName: state.brandLook.brandName,
    logoUrl: state.logoUrl,
    showSafeZones: overrideSafeZones ?? state.showSafeZones,
    showWatermark: state.showWatermark,
  };
}

export function buildActiveRenderConfig(state: StudioState, overrideSafeZones?: boolean): VariantRenderConfig {
  const config = buildVariantRenderConfig(state, getActiveVariant(state), overrideSafeZones);
  return state.lookPreview ? { ...config, stylePreset: state.lookPreview.stylePreset } : config;
}

export function formatTimecode(seconds: number): string {
  const clamped = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}s`;
}

export function formatShortSec(seconds: number): string {
  const clamped = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return `${clamped.toFixed(2).padStart(5, '0')}s`;
}

export function formatOffsetLabel(offsetSec: number): string {
  if (offsetSec === 0) return '0.00s';
  const sign = offsetSec > 0 ? '+' : '-';
  return `${sign}${Math.abs(offsetSec).toFixed(2)}s`;
}

export type StateListener = (state: StudioState, prevState: StudioState) => void;

export interface StudioStore {
  getState: () => StudioState;
  setState: (updater: Partial<StudioState> | ((prev: StudioState) => StudioState)) => void;
  updateVariant: (id: VariantId, patch: Partial<StudioVariant>) => void;
  subscribe: (listener: StateListener) => () => void;
}

export function createStudioStore(): StudioStore {
  let state = createInitialState();
  const listeners = new Set<StateListener>();

  function notify(prevState: StudioState) {
    for (const listener of listeners) {
      listener(state, prevState);
    }
  }

  return {
    getState: () => state,
    setState(updater) {
      const prevState = state;
      state = typeof updater === 'function' ? updater(prevState) : { ...prevState, ...updater };
      notify(prevState);
    },
    updateVariant(id, patch) {
      const prevState = state;
      const nextVariants = prevState.variants.map((variant) =>
        variant.id === id ? { ...variant, ...patch } : variant,
      ) as StudioVariants;
      state = { ...prevState, variants: nextVariants };
      notify(prevState);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
