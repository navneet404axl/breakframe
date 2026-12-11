export interface VariantRenderConfig {
  slot: 'A' | 'B' | 'C';
  stylePreset: 'halftone_comic' | 'black_ink' | 'neon_pulse';
  freezeOffsetSec: number; // e.g., -0.10, 0.00, 0.04
  peakTimeSec: number;
  impactX: number; // 0.0 to 1.0
  impactY: number; // 0.0 to 1.0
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

export interface PeakCandidate {
  peakTimeSec: number;
  impactX: number;
  impactY: number;
  score: number;
  previewDataUrl: string;
}

export interface MotionEnergySample {
  timeSec: number;
  impactScore: number;
}
