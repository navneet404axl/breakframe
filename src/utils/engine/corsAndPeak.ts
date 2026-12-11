import type { MotionEnergySample, MotionImpactSample, MotionType, PeakCandidate, PeakDetectionResult } from './types';
import { selectImpactPeaks } from './impactPeaks';

const SAMPLE_WIDTH = 160;
const SAMPLE_HEIGHT = 284;
const SAMPLE_PERIOD_SEC = 1 / 15;
const GRID_COLUMNS = 16;
const GRID_ROWS = 28;
const BLOCK_SIZE = 10;
const GRID_TOP = (SAMPLE_HEIGHT - GRID_ROWS * BLOCK_SIZE) / 2;
const BLOCK_COUNT = GRID_COLUMNS * GRID_ROWS;
const TOP_BLOCK_COUNT = Math.round(BLOCK_COUNT * 0.10);
const BASELINE_FRAMES = 4;
const SEEK_TIMEOUT_MS = 120;
const SEEK_BUDGET_MS = 1500;
const TIME_EPSILON = 0.0001;
const FRAME_EVENTS = ['loadeddata', 'canplay'] as const;

export class NoImpactDetectedError extends Error {
  readonly timeline: MotionEnergySample[];

  constructor(timeline: MotionEnergySample[]) {
    super('No impact detected.');
    this.name = 'NoImpactDetectedError';
    this.timeline = timeline;
  }
}

function createCanvas(width: number, height: number, readFrequently = false) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: readFrequently });
  if (!context) throw new Error('The browser could not create a 2D canvas.');
  return { canvas, context };
}

function hasDecodedFrame(video: HTMLVideoElement): boolean {
  return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking;
}

function waitForFrame(
  video: HTMLVideoElement,
  deadline: number,
  update: () => void,
  waitForSeek = false,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let seekCompleted = !waitForSeek;

    function cleanup() {
      window.clearTimeout(timer);
      for (const event of FRAME_EVENTS) video.removeEventListener(event, check);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
    }

    function check() {
      if (!seekCompleted || !hasDecodedFrame(video)) return;
      cleanup();
      resolve(true);
    }

    function onSeeked() {
      if (video.seeking) return;
      seekCompleted = true;
      check();
    }

    function fail() {
      cleanup();
      reject(new Error(video.error?.message || 'The video could not be decoded.'));
    }

    function abort() {
      cleanup();
      reject(signal?.reason);
    }

    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      resolve(false);
      return;
    }

    const timer = window.setTimeout(() => {
      cleanup();
      resolve(false);
    }, remaining);

    for (const event of FRAME_EVENTS) video.addEventListener(event, check);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', fail);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      update();
      if (video.error) fail();
      else check();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

function seekFrame(video: HTMLVideoElement, timeSec: number, deadline: number, signal?: AbortSignal) {
  return waitForFrame(video, deadline, () => {
    video.currentTime = timeSec;
  }, true, signal);
}

async function loadVideo(url: string, anonymous: boolean, signal?: AbortSignal): Promise<HTMLVideoElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  if (anonymous) video.crossOrigin = 'anonymous';

  try {
    const loaded = await waitForFrame(video, performance.now() + 10_000, () => {
      video.src = url;
    }, false, signal);
    if (!loaded) throw new Error('Timed out waiting for the first video frame.');
    return video;
  } catch (error) {
    video.removeAttribute('src');
    video.load();
    throw error;
  }
}

async function loadBlobVideo(blob: Blob, signal?: AbortSignal): Promise<HTMLVideoElement> {
  const url = URL.createObjectURL(blob);
  try {
    const video = await loadVideo(url, false, signal);
    // Keep the URL available for seeking and for any export started from this video.
    const release = () => {
      if (video.src === url) return;
      URL.revokeObjectURL(url);
      video.removeEventListener('emptied', release);
    };
    video.addEventListener('emptied', release);
    return video;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function loadSafeVideo(source: string | Blob, signal?: AbortSignal): Promise<HTMLVideoElement> {
  if (typeof source !== 'string') return loadBlobVideo(source, signal);

  let video: HTMLVideoElement | undefined;
  try {
    video = await loadVideo(source, true, signal);
    const probeTime = video.duration <= 0.1 ? video.duration / 2 : 0.1;
    if (!(await seekFrame(video, probeTime, performance.now() + 1500, signal))) {
      throw new Error('Timed out while checking canvas access.');
    }

    const { context } = createCanvas(1, 1, true);
    context.drawImage(video, 0, 0, 1, 1);
    context.getImageData(0, 0, 1, 1);
    return video;
  } catch (directError) {
    if (video) {
      video.removeAttribute('src');
      video.load();
    }

    signal?.throwIfAborted();
    try {
      const response = await fetch(source, { signal });
      if (!response.ok) throw new Error(`Video request failed with HTTP ${response.status}.`);
      return await loadBlobVideo(await response.blob(), signal);
    } catch (fetchError) {
      signal?.throwIfAborted();
      throw new Error('The video could not be loaded for canvas access.', {
        cause: { directError, fetchError },
      });
    }
  }
}

// Compensate for a translation only when the same shift explains changes
// across the frame. A single moving subject cannot establish camera motion.
function cameraTranslation(current: Float32Array, previous: Float32Array) {
  const searchRadius = 16;
  const margin = searchRadius + 2;
  const step = 7;
  const noShift = { x: 0, y: 0 };

  function difference(xOffset: number, yOffset: number): number {
    let sum = 0;
    for (let y = margin; y < SAMPLE_HEIGHT - margin; y += step) {
      const currentRow = y * SAMPLE_WIDTH;
      const previousRow = (y + yOffset) * SAMPLE_WIDTH + xOffset;
      for (let x = margin; x < SAMPLE_WIDTH - margin; x += step) {
        sum += Math.abs(current[currentRow + x] - previous[previousRow + x]);
      }
    }
    return sum;
  }

  const unalignedError = difference(0, 0);
  if (unalignedError === 0) return noShift;

  let bestX = 0;
  let bestY = 0;
  let bestError = unalignedError;
  for (let y = -searchRadius; y <= searchRadius; y += 2) {
    for (let x = -searchRadius; x <= searchRadius; x += 2) {
      const error = difference(x, y);
      if (error >= bestError) continue;
      bestX = x;
      bestY = y;
      bestError = error;
    }
  }
  const coarseX = bestX;
  const coarseY = bestY;
  for (let y = coarseY - 1; y <= coarseY + 1; y++) {
    for (let x = coarseX - 1; x <= coarseX + 1; x++) {
      const error = difference(x, y);
      if (error >= bestError) continue;
      bestX = x;
      bestY = y;
      bestError = error;
    }
  }
  if (bestError >= unalignedError * 0.7) return noShift;

  const regions = 4;
  const before = new Float32Array(regions ** 2);
  const after = new Float32Array(before.length);
  const count = new Uint16Array(before.length);

  for (let y = margin; y < SAMPLE_HEIGHT - margin; y += step) {
    const row = y * SAMPLE_WIDTH;
    const previousRow = (y + bestY) * SAMPLE_WIDTH + bestX;
    const regionRow = Math.floor(y * regions / SAMPLE_HEIGHT) * regions;
    for (let x = margin; x < SAMPLE_WIDTH - margin; x += step) {
      const region = regionRow + Math.floor(x * regions / SAMPLE_WIDTH);
      before[region] += Math.abs(current[row + x] - previous[row + x]);
      after[region] += Math.abs(current[row + x] - previous[previousRow + x]);
      count[region]++;
    }
  }
  let matchingRegions = 0;
  for (let index = 0; index < before.length; index++) {
    if (before[index] >= count[index] * 2 && after[index] < before[index] * 0.6) {
      matchingRegions++;
    }
  }
  return matchingRegions >= before.length / 2 ? { x: bestX, y: bestY } : noShift;
}

function blockEnergies(current: Float32Array, previous: Float32Array) {
  const shift = cameraTranslation(current, previous);
  const blocks = new Float32Array(BLOCK_COUNT);
  const polarity = new Float32Array(BLOCK_COUNT);
  const blockArea = BLOCK_SIZE ** 2;

  for (let y = GRID_TOP; y < GRID_TOP + GRID_ROWS * BLOCK_SIZE; y++) {
    const previousY = y + shift.y;
    if (previousY < 0 || previousY >= SAMPLE_HEIGHT) continue;
    const blockRow = Math.floor((y - GRID_TOP) / BLOCK_SIZE) * GRID_COLUMNS;
    const startX = Math.max(0, -shift.x);
    const endX = Math.min(SAMPLE_WIDTH, SAMPLE_WIDTH - shift.x);
    for (let x = startX; x < endX; x++) {
      const delta = current[y * SAMPLE_WIDTH + x] - previous[previousY * SAMPLE_WIDTH + x + shift.x];
      if (Math.abs(delta) < 10) continue;
      const index = blockRow + Math.floor(x / BLOCK_SIZE);
      blocks[index] += Math.abs(delta) / blockArea;
      polarity[index] += delta / blockArea;
    }
  }
  return { blocks, polarity };
}

function energyCentroid(blocks: Float32Array): { impactX: number; impactY: number } {
  let weight = 0;
  let weightedX = 0;
  let weightedY = 0;
  for (let index = 0; index < blocks.length; index++) {
    const blockWeight = blocks[index] ** 2;
    const column = index % GRID_COLUMNS;
    const row = Math.floor(index / GRID_COLUMNS);
    weight += blockWeight;
    weightedX += ((column + 0.5) * BLOCK_SIZE / SAMPLE_WIDTH) * blockWeight;
    weightedY += ((GRID_TOP + (row + 0.5) * BLOCK_SIZE) / SAMPLE_HEIGHT) * blockWeight;
  }

  const clamp = (value: number) => Math.min(0.88, Math.max(0.12, value));
  return {
    impactX: weight ? clamp(weightedX / weight) : 0.5,
    impactY: weight ? clamp(weightedY / weight) : 0.5,
  };
}

function identifyMotion(impactY: number, blocks: Float32Array, polarity: Float32Array): MotionType {
  // Compare where contrast entered and left the frame after camera translation is removed.
  const bright = energyCentroid(blocks.map((energy, index) => Math.min(energy, Math.max(0, polarity[index]))));
  const dark = energyCentroid(blocks.map((energy, index) => Math.min(energy, Math.max(0, -polarity[index]))));
  const brightWeight = polarity.reduce((sum, value) => sum + Math.max(0, value), 0);
  const darkWeight = polarity.reduce((sum, value) => sum + Math.max(0, -value), 0);
  const dx = Math.abs(bright.impactX - dark.impactX) * SAMPLE_WIDTH;
  const dy = Math.abs(bright.impactY - dark.impactY) * SAMPLE_HEIGHT;
  const directional = Math.min(brightWeight, darkWeight) > Math.max(brightWeight, darkWeight) * 0.2 &&
    Math.hypot(dx, dy) > BLOCK_SIZE * 0.6;
  const horizontal = directional && dx > dy * 1.25;

  if (impactY <= 0.38 && (!horizontal || impactY < 0.28)) return 'aerial';
  if (impactY >= 0.62 && (!horizontal || impactY > 0.72)) return 'drop';
  const strongest = Math.max(...blocks);
  const localized = strongest > 0 && blocks.filter((energy) => energy > strongest * 0.2).length <= TOP_BLOCK_COUNT;
  return directional || localized ? 'strike' : 'burst';
}

function identifyColor(pixels: Uint8ClampedArray): string {
  const colors = ['red', 'orange', 'gold', 'lime', 'green', 'teal', 'cyan', 'sky blue', 'blue', 'violet', 'magenta', 'pink'];
  const hues = new Float32Array(colors.length);
  let luma = 0;
  let samples = 0;
  let colored = 0;

  for (let i = 0; i < pixels.length; i += 20) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const high = Math.max(r, g, b);
    const low = Math.min(r, g, b);
    const range = high - low;
    luma += 0.299 * r + 0.587 * g + 0.114 * b;
    samples++;
    if (high < 36 || range < 22 || range / high < 0.22) continue;

    const sector = high === r ? (g - b) / range : high === g ? 2 + (b - r) / range : 4 + (r - g) / range;
    const bin = (Math.round(sector * 2) + colors.length) % colors.length;
    hues[bin] += range / 255;
    colored++;
  }

  if (colored < samples * 0.08) {
    const brightness = luma / samples;
    return brightness < 65 ? 'charcoal' : brightness > 190 ? 'white' : 'slate';
  }
  const strongest = hues.reduce((best, weight, index) => weight > hues[best] ? index : best, 0);
  return colors[strongest];
}

function median(sorted: ArrayLike<number>): number {
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function samplePlayback(
  video: HTMLVideoElement,
  startSec: number,
  endSec: number,
  sampleFrame: (timeSec: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  await seekFrame(video, startSec, performance.now() + SEEK_TIMEOUT_MS, signal);
  signal?.throwIfAborted();
  video.playbackRate = 2;

  return new Promise((resolve, reject) => {
    const useVideoFrames = typeof video.requestVideoFrameCallback === 'function';
    let scheduledFrame = 0;
    let lastCapturedTime = -Infinity;
    let nextSampleTime = startSec;

    function cleanup() {
      window.clearTimeout(timeout);
      if (useVideoFrames) video.cancelVideoFrameCallback(scheduledFrame);
      else cancelAnimationFrame(scheduledFrame);
      video.removeEventListener('ended', finish);
      video.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
    }

    function finish() {
      cleanup();
      resolve();
    }

    function fail(error: unknown) {
      cleanup();
      reject(error instanceof Error ? error : new Error('Video playback failed during peak detection.'));
    }

    function abort() {
      fail(signal?.reason);
    }

    function schedule() {
      scheduledFrame = useVideoFrames
        ? video.requestVideoFrameCallback((_, metadata) => capture(metadata.mediaTime))
        : requestAnimationFrame(() => capture(video.currentTime));
    }

    function capture(timeSec: number) {
      if (video.ended || (!video.seeking && timeSec > endSec + TIME_EPSILON)) {
        finish();
        return;
      }

      try {
        if (hasDecodedFrame(video) && timeSec !== lastCapturedTime && timeSec >= nextSampleTime - TIME_EPSILON) {
          sampleFrame(Math.max(timeSec, startSec));
          lastCapturedTime = timeSec;
          const sampleIndex = Math.floor((timeSec - startSec + TIME_EPSILON) / SAMPLE_PERIOD_SEC);
          nextSampleTime = startSec + (sampleIndex + 1) * SAMPLE_PERIOD_SEC;
        }
        schedule();
      } catch (error) {
        fail(error);
      }
    }

    const playbackBudgetMs = (endSec - startSec) * 1000 / video.playbackRate + 3000;
    const timeout = window.setTimeout(() => fail(new Error('Video playback stalled during peak detection.')), playbackBudgetMs);
    video.addEventListener('ended', finish);
    video.addEventListener('error', fail);
    signal?.addEventListener('abort', abort, { once: true });
    schedule();
    void video.play().catch(fail);
  });
}

export async function detectPeakAndCentroid(
  video: HTMLVideoElement,
  signal?: AbortSignal,
  multiPeak = false,
): Promise<PeakDetectionResult> {
  signal?.throwIfAborted();
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0 || !video.videoWidth || !video.videoHeight) {
    throw new Error('Peak detection requires a loaded video with a finite duration.');
  }

  const [startTrim, endPadding] = duration > 2 ? [0.6, 0.35] : duration >= 1.2 ? [0.4, 0.25] : [0.12, 0.12];
  const endTrim = duration - endPadding;
  const hasWarmupWindow = endTrim - startTrim >= BASELINE_FRAMES * SAMPLE_PERIOD_SEC - TIME_EPSILON;

  const sourceWidth = Math.min(video.videoWidth, video.videoHeight * (720 / 1280));
  const sourceHeight = sourceWidth * (1280 / 720);
  const sourceX = (video.videoWidth - sourceWidth) / 2;
  const sourceY = (video.videoHeight - sourceHeight) / 2;
  const sampleCanvas = createCanvas(SAMPLE_WIDTH, SAMPLE_HEIGHT, true);
  const previewWidth = Math.min(512, video.videoWidth);
  const previewHeight = Math.max(1, Math.round(video.videoHeight * previewWidth / video.videoWidth));
  const preview = createCanvas(previewWidth, previewHeight);
  let previousLuma = new Float32Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
  let currentLuma = new Float32Array(previousLuma.length);
  const timeline: MotionEnergySample[] = [];
  const candidates: MotionImpactSample[] = [];
  const pastEnergy: number[] = [];
  const midpoint = (startTrim + endTrim) / 2;
  type ScenePeak = Omit<PeakCandidate, 'previewDataUrl'> & {
    energy: number;
    motionType: MotionType;
    dominantColorName: string;
  };
  let best: ScenePeak | undefined;

  function readFrame(): Uint8ClampedArray {
    sampleCanvas.context.drawImage(
      video, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT,
    );
    return sampleCanvas.context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
  }

  function sampleFrame(timeSec: number) {
    signal?.throwIfAborted();
    const data = readFrame();
    let totalLuma = 0;
    for (let index = 0; index < currentLuma.length; index++) {
      const pixel = index * 4;
      const luma = data[pixel] * 0.299 + data[pixel + 1] * 0.587 + data[pixel + 2] * 0.114;
      currentLuma[index] = luma;
      totalLuma += luma;
    }
    const meanLuma = totalLuma / currentLuma.length;
    for (let index = 0; index < currentLuma.length; index++) {
      currentLuma[index] -= meanLuma;
    }

    if (pastEnergy.length === 0) {
      // The first frame supplies a reference image and a zero-energy baseline entry.
      pastEnergy.push(0);
    } else {
      const { blocks, polarity } = blockEnergies(currentLuma, previousLuma);
      const ordered = blocks.slice().sort();
      const medianEnergy = median(ordered);
      const strongest = ordered.subarray(BLOCK_COUNT - TOP_BLOCK_COUNT);
      const frameEnergy = strongest.reduce((sum, energy) => sum + Math.max(0, energy - medianEnergy), 0) / TOP_BLOCK_COUNT;
      const baseline = pastEnergy.reduce((sum, energy) => sum + energy, 0) / pastEnergy.length;
      const warmedUp = pastEnergy.length === BASELINE_FRAMES;
      const impactScore = warmedUp ? Math.max(0, frameEnergy - baseline) : 0;
      timeline.push({ timeSec, impactScore });

      const betterTie = best && impactScore === best.score && (frameEnergy > best.energy ||
        (frameEnergy === best.energy && Math.abs(timeSec - midpoint) < Math.abs(best.peakTimeSec - midpoint)));
      const newBest = warmedUp && (!best || impactScore > best.score || betterTie);
      if (newBest || (multiPeak && warmedUp)) {
        const excess = blocks.map((energy) => Math.max(0, energy - medianEnergy));
        const centroid = energyCentroid(excess);
        const candidate = { peakTimeSec: timeSec, score: impactScore, ...centroid };
        if (multiPeak) candidates.push({ ...candidate, motionEnergy: frameEnergy });
        if (newBest) {
          best = { ...candidate, energy: frameEnergy,
            motionType: identifyMotion(centroid.impactY, excess, polarity), dominantColorName: identifyColor(data) };
          preview.context.drawImage(video, 0, 0, previewWidth, previewHeight);
        }
      }

      pastEnergy.push(frameEnergy);
      if (pastEnergy.length > BASELINE_FRAMES) pastEnergy.shift();
    }

    [currentLuma, previousLuma] = [previousLuma, currentLuma];
  }

  const playbackRate = video.playbackRate;
  const loop = video.loop;
  video.muted = true;
  video.playsInline = true;
  video.pause();
  video.loop = false;

  try {
    let seekingMs = 0;
    for (let index = 0; hasWarmupWindow && seekingMs < SEEK_BUDGET_MS; index++) {
      const timeSec = startTrim + index * SAMPLE_PERIOD_SEC;
      if (timeSec > endTrim + TIME_EPSILON) break;

      // Stay just inside the target frame when browser seek timestamps round down.
      const captureTimeSec = Math.min(timeSec + TIME_EPSILON, endTrim);
      const seekStarted = performance.now();
      const timeoutMs = Math.min(SEEK_TIMEOUT_MS, SEEK_BUDGET_MS - seekingMs);
      const ready = await seekFrame(video, captureTimeSec, seekStarted + timeoutMs, signal);
      seekingMs += performance.now() - seekStarted;
      if (ready) {
        sampleFrame(captureTimeSec);
      } else {
        // A timeout leaves a gap in the samples. Start with a fresh frame pair.
        pastEnergy.length = 0;
      }
    }

    if (hasWarmupWindow && (seekingMs >= SEEK_BUDGET_MS || !best)) {
      // Recompute from the beginning so each score uses the same sampling pass.
      timeline.length = 0;
      candidates.length = 0;
      pastEnergy.length = 0;
      best = undefined;
      await samplePlayback(video, startTrim, endTrim, sampleFrame, signal);
      video.pause();
    }

    let selected = best as ScenePeak | undefined;
    if (!selected) {
      // A clip shorter than five analysis frames can still use a neutral edit point.
      const peakTimeSec = duration / 2;
      if (!await seekFrame(video, peakTimeSec, performance.now() + SEEK_TIMEOUT_MS, signal)) {
        throw new NoImpactDetectedError(timeline);
      }
      selected = { peakTimeSec, impactX: 0.5, impactY: 0.5, score: 0, energy: 0,
        motionType: 'burst', dominantColorName: identifyColor(readFrame()) };
      preview.context.drawImage(video, 0, 0, previewWidth, previewHeight);
    }
    const { peakTimeSec, impactX, impactY, score, motionType, dominantColorName } = selected;
    const previewDataUrl = preview.canvas.toDataURL('image/jpeg', 0.8);
    if (Math.abs(video.currentTime - peakTimeSec) > TIME_EPSILON) {
      await seekFrame(video, peakTimeSec, performance.now() + SEEK_TIMEOUT_MS, signal);
    }
    const primary = { peakTimeSec, impactX, impactY, score, previewDataUrl };
    return { peakTimeSec, impactX, impactY, previewDataUrl, motionType, dominantColorName,
      peaks: multiPeak ? selectImpactPeaks(primary, candidates) : [primary], timeline };
  } finally {
    video.pause();
    video.loop = loop;
    video.playbackRate = playbackRate;
  }
}
