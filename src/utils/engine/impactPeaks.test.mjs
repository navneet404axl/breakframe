import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CINEMA_ACCENT_HOLD_SEC,
  CINEMA_HOLD_SEC,
  createCinemaTiming,
  placeImpactPeak,
  removeImpactPeak,
  selectImpactPeaks,
  sampleCinemaTiming,
  sourceTimeToCinemaPosition,
} from '../breakframeEngine.ts';

const peak = (peakTimeSec, score = 10) => ({ peakTimeSec, impactX: 0.5, impactY: 0.5, score });
const config = { ...peak(3), freezeOffsetSec: 0 };

function samples(duration, spikeScores, moving = () => 0) {
  return Array.from({ length: duration * 10 + 1 }, (_, index) => {
    const time = index / 10;
    const score = spikeScores[time] ?? 0;
    return { ...peak(time, score), motionEnergy: moving(time) + score };
  });
}

test('ranks separate actions by score without a cutoff, checking spacing against every selected peak', () => {
  const primary = peak(2, 0.25);
  const selected = selectImpactPeaks(primary, samples(7, { 2: 0.25, 2.7: 0.21, 4: 0.05, 4.7: 0.035, 6: 0.01 }));
  assert.deepEqual(selected.map((item) => item.peakTimeSec), [2, 4, 6]);
});

test('keeps one strongest point from continuous motion even when its spikes are a second apart', () => {
  const moving = (time) => time >= 1 && time <= 3.8 ? 0.2 : 0;
  const primary = peak(2.6, 2.6);
  assert.deepEqual(selectImpactPeaks(primary, samples(6, { 1.2: 1.8, 2.6: 2.6, 3.6: 0.8 }, moving)), [primary]);
  assert.deepEqual(selectImpactPeaks(primary, samples(6, { 1.2: 1.8, 2.6: 2.6 }, () => 0.2)), [primary]);
  assert.deepEqual(selectImpactPeaks(primary, samples(6, { 1.2: 1.8, 2.6: 2.6, 5.2: 0.02 }, moving))
    .map((item) => item.peakTimeSec), [2.6, 5.2]);
});

test('retains the strongest point on quiet and short clips', () => {
  const quiet = peak(3, 0.01);
  const still = peak(3, 0);
  assert.deepEqual(selectImpactPeaks(quiet, samples(6, { 3: 0.01 })), [quiet]);
  assert.deepEqual(selectImpactPeaks(still, samples(6, {})), [still]);
  assert.deepEqual(selectImpactPeaks(still, []), [still]);
});

test('validates manual additions and moves without clamping a rejected edit to a neighbor', () => {
  const peaks = [peak(3), peak(1)];
  assert.deepEqual(placeImpactPeak(peaks, peak(2.3), 7), { status: 'rejected', reason: 'spacing' });
  const added = placeImpactPeak(peaks, peak(5), 7);
  assert.equal(added.status, 'ready');
  assert.equal(added.index, 2);
  assert.deepEqual(placeImpactPeak(added.peaks, peak(6.4), 7), { status: 'rejected', reason: 'limit' });
  assert.deepEqual(placeImpactPeak(added.peaks, peak(4.6), 7, 0), { status: 'rejected', reason: 'spacing' });
  assert.deepEqual(added.peaks.map((item) => item.peakTimeSec), [3, 1, 5]);
  const moved = placeImpactPeak(added.peaks, peak(6.6), 7, 0);
  assert.deepEqual(moved.peaks.map((item) => item.peakTimeSec), [6.6, 1, 5]);
});

test('promotes the remaining peak with the highest motion score and permits a fully raw cut', () => {
  const peaks = [
    { ...peak(3), motionScore: 8 },
    { ...peak(1), motionScore: 2 },
    { ...peak(5), motionScore: 6 },
  ];
  const promoted = removeImpactPeak(peaks, 0);
  assert.deepEqual(promoted, [peaks[2], peaks[1]]);
  assert.deepEqual(removeImpactPeak(removeImpactPeak(promoted, 0), 0), []);
});

test('maps multiple effects continuously and only holds the highest-ranked peak for the full duration', () => {
  const timing = createCinemaTiming(7, { ...config, freezeOffsetSec: -0.1, impactPeaks: [peak(3), peak(1.2), peak(5.7)] });
  assert.deepEqual(timing.impacts.map((impact) => impact.peakIndex), [1, 0, 2]);
  assert.deepEqual(timing.impacts.map((impact) => impact.holdSec), [CINEMA_ACCENT_HOLD_SEC, CINEMA_HOLD_SEC, CINEMA_ACCENT_HOLD_SEC]);
  let previous = 0;
  for (let time = 0; time <= timing.duration; time += 0.01) {
    const value = sampleCinemaTiming(timing, time).sourceTime;
    assert.ok(value >= previous - 1e-8);
    previous = value;
  }
  for (const impact of timing.impacts) {
    const sample = sampleCinemaTiming(timing, sourceTimeToCinemaPosition(timing, impact.sourceImpactSec));
    assert.equal(sample.sourceTime, impact.sourceImpactSec);
    assert.equal(sample.rate, 0);
    assert.equal(sample.impact, impact);
  }
  for (const sourceTime of [0.25, 2, 3.21, 4.7, 6.98]) {
    const sample = sampleCinemaTiming(timing, sourceTimeToCinemaPosition(timing, sourceTime));
    assert.ok(Math.abs(sample.sourceTime - sourceTime) < 0.001);
  }
  assert.equal(sampleCinemaTiming(timing, timing.duration).sourceTime, 7);
});

test('a legacy cut keeps its single freeze and removing every peak keeps the source timeline', () => {
  const legacy = createCinemaTiming(7, config);
  assert.equal(legacy.impacts.length, 1);
  assert.equal(legacy.primary?.sourceImpactSec, 3);
  assert.equal(legacy.primary?.holdSec, 0.85);
  assert.ok(Math.abs(legacy.duration - 8.1485185) < 0.00001);
  const raw = createCinemaTiming(7, { ...config, impactPeaks: [] });
  assert.equal(raw.duration, 7);
  assert.deepEqual(sampleCinemaTiming(raw, 4), { sourceTime: 4, rate: 1, impact: null });
});
