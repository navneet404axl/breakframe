import {
  CINEMA_BUILD_SEC,
  CINEMA_HOLD_SEC,
  type MotionEnergySample,
} from '../utils/breakframeEngine';
import {
  formatShortSec,
  getActiveVariant,
  type StudioState,
  type StudioStore,
} from './state';

export interface FilmstripTimelineHandle {
  extractThumbnails: (video: HTMLVideoElement, signal?: AbortSignal) => Promise<void>;
  destroy: () => void;
}

const FILMSTRIP_FRAME_COUNT = 14;
const THUMB_WIDTH = 90;
const THUMB_HEIGHT = 160;
const SEEK_TIMEOUT_MS = 250;
const PEAK_DIFF_EPSILON = 0.005;
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_WIDTH = 1000;
const SVG_HEIGHT = 100;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function seekVideoFrame(
  video: HTMLVideoElement,
  targetTimeSec: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);

  const maxTime = Number.isFinite(video.duration) && video.duration > 0
    ? Math.max(0, video.duration - 0.01)
    : 0;
  const clampedTime = clamp(targetTimeSec, 0, maxTime);

  if (
    Math.abs(video.currentTime - clampedTime) < 0.005 &&
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    !video.seeking
  ) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ok);
    };

    const onSeeked = () => {
      if (video.seeking) return;
      finish(video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
    };

    const onError = () => {
      finish(false);
    };

    const onAbort = () => {
      finish(false);
    };

    const timer = window.setTimeout(() => {
      finish(video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
    }, timeoutMs);

    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      video.currentTime = clampedTime;
      if (video.error) finish(false);
    } catch {
      finish(false);
    }
  });
}

function drawCoverFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  targetWidth: number,
  targetHeight: number,
): void {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) return;

  const targetAspect = targetWidth / targetHeight;
  const sourceAspect = vw / vh;

  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (sourceAspect > targetAspect) {
    sw = vh * targetAspect;
    sx = (vw - sw) / 2;
  } else {
    sh = vw / targetAspect;
    sy = (vh - sh) / 2;
  }

  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight);
}

function buildEnergyPaths(
  samples: readonly MotionEnergySample[],
  duration: number,
): { areaPath: string; linePath: string } {
  if (samples.length === 0 || !Number.isFinite(duration) || duration <= 0) {
    return { areaPath: '', linePath: '' };
  }

  let maxScore = 0;
  for (const sample of samples) {
    if (Number.isFinite(sample.impactScore) && sample.impactScore > maxScore) {
      maxScore = sample.impactScore;
    }
  }

  const baselineY = SVG_HEIGHT - 2;
  const topPadding = 10;
  const usableHeight = baselineY - topPadding;

  const points = samples.map((sample) => {
    const x = clamp(sample.timeSec / duration, 0, 1) * SVG_WIDTH;
    const normalized = maxScore > 0 ? clamp(sample.impactScore / maxScore, 0, 1) : 0;
    const y = baselineY - normalized * usableHeight;
    return { x, y };
  });

  if (points.length === 1) {
    const p = points[0];
    const linePath = `M 0 ${baselineY.toFixed(2)} L ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${SVG_WIDTH} ${baselineY.toFixed(2)}`;
    const areaPath = `M 0 ${SVG_HEIGHT} L 0 ${baselineY.toFixed(2)} L ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${SVG_WIDTH} ${baselineY.toFixed(2)} L ${SVG_WIDTH} ${SVG_HEIGHT} Z`;
    return { areaPath, linePath };
  }

  const lineSegments = points.map(
    (point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`,
  );
  const linePath = lineSegments.join(' ');

  const first = points[0];
  const last = points[points.length - 1];
  const areaPath = `M ${first.x.toFixed(2)} ${SVG_HEIGHT} ${lineSegments
    .map((seg, index) => (index === 0 ? seg.replace(/^M/, 'L') : seg))
    .join(' ')} L ${last.x.toFixed(2)} ${SVG_HEIGHT} Z`;

  return { areaPath, linePath };
}

export function mountFilmstripTimeline(
  container: HTMLElement,
  store: StudioStore,
): FilmstripTimelineHandle {
  const dock = document.createElement('section');
  dock.className = 'timeline-dock';
  dock.setAttribute('aria-label', 'Impact Timeline');

  const header = document.createElement('div');
  header.className = 'timeline-header';

  const labelGroup = document.createElement('div');
  labelGroup.className = 'timeline-label-group';

  const title = document.createElement('span');
  title.className = 'timeline-title';
  title.textContent = 'Impact Timeline';

  const legend = document.createElement('span');
  legend.className = 'timeline-legend';

  const legendSwatch = document.createElement('span');
  legendSwatch.className = 'timeline-legend-swatch';
  legendSwatch.setAttribute('aria-hidden', 'true');

  const legendText = document.createTextNode(
    `0.35x Ramp + ${CINEMA_HOLD_SEC.toFixed(2)}s Freeze`,
  );
  legend.append(legendSwatch, legendText);
  labelGroup.append(title, legend);

  const readoutGroup = document.createElement('div');
  readoutGroup.className = 'timeline-readout-group';

  const timecodeEl = document.createElement('span');
  timecodeEl.className = 'timeline-timecode';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'timeline-reset-btn';
  resetBtn.textContent = 'Reset Peak';

  readoutGroup.append(timecodeEl, resetBtn);
  header.append(labelGroup, readoutGroup);

  const track = document.createElement('div');
  track.className = 'timeline-track';
  track.setAttribute('role', 'slider');
  track.tabIndex = 0;
  track.setAttribute('aria-label', 'Impact peak scrubber');
  track.setAttribute('aria-valuemin', '0');

  const framesLayer = document.createElement('div');
  framesLayer.className = 'timeline-frames';
  framesLayer.setAttribute('aria-hidden', 'true');

  const energySvg = document.createElementNS(SVG_NS, 'svg');
  energySvg.setAttribute('class', 'timeline-energy-svg');
  energySvg.setAttribute('viewBox', `0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`);
  energySvg.setAttribute('preserveAspectRatio', 'none');
  energySvg.setAttribute('aria-hidden', 'true');

  const areaPathEl = document.createElementNS(SVG_NS, 'path');
  areaPathEl.setAttribute('fill', '#BAE0F5');
  areaPathEl.setAttribute('fill-opacity', '0.18');
  areaPathEl.setAttribute('stroke', 'none');

  const linePathEl = document.createElementNS(SVG_NS, 'path');
  linePathEl.setAttribute('fill', 'none');
  linePathEl.setAttribute('stroke', '#BAE0F5');
  linePathEl.setAttribute('stroke-opacity', '0.9');
  linePathEl.setAttribute('stroke-width', '1.75');
  linePathEl.setAttribute('stroke-linecap', 'round');
  linePathEl.setAttribute('stroke-linejoin', 'round');
  linePathEl.setAttribute('vector-effect', 'non-scaling-stroke');

  energySvg.append(areaPathEl, linePathEl);

  const impactBracket = document.createElement('div');
  impactBracket.className = 'timeline-impact-bracket';
  impactBracket.setAttribute('aria-hidden', 'true');

  const impactMarker = document.createElement('div');
  impactMarker.className = 'timeline-impact-marker';
  impactMarker.setAttribute('aria-hidden', 'true');

  const playhead = document.createElement('div');
  playhead.className = 'timeline-playhead';
  playhead.setAttribute('aria-hidden', 'true');

  track.append(framesLayer, energySvg, impactBracket, impactMarker, playhead);
  dock.append(header, track);
  container.append(dock);

  let destroyed = false;
  let activePointerId: number | null = null;
  let extractionAbort: AbortController | null = null;

  let lastTimecodeText = '';
  let lastResetDisabled: boolean | null = null;
  let lastCurveRef: readonly MotionEnergySample[] | null = null;
  let lastCurveDuration = -1;

  const updateFromState = (state: StudioState, prevState?: StudioState) => {
    if (destroyed) return;

    if (prevState && prevState.video !== state.video && state.video === null) {
      extractionAbort?.abort();
      extractionAbort = null;
      framesLayer.replaceChildren();
    }

    const duration = Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0;
    const nextTimecodeText = `${formatShortSec(state.peakTimeSec)} / ${formatShortSec(duration)}`;
    if (nextTimecodeText !== lastTimecodeText) {
      lastTimecodeText = nextTimecodeText;
      timecodeEl.textContent = nextTimecodeText;
    }

    const canReset =
      duration > 0 && Math.abs(state.peakTimeSec - state.detectedPeakTimeSec) > PEAK_DIFF_EPSILON;
    const nextDisabled = !canReset;
    if (nextDisabled !== lastResetDisabled) {
      lastResetDisabled = nextDisabled;
      resetBtn.disabled = nextDisabled;
    }

    if (state.motionCurve !== lastCurveRef || duration !== lastCurveDuration) {
      lastCurveRef = state.motionCurve;
      lastCurveDuration = duration;
      const { areaPath, linePath } = buildEnergyPaths(state.motionCurve, duration);
      areaPathEl.setAttribute('d', areaPath);
      linePathEl.setAttribute('d', linePath);
    }

    if (duration <= 0) {
      impactBracket.hidden = true;
      impactMarker.hidden = true;
      playhead.hidden = true;
      track.setAttribute('aria-valuemax', '0');
      track.setAttribute('aria-valuenow', '0');
      track.setAttribute('aria-valuetext', '00.00s / 00.00s');
      return;
    }

    impactBracket.hidden = false;
    impactMarker.hidden = false;
    playhead.hidden = false;

    const activeVariant = getActiveVariant(state);
    const impactSourceSec = clamp(state.peakTimeSec + activeVariant.freezeOffsetSec, 0, duration);
    const rampStartSec = Math.max(0, impactSourceSec - CINEMA_BUILD_SEC);

    const startPct = (rampStartSec / duration) * 100;
    const impactPct = (impactSourceSec / duration) * 100;
    const widthPct = Math.max(0, impactPct - startPct);

    impactBracket.style.left = `${startPct.toFixed(4)}%`;
    impactBracket.style.width = `${widthPct.toFixed(4)}%`;
    impactBracket.style.minWidth = '4px';

    impactMarker.style.left = `${impactPct.toFixed(4)}%`;

    const playheadPct = clamp(state.playheadSec / duration, 0, 1) * 100;
    playhead.style.left = `${playheadPct.toFixed(4)}%`;

    track.setAttribute('aria-valuemax', duration.toFixed(2));
    track.setAttribute('aria-valuenow', state.peakTimeSec.toFixed(2));
    track.setAttribute('aria-valuetext', nextTimecodeText);
  };

  const scrubToClientX = (clientX: number) => {
    const { duration } = store.getState();
    if (!Number.isFinite(duration) || duration <= 0) return;

    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;

    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    const maxTime = Math.max(0, duration - 0.01);
    const timeSec = clamp(ratio * duration, 0, maxTime);

    store.setState({
      isPlaying: false,
      peakTimeSec: timeSec,
      playheadSec: timeSec,
    });
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const { duration } = store.getState();
    if (!Number.isFinite(duration) || duration <= 0) return;

    event.preventDefault();
    track.focus({ preventScroll: true });
    activePointerId = event.pointerId;
    track.dataset.scrubbing = 'true';
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable in synthetic test environments.
    }
    scrubToClientX(event.clientX);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    scrubToClientX(event.clientX);
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;
    activePointerId = null;
    delete track.dataset.scrubbing;
    try {
      if (track.hasPointerCapture(event.pointerId)) {
        track.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors when pointer already left capture.
    }
  };

  const onTrackKeyDown = (event: KeyboardEvent) => {
    const state = store.getState();
    if (!Number.isFinite(state.duration) || state.duration <= 0) return;

    const maxTime = Math.max(0, state.duration - 0.01);
    let nextSec: number | null = null;

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const step = event.shiftKey ? 0.1 : 0.02;
      const delta = event.key === 'ArrowRight' ? step : -step;
      nextSec = clamp(state.peakTimeSec + delta, 0, maxTime);
    } else if (event.key === 'Home') {
      nextSec = 0;
    } else if (event.key === 'End') {
      nextSec = maxTime;
    }

    if (nextSec === null) return;
    event.preventDefault();

    store.setState({
      isPlaying: false,
      peakTimeSec: nextSec,
      playheadSec: nextSec,
    });
  };

  const onResetClick = () => {
    const state = store.getState();
    if (!Number.isFinite(state.duration) || state.duration <= 0) return;
    const detected = clamp(state.detectedPeakTimeSec, 0, Math.max(0, state.duration - 0.01));
    store.setState({
      peakTimeSec: detected,
      playheadSec: detected,
    });
  };

  track.addEventListener('pointerdown', onPointerDown);
  track.addEventListener('pointermove', onPointerMove);
  track.addEventListener('pointerup', onPointerEnd);
  track.addEventListener('pointercancel', onPointerEnd);
  track.addEventListener('lostpointercapture', onPointerEnd);
  track.addEventListener('keydown', onTrackKeyDown);
  resetBtn.addEventListener('click', onResetClick);

  const unsubscribe = store.subscribe(updateFromState);
  updateFromState(store.getState());

  async function extractThumbnails(
    video: HTMLVideoElement,
    externalSignal?: AbortSignal,
  ): Promise<void> {
    if (destroyed || externalSignal?.aborted) return;

    extractionAbort?.abort();
    const localController = new AbortController();
    extractionAbort = localController;

    const onExternalAbort = () => localController.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const signal = localController.signal;

    try {
      const duration = video.duration;
      if (
        !Number.isFinite(duration) ||
        duration <= 0 ||
        video.videoWidth <= 0 ||
        video.videoHeight <= 0
      ) {
        framesLayer.replaceChildren();
        return;
      }

      const canvas = document.createElement('canvas');
      canvas.width = THUMB_WIDTH;
      canvas.height = THUMB_HEIGHT;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const slots: HTMLElement[] = [];
      for (let i = 0; i < FILMSTRIP_FRAME_COUNT; i += 1) {
        const placeholder = document.createElement('div');
        placeholder.className = 'timeline-frame-cell';
        slots.push(placeholder);
      }
      framesLayer.replaceChildren(...slots);

      const wasPaused = video.paused;
      if (!wasPaused) {
        video.pause();
      }

      for (let i = 0; i < FILMSTRIP_FRAME_COUNT; i += 1) {
        if (destroyed || signal.aborted) return;

        const fraction = 0.02 + (0.96 * i) / (FILMSTRIP_FRAME_COUNT - 1);
        const sampleTime = fraction * duration;

        await seekVideoFrame(video, sampleTime, SEEK_TIMEOUT_MS, signal);
        if (destroyed || signal.aborted) return;

        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) continue;

        ctx.clearRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
        drawCoverFrame(ctx, video, THUMB_WIDTH, THUMB_HEIGHT);

        let dataUrl = '';
        try {
          dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        } catch {
          // Tainted canvas or unsupported encoding; stop extraction cleanly.
          return;
        }

        if (destroyed || signal.aborted) return;

        const img = document.createElement('img');
        img.className = 'timeline-frame-cell';
        img.src = dataUrl;
        img.alt = '';
        img.decoding = 'async';
        img.draggable = false;

        const slot = slots[i];
        if (slot && slot.parentNode === framesLayer) {
          framesLayer.replaceChild(img, slot);
          slots[i] = img;
        }
      }

      if (!destroyed && !signal.aborted) {
        const currentState = store.getState();
        if (currentState.video === video && !currentState.isPlaying) {
          await seekVideoFrame(video, currentState.playheadSec, SEEK_TIMEOUT_MS, signal);
        }
      }
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (extractionAbort === localController) {
        extractionAbort = null;
      }
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    extractionAbort?.abort();
    extractionAbort = null;
    unsubscribe();
    track.removeEventListener('pointerdown', onPointerDown);
    track.removeEventListener('pointermove', onPointerMove);
    track.removeEventListener('pointerup', onPointerEnd);
    track.removeEventListener('pointercancel', onPointerEnd);
    track.removeEventListener('lostpointercapture', onPointerEnd);
    track.removeEventListener('keydown', onTrackKeyDown);
    resetBtn.removeEventListener('click', onResetClick);
    dock.remove();
  }

  return {
    extractThumbnails,
    destroy,
  };
}
