import type {
  MotionEnergySample,
  MotionType,
  VariantRenderConfig,
} from '../utils/breakframeEngine';

export type VariantId = 'A' | 'B' | 'C';
export type VariantIndex = '01' | '02' | '03';
export type StylePreset = 'black_ink' | 'neon_pulse' | 'halftone_comic';
export type AnalysisStep = 'loading' | 'detecting' | 'rendering' | 'ready';

export interface StudioVariant {
  id: VariantId;
  index: VariantIndex;
  label: string;
  stylePreset: StylePreset;
  freezeOffsetSec: number;
  sfxText: string;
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

export const MOTION_HOOKS: Record<MotionType, readonly [string, string, string]> = {
  aerial: ['SKY HIGH', 'WEIGHTLESS', 'ABOVE IT ALL'],
  strike: ['DIRECT HIT', 'PURE FORCE', 'CONTACT'],
  drop: ['CLEAN DROP', 'LOCKED IN', 'TOUCHDOWN'],
  burst: ['BREAKPOINT', 'FULL SEND', 'IMPACT'],
};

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
  activeVariantId: VariantId;
  variants: [StudioVariant, StudioVariant, StudioVariant];
  isPlaying: boolean;
  isMuted: boolean;
  isComparingRaw: boolean;
  compareSplit: number;
  showSafeZones: boolean;
  showWatermark: boolean;
  showPhoneFeedOverlay: boolean;
  activePaletteId: string;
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

export function createDefaultVariants(): [StudioVariant, StudioVariant, StudioVariant] {
  return [
    {
      id: 'A',
      index: '01',
      label: 'Anime',
      stylePreset: 'black_ink',
      freezeOffsetSec: -0.10,
      sfxText: 'DIRECT HIT',
    },
    {
      id: 'B',
      index: '02',
      label: 'Prism',
      stylePreset: 'neon_pulse',
      freezeOffsetSec: 0.00,
      sfxText: 'PURE FORCE',
    },
    {
      id: 'C',
      index: '03',
      label: 'Editorial',
      stylePreset: 'halftone_comic',
      freezeOffsetSec: 0.04,
      sfxText: 'CONTACT',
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
    activeVariantId: 'A',
    variants: createDefaultVariants(),
    isPlaying: false,
    isMuted: true,
    isComparingRaw: false,
    compareSplit: 0.5,
    showSafeZones: false,
    showWatermark: false,
    showPhoneFeedOverlay: false,
    activePaletteId: PALETTES[0].id,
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

export function getActivePalette(state: StudioState): ColorPalette {
  return PALETTES.find((p) => p.id === state.activePaletteId) ?? PALETTES[0];
}

export function buildVariantRenderConfig(
  state: StudioState,
  variant: StudioVariant,
  overrideSafeZones?: boolean,
): VariantRenderConfig {
  const palette = getActivePalette(state);
  return {
    slot: variant.id,
    stylePreset: variant.stylePreset,
    freezeOffsetSec: variant.freezeOffsetSec,
    peakTimeSec: state.peakTimeSec,
    impactX: state.impactX,
    impactY: state.impactY,
    sfxText: variant.sfxText,
    primaryHex: palette.primaryHex,
    accentHex: palette.accentHex,
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif',
    brandName: 'BREAKFRAME',
    showSafeZones: overrideSafeZones ?? state.showSafeZones,
    showWatermark: state.showWatermark,
  };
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
      ) as [StudioVariant, StudioVariant, StudioVariant];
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
