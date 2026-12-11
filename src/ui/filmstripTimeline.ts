import {
  CINEMA_ACCENT_HOLD_SEC,
  CINEMA_HOLD_SEC,
  createCinemaTiming,
  IMPACT_PEAK_LIMIT,
  motionScoreAt,
  placeImpactPeak,
  removeImpactPeak,
  type MotionEnergySample,
} from '../utils/breakframeEngine';
import {
  buildVariantRenderConfig,
  formatShortSec,
  getActiveVariant,
  studioImpactPeaks,
  studioPeakEdits,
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

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'timeline-reset-btn';
  addBtn.textContent = 'Add Peak';
  addBtn.hidden = true;

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'timeline-reset-btn';
  resetBtn.textContent = 'Reset Peak';

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'timeline-reset-btn';
  removeBtn.textContent = 'Remove Peak';
  removeBtn.hidden = true;

  readoutGroup.append(timecodeEl, addBtn, removeBtn, resetBtn);
  header.append(labelGroup, readoutGroup);

  const editStatus = document.createElement('p');
  editStatus.className = 'timeline-edit-status';
  editStatus.setAttribute('role', 'status');
  editStatus.hidden = true;
  const showEditStatus = (message = '') => {
    editStatus.textContent = message;
    editStatus.hidden = !message;
  };

  const track = document.createElement('div');
  track.className = 'timeline-track';
  const scrubber = document.createElement('div');
  scrubber.className = 'timeline-scrubber';
  scrubber.setAttribute('role', 'slider');
  scrubber.tabIndex = 0;
  scrubber.setAttribute('aria-valuemin', '0');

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

  const brackets = Array.from({ length: IMPACT_PEAK_LIMIT }, (_, index) => {
    const bracket = document.createElement('div');
    bracket.className = 'timeline-impact-bracket';
    bracket.dataset.accent = String(index !== 0);
    bracket.setAttribute('aria-hidden', 'true');
    return bracket;
  });

  const impactMarker = document.createElement('div');
  impactMarker.className = 'timeline-impact-marker';
  impactMarker.setAttribute('aria-hidden', 'true');

  const playhead = document.createElement('div');
  playhead.className = 'timeline-playhead';
  playhead.setAttribute('aria-hidden', 'true');

  const markers = Array.from({ length: IMPACT_PEAK_LIMIT }, (_, index) => {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'timeline-peak';
    marker.dataset.peak = String(index);
    marker.dataset.accent = String(index !== 0);
    marker.textContent = index === 0 ? 'Freeze' : 'Accent';
    return marker;
  });

  track.append(framesLayer, energySvg, ...brackets, impactMarker, scrubber, playhead, ...markers);
  dock.append(header, track, editStatus);
  container.append(dock);

  let destroyed = false;
  let drag: {
    pointerId: number;
    peakIndex: number | null;
    offsetSec: number;
    video: StudioState['video'];
    originalPeaks: StudioState['impactPeaks'];
    draftTimeSec?: number;
  } | null = null;
  let extractionAbort: AbortController | null = null;

  let lastTimecodeText = '';
  let lastResetDisabled: boolean | null = null;
  let lastCurveRef: readonly MotionEnergySample[] | null = null;
  let lastCurveDuration = -1;
  const markerPosition = (timeSec: number, duration: number) => (
    `clamp(26px, ${(100 * clamp(timeSec / duration, 0, 1)).toFixed(4)}%, calc(100% - 26px))`
  );

  const updateFromState = (state: StudioState, prevState?: StudioState) => {
    if (destroyed) return;

    if (prevState && prevState.video !== state.video && state.video === null) {
      extractionAbort?.abort();
      extractionAbort = null;
      framesLayer.replaceChildren();
      showEditStatus();
    }

    const duration = Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0;
    const multi = state.detectedPeaks !== null;
    const peaks = studioImpactPeaks(state);
    const selected = peaks[state.selectedPeakIndex];
    const nextTimecodeText = `${formatShortSec(multi ? state.playheadSec : state.peakTimeSec)} / ${formatShortSec(duration)}`;
    if (nextTimecodeText !== lastTimecodeText) {
      lastTimecodeText = nextTimecodeText;
      timecodeEl.textContent = nextTimecodeText;
    }

    const original = state.detectedPeaks;
    const canReset = duration > 0 && (original
      ? peaks.length !== original.length || peaks.some((peak, index) => peak.peakTimeSec !== original[index].peakTimeSec
        || peak.impactX !== original[index].impactX || peak.impactY !== original[index].impactY)
      : Math.abs(state.peakTimeSec - state.detectedPeakTimeSec) > PEAK_DIFF_EPSILON);
    const nextDisabled = !canReset;
    if (nextDisabled !== lastResetDisabled) {
      lastResetDisabled = nextDisabled;
      resetBtn.disabled = nextDisabled;
    }

    legendText.data = multi
      ? `${CINEMA_HOLD_SEC.toFixed(2)}s freeze · ${CINEMA_ACCENT_HOLD_SEC.toFixed(2)}s accents`
      : `0.35x Ramp + ${CINEMA_HOLD_SEC.toFixed(2)}s Freeze`;
    resetBtn.textContent = multi ? 'Reset Peaks' : 'Reset Peak';
    addBtn.hidden = !multi;
    addBtn.disabled = duration <= 0 || state.isAnalyzing;
    removeBtn.hidden = !multi;
    removeBtn.disabled = !selected || state.isAnalyzing;
    scrubber.setAttribute('aria-label', multi ? 'Timeline playhead' : 'Impact peak scrubber');

    if (state.motionCurve !== lastCurveRef || duration !== lastCurveDuration) {
      lastCurveRef = state.motionCurve;
      lastCurveDuration = duration;
      const { areaPath, linePath } = buildEnergyPaths(state.motionCurve, duration);
      areaPathEl.setAttribute('d', areaPath);
      linePathEl.setAttribute('d', linePath);
    }

    const activeVariant = getActiveVariant(state);
    const timing = createCinemaTiming(duration, buildVariantRenderConfig(state, activeVariant));
    const percent = (time: number) => `${(100 * clamp(time / duration, 0, 1)).toFixed(4)}%`;
    for (const [index, bracket] of brackets.entries()) {
      const impact = timing.impacts.find((entry) => entry.peakIndex === index);
      bracket.hidden = !impact;
      if (impact) {
        bracket.style.left = percent(impact.sourceBuildStartSec);
        bracket.style.width = percent(impact.sourceImpactSec - impact.sourceBuildStartSec);
      }
      const peak = peaks[index];
      const marker = markers[index];
      marker.hidden = !multi || !peak || duration <= 0;
      marker.disabled = state.isAnalyzing;
      if (!marker.hidden) {
        const draft = drag?.video === state.video && drag.originalPeaks === state.impactPeaks && drag.peakIndex === index
          ? drag.draftTimeSec : undefined;
        marker.style.left = markerPosition(draft ?? peak.peakTimeSec, duration);
        marker.setAttribute('aria-label', `${index === 0 ? 'Full freeze' : 'Accent'} at ${peak.peakTimeSec.toFixed(2)} seconds`);
        marker.setAttribute('aria-pressed', String(index === state.selectedPeakIndex));
      }
    }
    impactMarker.hidden = multi || !timing.primary;
    impactMarker.style.left = percent(timing.sourceImpactSec);
    playhead.hidden = duration <= 0;
    playhead.style.left = percent(state.playheadSec);
    scrubber.setAttribute('aria-valuemax', duration.toFixed(2));
    scrubber.setAttribute('aria-valuenow', (multi ? state.playheadSec : state.peakTimeSec).toFixed(2));
    scrubber.setAttribute('aria-valuetext', nextTimecodeText);
  };

  const timeAt = (clientX: number, duration: number) => {
    const rect = track.getBoundingClientRect();
    return rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) * duration : 0;
  };
  const scrub = (state: StudioState, position: number) => {
    const playheadSec = clamp(position, 0, Math.max(0, state.duration - 0.01));
    store.setState({ isPlaying: false, playheadSec, ...(state.detectedPeaks === null && { peakTimeSec: playheadSec }) });
  };
  const selectPeak = (index: number) => {
    const state = store.getState();
    const peak = studioImpactPeaks(state)[index];
    if (peak) store.setState({ isPlaying: false, selectedPeakIndex: index, playheadSec: peak.peakTimeSec });
  };

  const applyPlacement = (state: StudioState, placement: ReturnType<typeof placeImpactPeak>) => {
    if (placement.status === 'rejected') {
      const messages = {
        limit: 'Three peaks are already set. Remove a peak before adding another.',
        spacing: 'Peaks need at least 1 second between them.',
        position: 'Choose a position within the clip.',
      };
      showEditStatus(messages[placement.reason]);
      updateFromState(state);
      return false;
    }
    const { peaks, index } = placement;
    showEditStatus();
    store.setState({ ...studioPeakEdits(peaks, index), isPlaying: false, playheadSec: peaks[index].peakTimeSec });
    return true;
  };
  const movePeak = (state: StudioState, index: number, position: number) => {
    const peaks = studioImpactPeaks(state);
    const peak = peaks[index];
    const peakTimeSec = clamp(position, 0, Math.max(0, state.duration - 0.01));
    if (!peak || Math.abs(peakTimeSec - peak.peakTimeSec) < 0.0001) {
      updateFromState(state);
      return;
    }
    applyPlacement(state, placeImpactPeak(peaks, { ...peak, peakTimeSec }, state.duration, index));
  };
  const onAddClick = () => {
    const state = store.getState();
    if (state.detectedPeaks === null || state.isAnalyzing || state.duration <= 0) return;
    const peaks = studioImpactPeaks(state);
    const selected = peaks[state.selectedPeakIndex];
    const peakTimeSec = clamp(state.playheadSec, 0, Math.max(0, state.duration - 0.01));
    const point = { peakTimeSec, impactX: selected?.impactX ?? 0.5, impactY: selected?.impactY ?? 0.5,
      motionScore: motionScoreAt(state.motionCurve, peakTimeSec) };
    if (applyPlacement(state, placeImpactPeak(peaks, point, state.duration))) {
      markers[peaks.length].focus({ preventScroll: true });
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const state = store.getState();
    if (state.duration <= 0 || state.isAnalyzing || drag) return;
    const marker = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('button[data-peak]') : null;
    const peakIndex = marker ? Number(marker.dataset.peak) : null;
    const point = timeAt(event.clientX, state.duration);
    const peak = peakIndex === null ? undefined : studioImpactPeaks(state)[peakIndex];

    event.preventDefault();
    (marker ?? scrubber).focus({ preventScroll: true });
    drag = { pointerId: event.pointerId, peakIndex, offsetSec: peak ? peak.peakTimeSec - point : 0,
      video: state.video, originalPeaks: state.impactPeaks };
    track.dataset.scrubbing = 'true';
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable in synthetic test environments.
    }
    if (peakIndex === null) scrub(state, point);
    else selectPeak(peakIndex);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const state = store.getState();
    const point = timeAt(event.clientX, state.duration);
    if (drag.video !== state.video) return;
    if (drag.peakIndex === null) scrub(state, point);
    else if (drag.originalPeaks === state.impactPeaks) {
      drag.draftTimeSec = clamp(point + drag.offsetSec, 0, Math.max(0, state.duration - 0.01));
      markers[drag.peakIndex].style.left = markerPosition(drag.draftTimeSec, state.duration);
    }
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (drag?.pointerId !== event.pointerId) return;
    const finished = drag;
    drag = null;
    delete track.dataset.scrubbing;
    try {
      if (track.hasPointerCapture(event.pointerId)) {
        track.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors when pointer already left capture.
    }
    if (finished.peakIndex === null) return;
    const state = store.getState();
    if (event.type === 'pointerup' && finished.draftTimeSec !== undefined
      && finished.video === state.video && finished.originalPeaks === state.impactPeaks) {
      movePeak(state, finished.peakIndex, timeAt(event.clientX, state.duration) + finished.offsetSec);
    } else {
      updateFromState(state);
    }
  };

  const onTrackKeyDown = (event: KeyboardEvent) => {
    const state = store.getState();
    if (state.duration <= 0 || state.isAnalyzing) return;

    const maxTime = Math.max(0, state.duration - 0.01);
    let nextSec: number | null = null;

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const step = event.shiftKey ? 0.1 : 0.02;
      const delta = event.key === 'ArrowRight' ? step : -step;
      const position = state.detectedPeaks === null ? state.peakTimeSec : state.playheadSec;
      nextSec = clamp(position + delta, 0, maxTime);
    } else if (event.key === 'Home') {
      nextSec = 0;
    } else if (event.key === 'End') {
      nextSec = maxTime;
    }

    if (nextSec === null) return;
    event.preventDefault();

    scrub(state, nextSec);
  };

  const removePeak = (index: number) => {
    const state = store.getState();
    const current = studioImpactPeaks(state);
    const peaks = removeImpactPeak(current, index);
    if (peaks === current) return;
    const next = Math.max(0, Math.min(index, peaks.length - 1));
    showEditStatus();
    store.setState({ ...studioPeakEdits(peaks, next), isPlaying: false, playheadSec: peaks[next]?.peakTimeSec ?? state.playheadSec });
    (peaks.length ? markers[next] : scrubber).focus({ preventScroll: true });
  };
  const onRemoveClick = () => removePeak(store.getState().selectedPeakIndex);

  for (const [index, marker] of markers.entries()) {
    marker.addEventListener('click', () => selectPeak(index));
    marker.addEventListener('keydown', (event) => {
      const state = store.getState();
      const time = studioImpactPeaks(state)[index]?.peakTimeSec;
      if (time === undefined || state.isAnalyzing) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        removePeak(index);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = (event.shiftKey ? 0.1 : 0.02) * (event.key === 'ArrowRight' ? 1 : -1);
        movePeak(state, index, time + step);
      }
    });
  }

  const onResetClick = () => {
    const state = store.getState();
    if (!Number.isFinite(state.duration) || state.duration <= 0) return;
    showEditStatus();
    if (state.detectedPeaks) {
      store.setState({ ...studioPeakEdits(state.detectedPeaks, 0), isPlaying: false,
        playheadSec: state.detectedPeaks[0]?.peakTimeSec ?? 0 });
      return;
    }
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
  scrubber.addEventListener('keydown', onTrackKeyDown);
  resetBtn.addEventListener('click', onResetClick);
  addBtn.addEventListener('click', onAddClick);
  removeBtn.addEventListener('click', onRemoveClick);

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
    scrubber.removeEventListener('keydown', onTrackKeyDown);
    resetBtn.removeEventListener('click', onResetClick);
    addBtn.removeEventListener('click', onAddClick);
    removeBtn.removeEventListener('click', onRemoveClick);
    dock.remove();
  }

  return {
    extractThumbnails,
    destroy,
  };
}
