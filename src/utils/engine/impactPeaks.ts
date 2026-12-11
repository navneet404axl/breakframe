import type { ImpactPoint, MotionEnergySample, MotionImpactSample, PeakCandidate } from './types';

export const IMPACT_PEAK_LIMIT = 3;
export const IMPACT_MIN_GAP_SEC = 1;
const SPACING_TOLERANCE_SEC = 0.000001;
const QUIET_BREAK_SEC = 0.45;

function peaksAreSpaced(first: number, second: number): boolean {
  return Math.abs(first - second) >= IMPACT_MIN_GAP_SEC - SPACING_TOLERANCE_SEC;
}

export function selectImpactPeaks(primary: PeakCandidate, samples: readonly MotionImpactSample[]): PeakCandidate[] {
  const energies = samples.map(({ motionEnergy }) => motionEnergy).sort((a, b) => a - b);
  const low = energies[Math.floor(energies.length * 0.15)] ?? 0;
  const background = energies[Math.floor(energies.length * 0.35)] ?? low;
  const quiet = Math.min(low + (background - low) * 0.75, background * 0.9);

  const distinct: MotionImpactSample[] = [];
  let strongest: MotionImpactSample | undefined;
  let lastMovingAt = -Infinity;
  let includesPrimary = false;

  // The raw motion level can stay active after the change score returns to zero.
  // End an action only when that activity has given way to a sustained quiet gap.
  for (const sample of samples) {
    const isPrimary = sample.peakTimeSec === primary.peakTimeSec;
    if (sample.motionEnergy <= quiet && !isPrimary) continue;
    if (sample.peakTimeSec - lastMovingAt >= QUIET_BREAK_SEC) {
      if (strongest && !includesPrimary) distinct.push(strongest);
      strongest = undefined;
      includesPrimary = false;
    }
    lastMovingAt = sample.peakTimeSec;
    includesPrimary ||= isPrimary;
    if (!strongest || sample.score > strongest.score
      || (sample.score === strongest.score && sample.motionEnergy > strongest.motionEnergy)) {
      strongest = sample;
    }
  }
  if (strongest && !includesPrimary) distinct.push(strongest);

  const peaks = [primary];
  distinct.sort((a, b) => b.score - a.score || a.peakTimeSec - b.peakTimeSec);
  for (const candidate of distinct) {
    if (peaks.length === IMPACT_PEAK_LIMIT) break;
    if (peaks.every((peak) => peaksAreSpaced(peak.peakTimeSec, candidate.peakTimeSec))) peaks.push(candidate);
  }
  return peaks;
}

export function motionScoreAt(samples: readonly MotionEnergySample[], timeSec: number): number {
  let nearest: MotionEnergySample | undefined;
  for (const sample of samples) {
    if (!nearest || Math.abs(sample.timeSec - timeSec) < Math.abs(nearest.timeSec - timeSec)) nearest = sample;
  }
  return nearest?.impactScore ?? 0;
}

type PeakPlacement =
  | { status: 'ready'; peaks: readonly ImpactPoint[]; index: number }
  | { status: 'rejected'; reason: 'limit' | 'spacing' | 'position' };

export function placeImpactPeak(
  peaks: readonly ImpactPoint[], point: ImpactPoint, duration: number, index = peaks.length,
): PeakPlacement {
  const replacing = index < peaks.length;
  if (!replacing && peaks.length >= IMPACT_PEAK_LIMIT) return { status: 'rejected', reason: 'limit' };
  if (!Number.isInteger(index) || index < 0 || index > peaks.length || !Number.isFinite(duration)
    || duration <= 0 || !Number.isFinite(point.peakTimeSec) || point.peakTimeSec < 0 || point.peakTimeSec >= duration) {
    return { status: 'rejected', reason: 'position' };
  }
  if (peaks.some((peak, at) => at !== index && !peaksAreSpaced(peak.peakTimeSec, point.peakTimeSec))) {
    return { status: 'rejected', reason: 'spacing' };
  }
  return {
    status: 'ready',
    peaks: replacing ? peaks.map((item, at) => at === index ? point : item) : [...peaks, point],
    index,
  };
}

export function removeImpactPeak(peaks: readonly ImpactPoint[], index: number): readonly ImpactPoint[] {
  if (!peaks[index]) return peaks;
  const remaining = peaks.filter((_, at) => at !== index);
  if (index === 0) remaining.sort((a, b) => (b.motionScore ?? 0) - (a.motionScore ?? 0));
  return remaining;
}
