export interface ImpactPoint {
  readonly peakTimeSec: number;
  readonly impactX: number;
  readonly impactY: number;
  readonly motionScore?: number;
}

export interface VariantRenderConfig extends ImpactPoint {
  slot: 'A' | 'B' | 'C' | 'D' | 'E';
  stylePreset: 'black_ink' | 'manga_impact' | 'painted_cel' | 'oil_paint' | 'retro_comic' | 'neon_pulse' | 'halftone_comic';
  freezeOffsetSec: number; // e.g., -0.10, 0.00, 0.04
  impactPeaks?: readonly ImpactPoint[]; // Main freeze first. An empty list plays without an effect.
  sfxText: string; // e.g., "CLUTCH!"
  primaryHex: string; // e.g., "#10B981"
  accentHex: string; // e.g., "#FACC15"
  fontFamily: string;
  brandName: string;
  logoUrl?: string;
  showSafeZones?: boolean;
  showWatermark?: boolean;
}

export interface PeakDetectionResult {
  peakTimeSec: number;
  impactX: number;
  impactY: number;
  previewDataUrl: string;
  motionType: MotionType;
  dominantColorName: string;
  peaks: PeakCandidate[];
  timeline: MotionEnergySample[];
}

export type MotionType = 'aerial' | 'strike' | 'drop' | 'burst';

export interface PeakCandidate extends ImpactPoint {
  score: number;
  previewDataUrl?: string;
}

export interface MotionImpactSample extends PeakCandidate {
  readonly motionEnergy: number;
}

export interface MotionEnergySample {
  timeSec: number;
  impactScore: number;
}
