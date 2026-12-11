import type { VariantRenderConfig } from './types';

export const CINEMA_BUILD_SEC = 0.35;
export const CINEMA_HOLD_SEC = 0.85;
export const CINEMA_RELEASE_SEC = 0.4;
const CINEMA_SLOW_RATE = 0.35;
const AVERAGE_RAMP_RATE = (1 + CINEMA_SLOW_RATE) / 2;

export interface CinemaTiming {
  sourceDuration: number;
  sourceImpactSec: number;
  buildStartSec: number;
  impactSec: number;
  releaseSec: number;
  releaseEndSec: number;
  duration: number;
}

export function createCinemaTiming(duration: number, config: VariantRenderConfig): CinemaTiming {
  const sourceImpactSec = Math.min(Math.max(0, duration - 0.001), Math.max(0, config.peakTimeSec + config.freezeOffsetSec));
  const buildStartSec = Math.max(0, sourceImpactSec - CINEMA_BUILD_SEC);
  const impactSec = buildStartSec + (sourceImpactSec - buildStartSec) / AVERAGE_RAMP_RATE;
  const releaseSec = impactSec + CINEMA_HOLD_SEC;
  const releaseEndSec = releaseSec + CINEMA_RELEASE_SEC;
  const consumedOnRelease = CINEMA_RELEASE_SEC * AVERAGE_RAMP_RATE;
  return {
    sourceDuration: duration,
    sourceImpactSec,
    buildStartSec,
    impactSec,
    releaseSec,
    releaseEndSec,
    duration: releaseEndSec + Math.max(0, duration - sourceImpactSec - consumedOnRelease),
  };
}

export function sampleCinemaTiming(timing: CinemaTiming, timeSec: number) {
  const rateChange = 1 - CINEMA_SLOW_RATE;
  if (timeSec < timing.buildStartSec) return { sourceTime: timeSec, rate: 1 };
  if (timeSec < timing.impactSec) {
    const length = timing.impactSec - timing.buildStartSec;
    const t = (timeSec - timing.buildStartSec) / length;
    const eased = t * t * (3 - 2 * t);
    const distance = length * (t - rateChange * (t ** 3 - t ** 4 / 2));
    return { sourceTime: timing.buildStartSec + distance, rate: 1 - rateChange * eased };
  }
  if (timeSec < timing.releaseSec) return { sourceTime: timing.sourceImpactSec, rate: 0 };
  if (timeSec < timing.releaseEndSec) {
    const t = (timeSec - timing.releaseSec) / CINEMA_RELEASE_SEC;
    const eased = t * t * (3 - 2 * t);
    const distance = CINEMA_RELEASE_SEC * (CINEMA_SLOW_RATE * t + rateChange * (t ** 3 - t ** 4 / 2));
    return { sourceTime: Math.min(timing.sourceDuration, timing.sourceImpactSec + distance),
      rate: CINEMA_SLOW_RATE + rateChange * eased };
  }
  const sourceTime = timing.sourceImpactSec + CINEMA_RELEASE_SEC * AVERAGE_RAMP_RATE + timeSec - timing.releaseEndSec;
  return { sourceTime: Math.min(timing.sourceDuration, sourceTime), rate: 1 };
}
