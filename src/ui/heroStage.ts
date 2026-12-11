import {
  createCinemaTiming,
  renderVariantFrame,
  sampleCinemaTiming,
  type CinemaTiming,
} from '../utils/breakframeEngine';
import {
  buildVariantRenderConfig,
  formatTimecode,
  getActiveVariant,
  type StudioState,
  type StudioStore,
  type StudioVariant,
} from './state';

export interface HeroStageHandle {
  replayImpact: () => void;
  togglePlay: () => void;
  renderCurrentFrame: () => void;
  destroy: () => void;
}

const CANVAS_WIDTH = 720;
const CANVAS_HEIGHT = 1280;
const HERO_HOLD_PREVIEW_OFFSET = 0.32;
const REPLAY_LEAD_SEC = 0.85;
const WHOOSH_LEAD_SEC = 0.55;
const SUB_TAIL_SEC = 0.5;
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
const PAUSE_ICON_PATHS = ['M4.5 3.25V12.75M11.5 3.25V12.75'];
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
  };
}

function sourceTimeToTimelinePos(timing: CinemaTiming, sourceSec: number): number {
  if (timing.duration <= 0 || timing.sourceDuration <= 0) return 0;
  const clampedSource = clamp(sourceSec, 0, timing.sourceDuration);
  if (Math.abs(clampedSource - timing.sourceImpactSec) < 0.005) {
    return Math.min(timing.duration, timing.impactSec + HERO_HOLD_PREVIEW_OFFSET);
  }
  if (clampedSource <= timing.buildStartSec) {
    return clampedSource;
  }
  if (clampedSource < timing.sourceImpactSec) {
    let low = timing.buildStartSec;
    let high = timing.impactSec;
    for (let i = 0; i < 12; i += 1) {
      const mid = (low + high) / 2;
      if (sampleCinemaTiming(timing, mid).sourceTime < clampedSource) {
        low = mid;
      } else {
        high = mid;
      }
    }
    return (low + high) / 2;
  }

  const releaseEndSource = sampleCinemaTiming(timing, timing.releaseEndSec).sourceTime;
  if (clampedSource <= releaseEndSource) {
    let low = timing.releaseSec;
    let high = timing.releaseEndSec;
    for (let i = 0; i < 12; i += 1) {
      const mid = (low + high) / 2;
      if (sampleCinemaTiming(timing, mid).sourceTime < clampedSource) {
        low = mid;
      } else {
        high = mid;
      }
    }
    return (low + high) / 2;
  }

  return clamp(
    timing.releaseEndSec + (clampedSource - releaseEndSource),
    timing.releaseEndSec,
    timing.duration,
  );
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
    a.sfxText !== b.sfxText ||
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
  let foleyScheduledForPass = false;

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
    const variant = getActiveVariant(state);
    const config = buildVariantRenderConfig(state, variant);
    return createCinemaTiming(duration, config);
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
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(0, now);
    if (!store.getState().isMuted) {
      masterGain.gain.setValueAtTime(1, now + 0.015);
    }
  }

  function schedulePreviewFoley(timeUntilImpactSec: number): void {
    const state = store.getState();
    if (state.isMuted || !state.isPlaying) return;

    const ctx = ensureAudioContext(false);
    if (!ctx || !masterGain || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(1, now);

    const lead = Math.max(0, timeUntilImpactSec);
    const hit = now + lead;

    if (lead > 0.02) {
      const noiseDur = Math.min(WHOOSH_LEAD_SEC, lead);
      const buffer = ctx.createBuffer(1, Math.max(1, Math.ceil(ctx.sampleRate * noiseDur)), ctx.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = Math.random() * 2 - 1;
      }

      const whoosh = ctx.createBufferSource();
      whoosh.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 1.2;
      filter.frequency.setValueAtTime(180, now);
      filter.frequency.exponentialRampToValueAtTime(4800, hit);

      const envelope = ctx.createGain();
      envelope.gain.setValueAtTime(0.001, now);
      envelope.gain.exponentialRampToValueAtTime(0.4, now + noiseDur * 0.92);
      envelope.gain.exponentialRampToValueAtTime(0.001, hit);

      whoosh.connect(filter).connect(envelope).connect(masterGain);
      whoosh.start(now);
      whoosh.stop(hit);
    }

    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110, hit);
    sub.frequency.exponentialRampToValueAtTime(38, hit + SUB_TAIL_SEC);
    subGain.gain.setValueAtTime(0.001, hit);
    subGain.gain.linearRampToValueAtTime(0.72, hit + 0.008);
    subGain.gain.exponentialRampToValueAtTime(0.001, hit + SUB_TAIL_SEC);
    sub.connect(subGain).connect(masterGain);
    sub.start(hit);
    sub.stop(hit + SUB_TAIL_SEC);

    const clickBuffer = ctx.createBuffer(1, Math.max(1, Math.ceil(ctx.sampleRate * 0.026)), ctx.sampleRate);
    const clickSamples = clickBuffer.getChannelData(0);
    for (let i = 0; i < clickSamples.length; i += 1) {
      clickSamples[i] = Math.random() * 2 - 1;
    }
    const click = ctx.createBufferSource();
    click.buffer = clickBuffer;

    const clickFilter = ctx.createBiquadFilter();
    clickFilter.type = 'highpass';
    clickFilter.frequency.value = 2200;

    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.37, hit);
    clickGain.gain.exponentialRampToValueAtTime(0.001, hit + 0.026);

    click.connect(clickFilter).connect(clickGain).connect(masterGain);
    click.start(hit);
    click.stop(hit + 0.026);

    foleyScheduledForPass = true;
  }

  function seekVideoPaused(video: HTMLVideoElement, targetSec: number): void {
    const duration = getSourceDuration(store.getState());
    const maxSec = duration > 0 ? Math.max(0, duration - 0.001) : 0;
    const clamped = clamp(targetSec, 0, maxSec);
    expectedPausedSourceTime = clamped;

    if (Math.abs(video.currentTime - clamped) > 0.004) {
      needsFreezeResetAfterSeek = true;
      try {
        video.currentTime = clamped;
      } catch {
        // Ignore seek errors while media is initializing.
      }
    }
  }

  function updateHudBadges(state: StudioState, timing: CinemaTiming): void {
    const hasVideo = Boolean(state.video) && timing.duration > 0;
    hudTop.hidden = !hasVideo || state.isComparingRaw;
    if (!hasVideo) return;

    const variant = getActiveVariant(state);
    const nextVariantLabel = `${variant.index} · ${variant.label.toUpperCase()}`;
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
    reticle.hidden = !hasVideo;
    const xNorm = clamp(state.impactX, RETICLE_MIN, RETICLE_MAX);
    const yNorm = clamp(state.impactY, RETICLE_MIN, RETICLE_MAX);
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
    updateHudBadges(state, timing);

    if (!video || timing.duration <= 0) {
      clearCanvas(gradedCtx);
      clearCanvas(rawCtx);
      clearCanvas(displayCtx);
      hasRawFrame = false;
      hasGradedFrame = false;
      return;
    }

    const variant = getActiveVariant(state);
    const config = buildVariantRenderConfig(state, variant);
    const clampedPos = clamp(timelinePos, 0, timing.duration);
    const currentTimeSec = timing.sourceImpactSec + (clampedPos - timing.impactSec);
    const hasVideoData = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0;

    if (hasVideoData && !video.seeking) {
      if (needsFreezeResetAfterSeek) {
        needsFreezeResetAfterSeek = false;
        const resetTimeSec = Math.max(0, config.peakTimeSec + config.freezeOffsetSec) - 0.001;
        renderVariantFrame(gradedCtx, video, config, resetTimeSec);
      }
      drawCroppedRawFrame(rawCtx, video);
      hasRawFrame = true;
      renderVariantFrame(gradedCtx, video, config, currentTimeSec);
      hasGradedFrame = true;
    } else if (!hasGradedFrame && hasVideoData) {
      drawCroppedRawFrame(rawCtx, video);
      hasRawFrame = true;
      renderVariantFrame(gradedCtx, video, config, currentTimeSec);
      hasGradedFrame = true;
    } else if (hasGradedFrame && !video.seeking) {
      renderVariantFrame(gradedCtx, video, config, currentTimeSec);
    } else if (hasGradedFrame && holdingVideo) {
      // During freeze hold, renderVariantFrame uses its cached frozen impact frame safely.
      renderVariantFrame(gradedCtx, video, config, currentTimeSec);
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
        if (Math.abs(video.currentTime - timing.sourceImpactSec) > 0.015) {
          needsFreezeResetAfterSeek = true;
          try {
            video.currentTime = timing.sourceImpactSec;
          } catch {
            // Ignore seek failures.
          }
        }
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
      video.muted = store.getState().isMuted;
      void video
        .play()
        .catch(() => {
          if (!video.muted) {
            video.muted = true;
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
      foleyScheduledForPass = false;
      holdingVideo = false;
      needsFreezeResetAfterSeek = true;
      try {
        video.currentTime = 0;
      } catch {
        // Ignore seek failures.
      }
    }

    if (timelinePos < Math.max(0, timing.impactSec - WHOOSH_LEAD_SEC - 0.08)) {
      foleyScheduledForPass = false;
    }

    if (
      !state.isMuted &&
      !foleyScheduledForPass &&
      timelinePos >= Math.max(0, timing.impactSec - WHOOSH_LEAD_SEC) &&
      timelinePos <= timing.impactSec + 0.05
    ) {
      schedulePreviewFoley(timing.impactSec - timelinePos);
    }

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
      if (holdingVideo && Math.abs(attachedVideo.currentTime - computeTiming(state).sourceImpactSec) < 0.08) {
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

  function replayImpact(): void {
    const state = store.getState();
    if (!state.video) return;

    if (!state.isMuted) {
      ensureAudioContext(true);
    }
    silenceFoley();

    const timing = computeTiming(state);
    if (timing.duration <= 0) return;

    timelinePos = Math.max(0, timing.impactSec - REPLAY_LEAD_SEC);
    hasPlayedOnce = true;
    foleyScheduledForPass = false;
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

    if (!state.isMuted && timelinePos >= Math.max(0, timing.impactSec - WHOOSH_LEAD_SEC)) {
      schedulePreviewFoley(timing.impactSec - timelinePos);
    }
    startPlaybackLoop();
  }

  function togglePlay(): void {
    const state = store.getState();
    if (!state.video) return;
    if (!state.isMuted) {
      ensureAudioContext(true);
    }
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
  function updateReticleFromClientPos(clientX: number, clientY: number): void {
    const rect = monitorFrame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const impactX = clamp((clientX - rect.left) / rect.width, RETICLE_MIN, RETICLE_MAX);
    const impactY = clamp((clientY - rect.top) / rect.height, RETICLE_MIN, RETICLE_MAX);
    store.setState({ impactX, impactY });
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
    store.setState({
      impactX: clamp(state.impactX + dx, RETICLE_MIN, RETICLE_MAX),
      impactY: clamp(state.impactY + dy, RETICLE_MIN, RETICLE_MAX),
    });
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
    if (isInternalPlayheadUpdate) {
      updateHudBadges(state, computeTiming(state));
      return;
    }

    const videoChanged = state.video !== prevState.video;
    const activeVariantChanged = state.activeVariantId !== prevState.activeVariantId;
    const peakChanged = state.peakTimeSec !== prevState.peakTimeSec;
    const reticleChanged = state.impactX !== prevState.impactX || state.impactY !== prevState.impactY;
    const paletteChanged = state.activePaletteId !== prevState.activePaletteId;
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
      !peakChanged &&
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
        state.video.muted = state.isMuted;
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
      foleyScheduledForPass = false;

      if (state.video) {
        state.video.muted = state.isMuted;
        const timing = computeTiming(state);
        timelinePos = Math.min(timing.duration, timing.impactSec + HERO_HOLD_PREVIEW_OFFSET);
        if (!state.isPlaying) {
          state.video.pause();
          seekVideoPaused(state.video, timing.sourceImpactSec);
        }
        renderCurrentFrame();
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
          foleyScheduledForPass = false;
          try {
            state.video.currentTime = 0;
          } catch {
            // Ignore seek failures.
          }
        }
        startPlaybackLoop();
      } else {
        stopPlaybackLoop();
        state.video.pause();
        silenceFoley();
        const { sourceTime } = sampleCinemaTiming(timing, clamp(timelinePos, 0, timing.duration));
        expectedPausedSourceTime = sourceTime;
        renderCurrentFrame();
      }
      return;
    }

    if (state.isPlaying) {
      timelinePos = clamp(timelinePos, 0, timing.duration);
      renderCurrentFrame();
      return;
    }

    // Paused state updates
    if (peakChanged || activeVariantChanged) {
      timelinePos = Math.min(timing.duration, timing.impactSec + HERO_HOLD_PREVIEW_OFFSET);
      seekVideoPaused(state.video, timing.sourceImpactSec);
      renderCurrentFrame();
      return;
    }

    if (activeVariantRenderChanged || paletteChanged) {
      const inHoldWindow =
        timelinePos >= timing.impactSec + 0.05 && timelinePos < timing.releaseSec;
      if (!inHoldWindow) {
        timelinePos = Math.min(timing.duration, timing.impactSec + HERO_HOLD_PREVIEW_OFFSET);
        seekVideoPaused(state.video, timing.sourceImpactSec);
      }
      renderCurrentFrame();
      return;
    }

    if (playheadChanged) {
      hasPlayedOnce = true;
      timelinePos = sourceTimeToTimelinePos(timing, state.playheadSec);
      const targetSourceTime =
        Math.abs(state.playheadSec - state.peakTimeSec) < 0.005
          ? timing.sourceImpactSec
          : state.playheadSec;
      seekVideoPaused(state.video, targetSourceTime);
      renderCurrentFrame();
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
    timelinePos = Math.min(initialTiming.duration, initialTiming.impactSec + HERO_HOLD_PREVIEW_OFFSET);
    seekVideoPaused(initialState.video, initialTiming.sourceImpactSec);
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
    togglePlay,
    renderCurrentFrame,
    destroy,
  };
}
