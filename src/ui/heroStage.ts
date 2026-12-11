import {
  cinemaFoleyLead,
  createCinemaTiming,
  previewCinemaImpact,
  renderCinemaTimelineFrame,
  resetCinemaFreeze,
  sampleCinemaTiming,
  scheduleCinemaFoley,
  sourceTimeToCinemaPosition,
  type CinemaTiming,
} from '../utils/breakframeEngine';
import {
  buildActiveRenderConfig,
  formatTimecode,
  getActiveVariant,
  STYLE_LABELS,
  studioImpactPeaks,
  studioPeakEdits,
  type StudioState,
  type StudioStore,
  type StudioVariant,
} from './state';

export interface HeroStageHandle {
  replayImpact: () => void;
  playFromStart: () => void;
  togglePlay: () => void;
  renderCurrentFrame: () => void;
  destroy: () => void;
}

const CANVAS_WIDTH = 720;
const CANVAS_HEIGHT = 1280;
const REPLAY_LEAD_SEC = 0.85;
const HOLD_COMPARE_THRESHOLD_MS = 200;
const RETICLE_MIN = 0.06;
const RETICLE_MAX = 0.94;
const SVG_NS = 'http://www.w3.org/2000/svg';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function createSvgIcon(paths: readonly string[], fill = false): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.flexShrink = '0';

  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    if (fill) {
      path.setAttribute('fill', 'currentColor');
    } else {
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.5');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
  }
  return svg;
}

function createPhoneSignalIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 16 12');
  svg.setAttribute('aria-hidden', 'true');

  const bars: readonly { x: string; y: string; h: string }[] = [
    { x: '1', y: '8', h: '3' },
    { x: '5', y: '6', h: '5' },
    { x: '9', y: '3.5', h: '7.5' },
    { x: '13', y: '1', h: '10' },
  ];

  for (const bar of bars) {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', bar.x);
    rect.setAttribute('y', bar.y);
    rect.setAttribute('width', '2.2');
    rect.setAttribute('height', bar.h);
    rect.setAttribute('rx', '0.8');
    rect.setAttribute('fill', 'currentColor');
    svg.append(rect);
  }
  return svg;
}

function createPhoneBatteryIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 22 12');
  svg.setAttribute('aria-hidden', 'true');

  const body = document.createElementNS(SVG_NS, 'rect');
  body.setAttribute('x', '0.75');
  body.setAttribute('y', '1.25');
  body.setAttribute('width', '18');
  body.setAttribute('height', '9.5');
  body.setAttribute('rx', '2.4');
  body.setAttribute('fill', 'none');
  body.setAttribute('stroke', 'currentColor');
  body.setAttribute('stroke-width', '1.2');
  body.setAttribute('opacity', '0.55');

  const charge = document.createElementNS(SVG_NS, 'rect');
  charge.setAttribute('x', '2.5');
  charge.setAttribute('y', '3');
  charge.setAttribute('width', '13.5');
  charge.setAttribute('height', '6');
  charge.setAttribute('rx', '1.2');
  charge.setAttribute('fill', 'currentColor');

  const terminal = document.createElementNS(SVG_NS, 'rect');
  terminal.setAttribute('x', '19.75');
  terminal.setAttribute('y', '4');
  terminal.setAttribute('width', '1.5');
  terminal.setAttribute('height', '4');
  terminal.setAttribute('rx', '0.75');
  terminal.setAttribute('fill', 'currentColor');
  terminal.setAttribute('opacity', '0.55');

  svg.append(body, charge, terminal);
  return svg;
}

const PLAY_ICON_PATHS = ['M4.5 3.25L12.75 8L4.5 12.75Z'];
const PAUSE_ICON_PATHS = ['M4 3.25H6.75V12.75H4Z', 'M9.25 3.25H12V12.75H9.25Z'];
const REPLAY_ICON_PATHS = [
  'M3.25 7.75A4.75 4.75 0 1 1 4.65 11.1',
  'M3.25 3.75V7.75H7.25',
];
const VOLUME_ON_ICON_PATHS = [
  'M3 6.25H5.5L9 3.5V12.5L5.5 9.75H3Z',
  'M11.4 5.5A3.5 3.5 0 0 1 11.4 10.5',
  'M13.2 3.8A5.8 5.8 0 0 1 13.2 12.2',
];
const VOLUME_OFF_ICON_PATHS = [
  'M3 6.25H5.5L9 3.5V12.5L5.5 9.75H3Z',
  'M11.5 5.75L14.5 10.25M14.5 5.75L11.5 10.25',
];
const COMPARE_ICON_PATHS = [
  'M8 2.25V13.75',
  'M5.75 4.25H3.25V11.75H5.75',
  'M10.25 4.25H12.75V11.75H10.25',
];
const SAFE_GUIDES_ICON_PATHS = [
  'M2.75 5.5V2.75H5.5M10.5 2.75H13.25V5.5M13.25 10.5V13.25H10.5M5.5 13.25H2.75V10.5',
];

function getSourceDuration(state: StudioState): number {
  if (Number.isFinite(state.duration) && state.duration > 0) return state.duration;
  const videoDuration = state.video?.duration ?? 0;
  return Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : 0;
}

function emptyTiming(): CinemaTiming {
  return {
    sourceDuration: 0,
    sourceImpactSec: 0,
    buildStartSec: 0,
    impactSec: 0,
    releaseSec: 0,
    releaseEndSec: 0,
    duration: 0,
    impacts: [],
    primary: null,
  };
}

function selectedCinemaImpact(state: StudioState, timing: CinemaTiming) {
  return timing.impacts.find((impact) => impact.peakIndex === state.selectedPeakIndex) ?? timing.primary;
}

function drawCroppedRawFrame(ctx: CanvasRenderingContext2D, video: HTMLVideoElement): void {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) return;

  const cropWidth = Math.min(vw, (vh * CANVAS_WIDTH) / CANVAS_HEIGHT);
  const cropHeight = (cropWidth * CANVAS_HEIGHT) / CANVAS_WIDTH;
  ctx.drawImage(
    video,
    (vw - cropWidth) / 2,
    (vh - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    CANVAS_WIDTH,
    CANVAS_HEIGHT,
  );
}

function getRequired2dContext(
  canvas: HTMLCanvasElement,
  errorMessage: string,
): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error(errorMessage);
  }
  return ctx;
}

function renderFieldsChanged(a: StudioVariant, b: StudioVariant): boolean {
  return (
    a.stylePreset !== b.stylePreset ||
    a.freezeOffsetSec !== b.freezeOffsetSec ||
    a.copy.finalSfx !== b.copy.finalSfx ||
    a.label !== b.label ||
    a.index !== b.index
  );
}

export function mountHeroStage(
  container: HTMLElement,
  store: StudioStore,
): HeroStageHandle {
  const stage = document.createElement('section');
  stage.className = 'hero-stage';
  stage.setAttribute('aria-label', 'Hero Cinema Monitor');

  const deviceShell = document.createElement('div');
  deviceShell.className = 'hero-device-shell';

  const monitorFrame = document.createElement('div');
  monitorFrame.className = 'hero-monitor-frame';

  const displayCanvas = document.createElement('canvas');
  displayCanvas.className = 'hero-canvas';
  displayCanvas.width = CANVAS_WIDTH;
  displayCanvas.height = CANVAS_HEIGHT;

  const displayCtx = getRequired2dContext(
    displayCanvas,
    'Could not create display 2D context for Hero Stage.',
  );

  const gradedCanvas = document.createElement('canvas');
  gradedCanvas.width = CANVAS_WIDTH;
  gradedCanvas.height = CANVAS_HEIGHT;
  const gradedCtx = getRequired2dContext(
    gradedCanvas,
    'Could not create offscreen graded 2D context.',
  );

  const rawCanvas = document.createElement('canvas');
  rawCanvas.width = CANVAS_WIDTH;
  rawCanvas.height = CANVAS_HEIGHT;
  const rawCtx = getRequired2dContext(
    rawCanvas,
    'Could not create offscreen raw 2D context.',
  );

  // Realistic iPhone Pro status bar + Dynamic Island chrome
  const phoneChromeTop = document.createElement('div');
  phoneChromeTop.className = 'phone-chrome-top';
  phoneChromeTop.setAttribute('aria-hidden', 'true');

  const phoneClock = document.createElement('span');
  phoneClock.className = 'phone-clock';
  phoneClock.textContent = '9:41';

  const phoneDynamicIsland = document.createElement('div');
  phoneDynamicIsland.className = 'phone-dynamic-island';

  const phoneStatusIcons = document.createElement('div');
  phoneStatusIcons.className = 'phone-status-icons';
  phoneStatusIcons.append(createPhoneSignalIcon(), createPhoneBatteryIcon());

  phoneChromeTop.append(phoneClock, phoneDynamicIsland, phoneStatusIcons);

  // Clean matte-overlay social-feed framing preview
  const phoneFeedOverlay = document.createElement('div');
  phoneFeedOverlay.className = 'phone-feed-overlay';
  phoneFeedOverlay.setAttribute('aria-hidden', 'true');
  phoneFeedOverlay.hidden = true;

  const phoneFeedActions = document.createElement('div');
  phoneFeedActions.className = 'phone-feed-actions';
  for (let i = 0; i < 3; i += 1) {
    const dot = document.createElement('span');
    dot.className = 'phone-feed-dot';
    phoneFeedActions.append(dot);
  }

  const phoneFeedMeta = document.createElement('div');
  phoneFeedMeta.className = 'phone-feed-meta';

  const phoneFeedHandle = document.createElement('span');
  phoneFeedHandle.className = 'phone-feed-handle';
  phoneFeedHandle.textContent = '@breakframe';

  const phoneFeedSubtitle = document.createElement('span');
  phoneFeedSubtitle.className = 'phone-feed-subtitle';
  phoneFeedSubtitle.textContent = '9:16 Feed Preview';

  phoneFeedMeta.append(phoneFeedHandle, phoneFeedSubtitle);
  phoneFeedOverlay.append(phoneFeedActions, phoneFeedMeta);

  // Top HUD badges
  const hudTop = document.createElement('div');
  hudTop.className = 'hero-hud-top';

  const variantBadge = document.createElement('span');
  variantBadge.className = 'hero-badge';

  const timingBadge = document.createElement('span');
  timingBadge.className = 'hero-badge';

  hudTop.append(variantBadge, timingBadge);

  // Split-screen comparison labels & draggable divider
  const splitLabels = document.createElement('div');
  splitLabels.className = 'hero-split-labels';
  splitLabels.hidden = true;

  const rawTag = document.createElement('span');
  rawTag.className = 'hero-split-tag';
  rawTag.textContent = 'RAW';

  const gradedTag = document.createElement('span');
  gradedTag.className = 'hero-split-tag';
  gradedTag.textContent = 'GRADED';

  splitLabels.append(rawTag, gradedTag);

  const splitLine = document.createElement('div');
  splitLine.className = 'hero-split-line';
  splitLine.hidden = true;
  splitLine.setAttribute('role', 'slider');
  splitLine.tabIndex = 0;
  splitLine.setAttribute('aria-label', 'Before and after split position');
  splitLine.setAttribute('aria-valuemin', '0');
  splitLine.setAttribute('aria-valuemax', '100');

  const splitHandle = document.createElement('div');
  splitHandle.className = 'hero-split-handle';
  splitHandle.setAttribute('aria-hidden', 'true');
  splitHandle.textContent = '||';
  splitLine.append(splitHandle);

  // Interactive subject impact reticle
  const reticle = document.createElement('div');
  reticle.className = 'hero-reticle';
  reticle.setAttribute('role', 'slider');
  reticle.tabIndex = 0;
  reticle.setAttribute('aria-label', 'Subject impact reticle');

  const reticleRing = document.createElement('div');
  reticleRing.className = 'hero-reticle-ring';

  const reticleCrossH = document.createElement('div');
  reticleCrossH.className = 'hero-reticle-cross-h';

  const reticleCrossV = document.createElement('div');
  reticleCrossV.className = 'hero-reticle-cross-v';

  const reticleCoords = document.createElement('div');
  reticleCoords.className = 'hero-reticle-coords';
  reticleCoords.textContent = '0.50, 0.50';

  reticle.append(reticleRing, reticleCrossH, reticleCrossV, reticleCoords);

  const phoneHomeIndicator = document.createElement('div');
  phoneHomeIndicator.className = 'phone-home-indicator';
  phoneHomeIndicator.setAttribute('aria-hidden', 'true');

  monitorFrame.append(
    displayCanvas,
    phoneFeedOverlay,
    hudTop,
    phoneChromeTop,
    splitLabels,
    splitLine,
    reticle,
    phoneHomeIndicator,
  );
  deviceShell.append(monitorFrame);

  // Floating glass transport pill
  const transportPill = document.createElement('div');
  transportPill.className = 'hero-transport-pill';
  transportPill.setAttribute('role', 'toolbar');
  transportPill.setAttribute('aria-label', 'Preview transport');

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'transport-btn';
  playBtn.title = 'Play / Pause (Space)';

  const replayBtn = document.createElement('button');
  replayBtn.type = 'button';
  replayBtn.className = 'transport-btn';
  replayBtn.title = 'Replay Impact (R)';
  replayBtn.setAttribute('aria-label', 'Replay Impact');
  replayBtn.append(
    createSvgIcon(REPLAY_ICON_PATHS),
    document.createTextNode('Replay'),
  );

  const divider = document.createElement('span');
  divider.className = 'transport-divider';
  divider.setAttribute('aria-hidden', 'true');

  const muteBtn = document.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'transport-btn';
  muteBtn.title = 'Toggle Audio (M)';

  const compareBtn = document.createElement('button');
  compareBtn.type = 'button';
  compareBtn.className = 'transport-btn transport-btn-accent';
  compareBtn.title = 'Hold to Compare';
  compareBtn.setAttribute('aria-label', 'Hold to Compare');
  compareBtn.append(
    createSvgIcon(COMPARE_ICON_PATHS),
    document.createTextNode('Compare'),
  );

  const safeGuidesBtn = document.createElement('button');
  safeGuidesBtn.type = 'button';
  safeGuidesBtn.className = 'transport-btn transport-btn-accent transport-btn-guide';
  safeGuidesBtn.title = 'Toggle Safe Guides';
  safeGuidesBtn.append(
    createSvgIcon(SAFE_GUIDES_ICON_PATHS),
    document.createTextNode('Safe Guides'),
  );

  transportPill.append(
    playBtn,
    replayBtn,
    divider,
    muteBtn,
    compareBtn,
    safeGuidesBtn,
  );

  stage.append(deviceShell, transportPill);
  container.append(stage);

  // Playback & interaction state
  let destroyed = false;
  let rafId = 0;
  let lastNow = 0;
  let timelinePos = 0;
  let hasPlayedOnce = false;
  let holdingVideo = false;
  let playPending = false;
  let isInternalPlayheadUpdate = false;
  let expectedPausedSourceTime = 0;
  let hasRawFrame = false;
  let hasGradedFrame = false;
  let needsFreezeResetAfterSeek = false;
  let attachedVideo: HTMLVideoElement | null = null;

  // Web Audio foley preview state
  let audioCtx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  const scheduledFoley = new Set<number>();

  // Pointer drag states
  let splitDragPointerId: number | null = null;
  let reticleDragPointerId: number | null = null;

  // Hold-to-compare vs click-to-toggle state
  let comparePointerId: number | null = null;
  let compareDownAt = 0;
  let compareWasActiveOnDown = false;
  let suppressNextCompareClick = false;

  function computeTiming(state: StudioState): CinemaTiming {
    const duration = getSourceDuration(state);
    if (!state.video || duration <= 0) return emptyTiming();
    return createCinemaTiming(duration, buildActiveRenderConfig(state));
  }

  function clearCanvas(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = '#050509';
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  }

  function ensureAudioContext(resumeOnInteraction: boolean): AudioContext | null {
    if (typeof AudioContext === 'undefined') return null;
    if (!audioCtx) {
      audioCtx = new AudioContext();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = store.getState().isMuted ? 0 : 1;
      masterGain.connect(audioCtx.destination);
    }
    if (resumeOnInteraction && audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }
    return audioCtx;
  }

  function silenceFoley(): void {
    scheduledFoley.clear();
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(0, now);
    if (!store.getState().isMuted) {
      masterGain.gain.setValueAtTime(1, now + 0.015);
    }
  }

  function schedulePreviewFoley(timing: CinemaTiming): void {
    const state = store.getState();
    if (state.isMuted || !state.isPlaying) return;
    const context = ensureAudioContext(false);
    if (!context || !masterGain || context.state !== 'running') return;

    for (const impact of timing.impacts) {
      const lead = cinemaFoleyLead(impact.primary);
      if (scheduledFoley.has(impact.peakIndex) || timelinePos < Math.max(0, impact.impactSec - lead)
        || timelinePos > impact.impactSec + 0.05) continue;
      scheduleCinemaFoley(context, masterGain, impact.impactSec, timelinePos, impact.primary);
      scheduledFoley.add(impact.peakIndex);
    }
  }

  function seekVideoPaused(video: HTMLVideoElement, targetSec: number): void {
    const duration = getSourceDuration(store.getState());
    const maxSec = duration > 0 ? Math.max(0, duration - 0.001) : 0;
    const clamped = clamp(targetSec, 0, maxSec);
    expectedPausedSourceTime = clamped;

    if (Math.abs(video.currentTime - clamped) > 0.0001) {
      needsFreezeResetAfterSeek = true;
      try {
        video.currentTime = clamped;
      } catch {
        // Ignore seek errors while media is initializing.
      }
    }
  }

  function seekTimelinePosition(video: HTMLVideoElement, timing: CinemaTiming, position: number): void {
    timelinePos = clamp(position, 0, timing.duration);
    const sample = sampleCinemaTiming(timing, timelinePos);
    seekVideoPaused(video, sample.sourceTime + (sample.rate === 0 ? 0.00005 : 0));
    renderCurrentFrame();
  }

  function updateHudBadges(state: StudioState, timing: CinemaTiming): void {
    const hasVideo = Boolean(state.video) && timing.duration > 0;
    hudTop.hidden = !hasVideo || state.isComparingRaw;
    if (!hasVideo) return;

    const variant = getActiveVariant(state);
    const nextVariantLabel = state.lookPreview ? STYLE_LABELS[state.lookPreview.stylePreset].toUpperCase()
      : `${variant.id} · ${variant.label.toUpperCase()}`;
    if (variantBadge.textContent !== nextVariantLabel) {
      variantBadge.textContent = nextVariantLabel;
    }

    const sampled = sampleCinemaTiming(timing, clamp(timelinePos, 0, timing.duration));
    const speedLabel = sampled.rate === 0 ? 'HOLD' : `${sampled.rate.toFixed(2)}x`;
    const nextTimingLabel = `${formatTimecode(sampled.sourceTime)} · ${speedLabel}`;
    if (timingBadge.textContent !== nextTimingLabel) {
      timingBadge.textContent = nextTimingLabel;
    }
  }

  function updateControlsFromState(state: StudioState): void {
    const hasVideo = Boolean(state.video);

    playBtn.disabled = !hasVideo;
    replayBtn.disabled = !hasVideo;
    muteBtn.disabled = !hasVideo;
    compareBtn.disabled = !hasVideo;
    safeGuidesBtn.disabled = !hasVideo;

    playBtn.setAttribute('aria-pressed', state.isPlaying ? 'true' : 'false');
    playBtn.replaceChildren(
      createSvgIcon(state.isPlaying ? PAUSE_ICON_PATHS : PLAY_ICON_PATHS, true),
      document.createTextNode(state.isPlaying ? 'Pause' : 'Play'),
    );

    muteBtn.setAttribute('aria-pressed', state.isMuted ? 'false' : 'true');
    muteBtn.setAttribute('aria-label', state.isMuted ? 'Unmute audio' : 'Mute audio');
    muteBtn.replaceChildren(
      createSvgIcon(state.isMuted ? VOLUME_OFF_ICON_PATHS : VOLUME_ON_ICON_PATHS),
      document.createTextNode(state.isMuted ? 'Muted' : 'Sound'),
    );

    compareBtn.setAttribute('aria-pressed', state.isComparingRaw ? 'true' : 'false');
    safeGuidesBtn.setAttribute('aria-pressed', state.showSafeZones ? 'true' : 'false');

    // Phone feed framing overlay
    phoneFeedOverlay.hidden = !state.showPhoneFeedOverlay;

    // Split comparison overlay
    const showSplit = hasVideo && state.isComparingRaw;
    splitLabels.hidden = !showSplit;
    splitLine.hidden = !showSplit;
    const splitPct = clamp(state.compareSplit, 0, 1) * 100;
    splitLine.style.left = `${splitPct.toFixed(3)}%`;
    splitLine.setAttribute('aria-valuenow', String(Math.round(splitPct)));

    // Reticle overlay
    const peaks = studioImpactPeaks(state);
    const selected = peaks[state.selectedPeakIndex] ?? peaks[0];
    reticle.hidden = !hasVideo || !selected;
    const xNorm = clamp(selected?.impactX ?? 0.5, RETICLE_MIN, RETICLE_MAX);
    const yNorm = clamp(selected?.impactY ?? 0.5, RETICLE_MIN, RETICLE_MAX);
    reticle.style.left = `${(xNorm * 100).toFixed(2)}%`;
    reticle.style.top = `${(yNorm * 100).toFixed(2)}%`;
    reticle.setAttribute('aria-valuetext', `${xNorm.toFixed(2)}, ${yNorm.toFixed(2)}`);
    reticleCoords.textContent = `${xNorm.toFixed(2)}, ${yNorm.toFixed(2)}`;
  }

  function compositeDisplayCanvas(state: StudioState): void {
    if (!state.isComparingRaw) {
      displayCtx.drawImage(gradedCanvas, 0, 0);
      return;
    }

    const splitX = Math.round(CANVAS_WIDTH * clamp(state.compareSplit, 0, 1));
    clearCanvas(displayCtx);
    if (splitX > 0 && hasRawFrame) {
      displayCtx.drawImage(rawCanvas, 0, 0, splitX, CANVAS_HEIGHT, 0, 0, splitX, CANVAS_HEIGHT);
    }
    if (splitX < CANVAS_WIDTH && hasGradedFrame) {
      const rightWidth = CANVAS_WIDTH - splitX;
      displayCtx.drawImage(
        gradedCanvas,
        splitX,
        0,
        rightWidth,
        CANVAS_HEIGHT,
        splitX,
        0,
        rightWidth,
        CANVAS_HEIGHT,
      );
    }
  }

  function renderCurrentFrame(): void {
    if (destroyed) return;
    const state = store.getState();
    const video = state.video;
    const timing = computeTiming(state);

    if (!video || timing.duration <= 0) {
      updateHudBadges(state, timing);
      clearCanvas(gradedCtx);
      clearCanvas(rawCtx);
      clearCanvas(displayCtx);
      hasRawFrame = false;
      hasGradedFrame = false;
      return;
    }

    const config = buildActiveRenderConfig(state);
    const position = clamp(timelinePos, 0, timing.duration);
    if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
      if (needsFreezeResetAfterSeek) {
        needsFreezeResetAfterSeek = false;
        resetCinemaFreeze(gradedCtx);
      }
      drawCroppedRawFrame(rawCtx, video);
      renderCinemaTimelineFrame(gradedCtx, video, config, timing, position);
      hasRawFrame = true;
      hasGradedFrame = true;
      updateHudBadges(state, timing);
    } else if (video.seeking) {
      timingBadge.textContent = 'Seeking…';
    }

    compositeDisplayCanvas(state);
  }

  function stopPlaybackLoop(): void {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastNow = 0;
    holdingVideo = false;
  }

  function syncVideoDuringPlayback(
    video: HTMLVideoElement,
    timing: CinemaTiming,
    pos: number,
  ): void {
    const { sourceTime, rate } = sampleCinemaTiming(timing, pos);

    if (rate === 0) {
      if (!holdingVideo) {
        video.pause();
        seekVideoPaused(video, sourceTime + 0.00005);
        holdingVideo = true;
      }
      return;
    }

    if (sourceTime >= timing.sourceDuration || video.ended) {
      video.pause();
      return;
    }

    holdingVideo = false;
    const drift = sourceTime - video.currentTime;
    if (!video.seeking && Math.abs(drift) > 0.14) {
      try {
        video.currentTime = sourceTime;
      } catch {
        // Ignore seek failures.
      }
    }

    const correction = clamp(drift * 0.35, -0.04, 0.04);
    const targetRate = clamp(rate + correction, 0.35, 1.05);
    if (Math.abs(video.playbackRate - targetRate) > 0.008) {
      video.playbackRate = targetRate;
    }

    if (video.paused && !playPending) {
      playPending = true;
      const state = store.getState();
      video.muted = state.isMuted || state.impactPeaks !== null;
      void video
        .play()
        .catch((error: unknown) => {
          if (!video.muted) {
            // Sound was refused without a user gesture: keep playing muted and say so.
            video.muted = true;
            const refused = error instanceof DOMException && error.name === 'NotAllowedError';
            if (refused && !store.getState().isMuted) store.setState({ isMuted: true });
            return video.play().catch(() => undefined);
          }
          return undefined;
        })
        .finally(() => {
          playPending = false;
        });
    }
  }

  function tickPlayback(now: number): void {
    if (destroyed) return;
    const state = store.getState();
    const video = state.video;
    if (!state.isPlaying || !video) {
      rafId = 0;
      return;
    }

    const timing = computeTiming(state);
    if (timing.duration <= 0) {
      rafId = 0;
      return;
    }

    if (lastNow === 0) {
      lastNow = now;
    }
    const dt = clamp((now - lastNow) / 1000, 0, 0.1);
    lastNow = now;

    timelinePos += dt;
    if (timelinePos >= timing.duration) {
      timelinePos = 0;
      scheduledFoley.clear();
      holdingVideo = false;
      needsFreezeResetAfterSeek = true;
      try {
        video.currentTime = 0;
      } catch {
        // Ignore seek failures.
      }
    }

    schedulePreviewFoley(timing);

    syncVideoDuringPlayback(video, timing, timelinePos);

    const { sourceTime } = sampleCinemaTiming(timing, timelinePos);
    if (Math.abs(sourceTime - state.playheadSec) > 0.001) {
      isInternalPlayheadUpdate = true;
      try {
        store.setState({ playheadSec: sourceTime });
      } finally {
        isInternalPlayheadUpdate = false;
      }
    }

    renderCurrentFrame();

    if (store.getState().isPlaying && !destroyed) {
      rafId = requestAnimationFrame(tickPlayback);
    } else {
      rafId = 0;
    }
  }

  function startPlaybackLoop(): void {
    if (destroyed || rafId !== 0) return;
    lastNow = 0;
    rafId = requestAnimationFrame(tickPlayback);
  }

  function onAttachedVideoSeeked(): void {
    if (destroyed || !attachedVideo) return;
    const state = store.getState();
    if (state.video !== attachedVideo) return;

    if (state.isPlaying) {
      const sample = sampleCinemaTiming(computeTiming(state), timelinePos);
      if (holdingVideo && Math.abs(attachedVideo.currentTime - sample.sourceTime) < 0.008) {
        needsFreezeResetAfterSeek = true;
        renderCurrentFrame();
      }
      return;
    }

    if (
      !hasGradedFrame ||
      Math.abs(attachedVideo.currentTime - expectedPausedSourceTime) < 0.08
    ) {
      renderCurrentFrame();
    }
  }

  function onAttachedVideoLoaded(): void {
    if (destroyed || !attachedVideo) return;
    const state = store.getState();
    if (state.video !== attachedVideo || state.isPlaying) return;
    if (!hasGradedFrame) {
      renderCurrentFrame();
    }
  }

  function attachVideoListeners(video: HTMLVideoElement | null): void {
    if (attachedVideo === video) return;
    if (attachedVideo) {
      attachedVideo.removeEventListener('seeked', onAttachedVideoSeeked);
      attachedVideo.removeEventListener('loadeddata', onAttachedVideoLoaded);
    }
    attachedVideo = video;
    if (attachedVideo) {
      attachedVideo.addEventListener('seeked', onAttachedVideoSeeked);
      attachedVideo.addEventListener('loadeddata', onAttachedVideoLoaded);
    }
  }

  /**
   * Starts audio for an unmuted preview. Browsers keep an AudioContext
   * suspended without a user gesture; if it is still suspended shortly after
   * asking, show the preview as muted instead of claiming sound is on.
   */
  function startAudio(): void {
    if (store.getState().isMuted) return;
    const context = ensureAudioContext(true);
    if (!context || context.state === 'running') return;
    window.setTimeout(() => {
      if (destroyed || !audioCtx || audioCtx.state === 'running') return;
      if (!store.getState().isMuted) store.setState({ isMuted: true });
    }, 600);
  }

  function replayImpact(): void {
    startFrom('impact');
  }

  /** Plays the active cut from the very beginning of the clip, with sound. */
  function playFromStart(): void {
    startFrom('start');
  }

  function startFrom(origin: 'impact' | 'start'): void {
    const state = store.getState();
    if (!state.video) return;

    startAudio();
    silenceFoley();

    const timing = computeTiming(state);
    if (timing.duration <= 0) return;

    timelinePos = origin === 'start' || state.impactPeaks !== null
      ? 0 : Math.max(0, timing.impactSec - REPLAY_LEAD_SEC);
    hasPlayedOnce = true;
    scheduledFoley.clear();
    holdingVideo = false;
    lastNow = 0;

    const startSourceTime = sampleCinemaTiming(timing, timelinePos).sourceTime;
    try {
      state.video.currentTime = startSourceTime;
    } catch {
      // Ignore seek errors.
    }

    isInternalPlayheadUpdate = true;
    try {
      store.setState({
        playheadSec: startSourceTime,
        isPlaying: true,
      });
    } finally {
      isInternalPlayheadUpdate = false;
    }

    schedulePreviewFoley(timing);
    startPlaybackLoop();
  }

  function togglePlay(): void {
    const state = store.getState();
    if (!state.video) return;
    if (!state.isPlaying) startAudio();
    store.setState({ isPlaying: !state.isPlaying });
  }

  function triggerDeviceEnter(): void {
    delete deviceShell.dataset.entering;
    void deviceShell.offsetWidth;
    deviceShell.dataset.entering = 'true';
  }

  // Transport button handlers
  playBtn.addEventListener('click', togglePlay);
  replayBtn.addEventListener('click', replayImpact);

  const onMuteClick = () => {
    const state = store.getState();
    if (!state.video) return;
    const nextMuted = !state.isMuted;
    if (!nextMuted) {
      ensureAudioContext(true);
    } else {
      silenceFoley();
    }
    store.setState({ isMuted: nextMuted });
  };

  const onSafeGuidesClick = () => {
    const state = store.getState();
    if (!state.video) return;
    store.setState({ showSafeZones: !state.showSafeZones });
  };

  muteBtn.addEventListener('click', onMuteClick);
  safeGuidesBtn.addEventListener('click', onSafeGuidesClick);

  // Compare button: click-to-toggle + hold-to-compare (> 200ms)
  const onComparePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || compareBtn.disabled) return;
    comparePointerId = event.pointerId;
    compareDownAt = performance.now();
    compareWasActiveOnDown = store.getState().isComparingRaw;
    suppressNextCompareClick = true;

    try {
      compareBtn.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture errors.
    }

    if (!compareWasActiveOnDown) {
      store.setState({ isComparingRaw: true });
    }
  };

  const onComparePointerUp = (event: PointerEvent) => {
    if (comparePointerId !== event.pointerId) return;
    comparePointerId = null;

    try {
      if (compareBtn.hasPointerCapture(event.pointerId)) {
        compareBtn.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors.
    }

    const heldMs = performance.now() - compareDownAt;
    if (heldMs > HOLD_COMPARE_THRESHOLD_MS) {
      store.setState({ isComparingRaw: false });
    } else {
      store.setState({ isComparingRaw: !compareWasActiveOnDown });
    }
  };

  const onComparePointerCancel = (event: PointerEvent) => {
    if (comparePointerId !== event.pointerId) return;
    comparePointerId = null;
    suppressNextCompareClick = false;
    store.setState({ isComparingRaw: compareWasActiveOnDown });
  };

  const onCompareClick = () => {
    if (suppressNextCompareClick) {
      suppressNextCompareClick = false;
      return;
    }
    const state = store.getState();
    if (!state.video) return;
    store.setState({ isComparingRaw: !state.isComparingRaw });
  };

  compareBtn.addEventListener('pointerdown', onComparePointerDown);
  compareBtn.addEventListener('pointerup', onComparePointerUp);
  compareBtn.addEventListener('pointercancel', onComparePointerCancel);
  compareBtn.addEventListener('click', onCompareClick);

  // Split-screen line drag
  function updateSplitFromClientX(clientX: number): void {
    const rect = monitorFrame.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    store.setState({ compareSplit: ratio });
  }

  const onSplitPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || splitLine.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    splitDragPointerId = event.pointerId;
    try {
      splitLine.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture errors.
    }
    updateSplitFromClientX(event.clientX);
  };

  const onSplitPointerMove = (event: PointerEvent) => {
    if (splitDragPointerId !== event.pointerId) return;
    updateSplitFromClientX(event.clientX);
  };

  const onSplitPointerEnd = (event: PointerEvent) => {
    if (splitDragPointerId !== event.pointerId) return;
    splitDragPointerId = null;
    try {
      if (splitLine.hasPointerCapture(event.pointerId)) {
        splitLine.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors.
    }
  };

  const onSplitKeyDown = (event: KeyboardEvent) => {
    if (splitLine.hidden) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 0.1 : 0.02;
    const delta = event.key === 'ArrowRight' ? step : -step;
    store.setState({ compareSplit: clamp(store.getState().compareSplit + delta, 0, 1) });
  };

  splitLine.addEventListener('pointerdown', onSplitPointerDown);
  splitLine.addEventListener('pointermove', onSplitPointerMove);
  splitLine.addEventListener('pointerup', onSplitPointerEnd);
  splitLine.addEventListener('pointercancel', onSplitPointerEnd);
  splitLine.addEventListener('keydown', onSplitKeyDown);

  // Subject reticle drag & keyboard nudge
  function positionReticle(impactX: number, impactY: number): void {
    const state = store.getState();
    if (state.detectedPeaks === null) {
      store.setState({ impactX, impactY });
      return;
    }
    const peaks = studioImpactPeaks(state);
    const index = state.selectedPeakIndex;
    if (!peaks[index] || (peaks[index].impactX === impactX && peaks[index].impactY === impactY)) return;
    store.setState(studioPeakEdits(peaks.map((peak, at) => at === index ? { ...peak, impactX, impactY } : peak), index));
  }

  function updateReticleFromClientPos(clientX: number, clientY: number): void {
    const rect = monitorFrame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const impactX = clamp((clientX - rect.left) / rect.width, RETICLE_MIN, RETICLE_MAX);
    const impactY = clamp((clientY - rect.top) / rect.height, RETICLE_MIN, RETICLE_MAX);
    positionReticle(impactX, impactY);
  }

  const onReticlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || reticle.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    reticleDragPointerId = event.pointerId;
    reticle.dataset.dragging = 'true';
    try {
      reticle.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture errors.
    }
    updateReticleFromClientPos(event.clientX, event.clientY);
  };

  const onReticlePointerMove = (event: PointerEvent) => {
    if (reticleDragPointerId !== event.pointerId) return;
    updateReticleFromClientPos(event.clientX, event.clientY);
  };

  const onReticlePointerEnd = (event: PointerEvent) => {
    if (reticleDragPointerId !== event.pointerId) return;
    reticleDragPointerId = null;
    delete reticle.dataset.dragging;
    try {
      if (reticle.hasPointerCapture(event.pointerId)) {
        reticle.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors.
    }
  };

  const onReticleKeyDown = (event: KeyboardEvent) => {
    if (reticle.hidden) return;
    const step = event.shiftKey ? 0.05 : 0.02;
    const state = store.getState();
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;

    event.preventDefault();
    const selected = studioImpactPeaks(state)[state.selectedPeakIndex];
    if (selected) positionReticle(
      clamp(selected.impactX + dx, RETICLE_MIN, RETICLE_MAX),
      clamp(selected.impactY + dy, RETICLE_MIN, RETICLE_MAX),
    );
  };

  reticle.addEventListener('pointerdown', onReticlePointerDown);
  reticle.addEventListener('pointermove', onReticlePointerMove);
  reticle.addEventListener('pointerup', onReticlePointerEnd);
  reticle.addEventListener('pointercancel', onReticlePointerEnd);
  reticle.addEventListener('keydown', onReticleKeyDown);

  // Store subscription
  const unsubscribe = store.subscribe((state, prevState) => {
    if (destroyed) return;

    // Ignore playhead-only notifications triggered by our own rAF loop.
    if (isInternalPlayheadUpdate) return;

    const videoChanged = state.video !== prevState.video;
    const activeVariantChanged = state.activeVariantId !== prevState.activeVariantId;
    const lookChanged = state.lookPreview?.stylePreset !== prevState.lookPreview?.stylePreset;
    const peakChanged = state.peakTimeSec !== prevState.peakTimeSec;
    const peakListChanged = state.impactPeaks !== prevState.impactPeaks;
    const selectionChanged = state.selectedPeakIndex !== prevState.selectedPeakIndex;
    const reticleChanged = state.impactX !== prevState.impactX || state.impactY !== prevState.impactY;
    const paletteChanged = state.brandLook !== prevState.brandLook || state.logoUrl !== prevState.logoUrl;
    const safeZonesChanged = state.showSafeZones !== prevState.showSafeZones;
    const watermarkChanged = state.showWatermark !== prevState.showWatermark;
    const phoneFeedChanged = state.showPhoneFeedOverlay !== prevState.showPhoneFeedOverlay;
    const compareChanged =
      state.isComparingRaw !== prevState.isComparingRaw ||
      state.compareSplit !== prevState.compareSplit;
    const playingChanged = state.isPlaying !== prevState.isPlaying;
    const mutedChanged = state.isMuted !== prevState.isMuted;
    const playheadChanged = state.playheadSec !== prevState.playheadSec;

    let activeVariantRenderChanged = false;
    if (state.variants !== prevState.variants) {
      const nextActive = getActiveVariant(state);
      const prevActive = getActiveVariant(prevState);
      activeVariantRenderChanged = renderFieldsChanged(nextActive, prevActive);
    }

    if (
      !videoChanged &&
      !activeVariantChanged &&
      !lookChanged &&
      !peakChanged &&
      !peakListChanged &&
      !selectionChanged &&
      !reticleChanged &&
      !paletteChanged &&
      !safeZonesChanged &&
      !watermarkChanged &&
      !phoneFeedChanged &&
      !compareChanged &&
      !playingChanged &&
      !mutedChanged &&
      !playheadChanged &&
      !activeVariantRenderChanged
    ) {
      return;
    }

    updateControlsFromState(state);

    if ((videoChanged && state.video) || activeVariantChanged) {
      triggerDeviceEnter();
    }

    if (mutedChanged) {
      if (state.video) {
        state.video.muted = state.isMuted || state.impactPeaks !== null;
      }
      if (state.isMuted) {
        silenceFoley();
      } else if (masterGain && audioCtx) {
        masterGain.gain.setValueAtTime(1, audioCtx.currentTime);
      }
    }

    if (videoChanged) {
      stopPlaybackLoop();
      attachVideoListeners(state.video);
      hasRawFrame = false;
      hasGradedFrame = false;
      hasPlayedOnce = false;
      scheduledFoley.clear();

      if (state.video) {
        state.video.muted = state.isMuted || state.impactPeaks !== null;
        const timing = computeTiming(state);
        const impact = selectedCinemaImpact(state, timing);
        if (!state.isPlaying) {
          state.video.pause();
          seekTimelinePosition(state.video, timing, impact ? previewCinemaImpact(impact) : 0);
        } else {
          renderCurrentFrame();
        }
      } else {
        timelinePos = 0;
        renderCurrentFrame();
      }
    }

    if (!state.video) return;

    const timing = computeTiming(state);

    if (playingChanged) {
      if (state.isPlaying) {
        if (!hasPlayedOnce || timelinePos >= timing.duration - 0.02) {
          timelinePos = 0;
          hasPlayedOnce = true;
          scheduledFoley.clear();
          try {
            state.video.currentTime = 0;
          } catch {
            // Ignore seek failures.
          }
        }
        startPlaybackLoop();
        return;
      } else {
        stopPlaybackLoop();
        state.video.pause();
        silenceFoley();
        if (!playheadChanged && !peakChanged && !peakListChanged && !selectionChanged && !lookChanged) {
          seekTimelinePosition(state.video, timing, timelinePos);
          return;
        }
      }
    }

    if (state.isPlaying) {
      timelinePos = clamp(timelinePos, 0, timing.duration);
      renderCurrentFrame();
      return;
    }

    // Paused state updates
    const impact = selectedCinemaImpact(state, timing);
    const selectedMoment = impact && (peakChanged || selectionChanged || activeVariantChanged || lookChanged
      || (playheadChanged && Math.abs(state.playheadSec - impact.peakTimeSec) < 0.0001));
    if (selectedMoment) {
      seekTimelinePosition(state.video, timing, previewCinemaImpact(impact));
      return;
    }

    if (activeVariantRenderChanged || paletteChanged || lookChanged) {
      if (impact && (timelinePos < impact.impactSec + 0.05 || timelinePos >= impact.releaseSec)) {
        seekTimelinePosition(state.video, timing, previewCinemaImpact(impact));
      } else {
        renderCurrentFrame();
      }
      return;
    }

    if (playheadChanged || peakListChanged) {
      hasPlayedOnce = true;
      const position = impact && Math.abs(state.playheadSec - impact.peakTimeSec) < 0.0001
        ? previewCinemaImpact(impact) : sourceTimeToCinemaPosition(timing, state.playheadSec);
      seekTimelinePosition(state.video, timing, position);
      return;
    }

    if (reticleChanged || safeZonesChanged || watermarkChanged || compareChanged) {
      renderCurrentFrame();
    }
  });

  // Initial sync
  const initialState = store.getState();
  attachVideoListeners(initialState.video);
  updateControlsFromState(initialState);
  if (initialState.video) {
    triggerDeviceEnter();
    const initialTiming = computeTiming(initialState);
    const impact = selectedCinemaImpact(initialState, initialTiming);
    seekTimelinePosition(initialState.video, initialTiming, impact ? previewCinemaImpact(impact) : 0);
  }
  renderCurrentFrame();

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;

    stopPlaybackLoop();
    silenceFoley();
    unsubscribe();

    if (attachedVideo) {
      attachedVideo.pause();
      attachVideoListeners(null);
    }

    playBtn.removeEventListener('click', togglePlay);
    replayBtn.removeEventListener('click', replayImpact);
    muteBtn.removeEventListener('click', onMuteClick);
    safeGuidesBtn.removeEventListener('click', onSafeGuidesClick);
    compareBtn.removeEventListener('pointerdown', onComparePointerDown);
    compareBtn.removeEventListener('pointerup', onComparePointerUp);
    compareBtn.removeEventListener('pointercancel', onComparePointerCancel);
    compareBtn.removeEventListener('click', onCompareClick);

    splitLine.removeEventListener('pointerdown', onSplitPointerDown);
    splitLine.removeEventListener('pointermove', onSplitPointerMove);
    splitLine.removeEventListener('pointerup', onSplitPointerEnd);
    splitLine.removeEventListener('pointercancel', onSplitPointerEnd);
    splitLine.removeEventListener('keydown', onSplitKeyDown);

    reticle.removeEventListener('pointerdown', onReticlePointerDown);
    reticle.removeEventListener('pointermove', onReticlePointerMove);
    reticle.removeEventListener('pointerup', onReticlePointerEnd);
    reticle.removeEventListener('pointercancel', onReticlePointerEnd);
    reticle.removeEventListener('keydown', onReticleKeyDown);

    if (audioCtx) {
      void audioCtx.close().catch(() => undefined);
      audioCtx = null;
      masterGain = null;
    }

    stage.remove();
  }

  return {
    replayImpact,
    playFromStart,
    togglePlay,
    renderCurrentFrame,
    destroy,
  };
}
