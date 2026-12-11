import { IMPACT_PEAK_LIMIT } from './impactPeaks';
import type { ImpactPoint, VariantRenderConfig } from './types';

export const CINEMA_BUILD_SEC = 0.35;
export const CINEMA_HOLD_SEC = 0.85;
export const CINEMA_RELEASE_SEC = 0.4;
export const CINEMA_ACCENT_HOLD_SEC = 0.16;
const CINEMA_ACCENT_BUILD_SEC = 0.12;
const CINEMA_ACCENT_RELEASE_SEC = 0.18;
const CINEMA_SLOW_RATE = 0.35;
const AVERAGE_RAMP_RATE = (1 + CINEMA_SLOW_RATE) / 2;

export interface CinemaImpact extends ImpactPoint {
  readonly peakIndex: number;
  readonly primary: boolean;
  readonly sourceBuildStartSec: number;
  readonly sourceImpactSec: number;
  readonly sourceReleaseEndSec: number;
  readonly buildStartSec: number;
  readonly impactSec: number;
  readonly releaseSec: number;
  readonly releaseEndSec: number;
  readonly holdSec: number;
  readonly releaseDurationSec: number;
}

export interface CinemaTiming {
  sourceDuration: number;
  sourceImpactSec: number;
  buildStartSec: number;
  impactSec: number;
  releaseSec: number;
  releaseEndSec: number;
  duration: number;
  impacts: readonly CinemaImpact[];
  primary: CinemaImpact | null;
}

export function createCinemaTiming(duration: number, config: VariantRenderConfig): CinemaTiming {
  const sourceDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const peaks = config.impactPeaks ?? [config];
  const moments = peaks.slice(0, IMPACT_PEAK_LIMIT).map((point, peakIndex) => ({
    point, peakIndex,
    sourceImpactSec: Math.min(Math.max(0, sourceDuration - 0.001), Math.max(0, point.peakTimeSec + config.freezeOffsetSec)),
  })).sort((a, b) => a.sourceImpactSec - b.sourceImpactSec);
  const impacts: CinemaImpact[] = [];
  let sourceCursor = 0;
  let cursor = 0;
  let primary: CinemaImpact | null = null;

  for (const { point, peakIndex, sourceImpactSec } of moments) {
    if (sourceDuration === 0 || sourceImpactSec < sourceCursor) continue;
    const main = peakIndex === 0;
    const buildSourceSec = main ? CINEMA_BUILD_SEC : CINEMA_ACCENT_BUILD_SEC;
    const holdSec = main ? CINEMA_HOLD_SEC : CINEMA_ACCENT_HOLD_SEC;
    const releaseDurationSec = main ? CINEMA_RELEASE_SEC : CINEMA_ACCENT_RELEASE_SEC;
    const sourceBuildStartSec = Math.max(sourceCursor, sourceImpactSec - buildSourceSec);
    const buildStartSec = cursor + sourceBuildStartSec - sourceCursor;
    const impactSec = buildStartSec + (sourceImpactSec - sourceBuildStartSec) / AVERAGE_RAMP_RATE;
    const releaseSec = impactSec + holdSec;
    const releaseEndSec = releaseSec + releaseDurationSec;
    const sourceReleaseEndSec = Math.min(sourceDuration, sourceImpactSec + releaseDurationSec * AVERAGE_RAMP_RATE);
    const { peakTimeSec, impactX, impactY } = point;
    const impact: CinemaImpact = {
      peakTimeSec, impactX, impactY, peakIndex, primary: main, sourceBuildStartSec, sourceImpactSec, sourceReleaseEndSec,
      buildStartSec, impactSec, releaseSec, releaseEndSec, holdSec, releaseDurationSec,
    };
    impacts.push(impact);
    if (main) primary = impact;
    sourceCursor = sourceReleaseEndSec;
    cursor = releaseEndSec;
  }

  return {
    sourceDuration,
    sourceImpactSec: primary?.sourceImpactSec ?? 0,
    buildStartSec: primary?.buildStartSec ?? 0,
    impactSec: primary?.impactSec ?? 0,
    releaseSec: primary?.releaseSec ?? 0,
    releaseEndSec: primary?.releaseEndSec ?? 0,
    duration: cursor + sourceDuration - sourceCursor,
    impacts,
    primary,
  };
}

export function sampleCinemaTiming(timing: CinemaTiming, timeSec: number) {
  const position = Math.max(0, Math.min(timing.duration, timeSec));
  if (position === timing.duration) return { sourceTime: timing.sourceDuration, rate: 1, impact: null };
  const rateChange = 1 - CINEMA_SLOW_RATE;
  let sourceCursor = 0;
  let cursor = 0;
  for (const impact of timing.impacts) {
    if (position < impact.buildStartSec) return { sourceTime: sourceCursor + position - cursor, rate: 1, impact: null };
    if (position < impact.impactSec) {
      const length = impact.impactSec - impact.buildStartSec;
      const t = (position - impact.buildStartSec) / length;
      const eased = t * t * (3 - 2 * t);
      const distance = length * (t - rateChange * (t ** 3 - t ** 4 / 2));
      return { sourceTime: impact.sourceBuildStartSec + distance, rate: 1 - rateChange * eased, impact };
    }
    if (position < impact.releaseSec) return { sourceTime: impact.sourceImpactSec, rate: 0, impact };
    if (position < impact.releaseEndSec) {
      const t = (position - impact.releaseSec) / impact.releaseDurationSec;
      const eased = t * t * (3 - 2 * t);
      const distance = impact.releaseDurationSec * (CINEMA_SLOW_RATE * t + rateChange * (t ** 3 - t ** 4 / 2));
      return { sourceTime: Math.min(timing.sourceDuration, impact.sourceImpactSec + distance),
        rate: CINEMA_SLOW_RATE + rateChange * eased, impact };
    }
    sourceCursor = impact.sourceReleaseEndSec;
    cursor = impact.releaseEndSec;
  }

  return { sourceTime: Math.min(timing.sourceDuration, sourceCursor + position - cursor), rate: 1, impact: null };
}

export function previewCinemaImpact(impact: CinemaImpact): number {
  return impact.impactSec + Math.min(0.32, impact.holdSec * 0.6);
}

export function sourceTimeToCinemaPosition(timing: CinemaTiming, sourceSec: number): number {
  const target = Math.max(0, Math.min(timing.sourceDuration, sourceSec));
  if (target === timing.sourceDuration) return timing.duration;
  const hold = timing.impacts.find((impact) => Math.abs(impact.sourceImpactSec - target) < 0.0001);
  if (hold) return previewCinemaImpact(hold);
  let low = 0;
  let high = timing.duration;
  for (let iteration = 0; iteration < 25; iteration++) {
    const center = (low + high) / 2;
    if (sampleCinemaTiming(timing, center).sourceTime < target) low = center;
    else high = center;
  }
  return (low + high) / 2;
}
