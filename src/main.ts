import { LOOK_PRESETS, type LookPreset } from '../backend/base44/shared/contracts/project.ts';
import { mountFilmstripTimeline } from './ui/filmstripTimeline';
import { mountHeroStage } from './ui/heroStage';
import { mountInspectorRail } from './ui/inspectorRail';
import './ui/cuts.css';
import {
  buildVariantRenderConfig,
  buildActiveRenderConfig,
  createDefaultVariants,
  createStudioStore,
  getActiveVariant,
  PALETTES,
  STYLE_LABELS,
  type AnalysisStep,
  type StudioState,
  type StudioVariant,
  type VariantId,
} from './ui/state';
import {
  captureCinemaImpact,
  createCinemaTiming,
  detectPeakAndCentroid,
  exportVariantBatchWebm,
  exportVariantWebm,
  loadSafeVideo,
  motionScoreAt,
  previewCinemaImpact,
  renderCinemaTimelineFrame,
  type VariantRenderConfig,
} from './utils/breakframeEngine';
import { buildLocalCreative } from './features/director/creative';
import { renderInputsChanged, reviewStoredCreative, studioCreativeFields } from './ui/studioCreative';
import { mountStudioWorkflow, type StudioSource } from './ui/studioWorkflow';

const THUMB_WIDTH = 720;
const THUMB_HEIGHT = 1280;
const REGEN_DEBOUNCE_MS = 320;
const INITIAL_VARIANT_PROGRESS = [80, 85, 90, 95, 100] as const;

const ANALYSIS_STEP_ORDER: Record<AnalysisStep, number> = {
  loading: 0,
  detecting: 1,
  rendering: 2,
  ready: 3,
};

function requireElement<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) {
    throw new Error(`Missing required studio element: ${selector}`);
  }
  return el;
}

function getVariantConfigKey(config: VariantRenderConfig): string {
  return JSON.stringify(config);
}

function releaseVideo(video: HTMLVideoElement | null): void {
  if (!video) return;
  video.pause();
  video.removeAttribute('src');
  video.load();
}

function formatError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unable to process clip.';
}

function buildDownloadName(fileName: string, cutName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || 'clip';
  return `${stem}-breakframe-${cutName}.webm`;
}

function triggerWebmDownload(fileName: string, cutName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = buildDownloadName(fileName, cutName);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A';
}

const emptyStateEl = requireElement<HTMLElement>('#empty-state');
const emptyDropzoneEl = requireElement<HTMLElement>('#empty-dropzone');
const dropzoneCtaEl = requireElement<HTMLButtonElement>('#dropzone-cta');
const dropzoneErrorEl = requireElement<HTMLElement>('#dropzone-error');
const workspaceEl = requireElement<HTMLElement>('#studio-workspace');
const analysisOverlayEl = requireElement<HTMLElement>('#analysis-overlay');
const analysisTitleEl = requireElement<HTMLElement>('#analysis-title');
const analysisSubtitleEl = requireElement<HTMLElement>('#analysis-subtitle');
const analysisProgressTrackEl = requireElement<HTMLElement>('#analysis-progress-track');
const analysisProgressFillEl = requireElement<HTMLElement>('#analysis-progress-fill');
const analysisProgressPctEl = requireElement<HTMLElement>('#analysis-progress-pct');
const analysisStepEls = [...document.querySelectorAll<HTMLElement>('#analysis-overlay .analysis-step')];
const heroStageMount = requireElement<HTMLElement>('#hero-stage-mount');
const timelineMount = requireElement<HTMLElement>('#timeline-mount');
const inspectorMount = requireElement<HTMLElement>('#inspector-mount');
const fileInput = requireElement<HTMLInputElement>('#video-file');
const statusPillEl = requireElement<HTMLElement>('#header-status-pill');
const statusTextEl = requireElement<HTMLElement>('#header-status-text');
const clipMetaBadgeEl = requireElement<HTMLElement>('#clip-meta-badge');
const switcher = requireElement<HTMLElement>('.header-switcher');
const switcherButtons = LOOK_PRESETS.map((style) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'switcher-btn';
  button.textContent = STYLE_LABELS[style];
  button.addEventListener('click', () => selectLook(style));
  switcher.append(button);
  return { button, style };
});

const store = createStudioStore();

const offscreenCanvas = document.createElement('canvas');
offscreenCanvas.width = THUMB_WIDTH;
offscreenCanvas.height = THUMB_HEIGHT;
const offscreenCtx = offscreenCanvas.getContext('2d');
if (!offscreenCtx) {
  throw new Error('Could not initialize offscreen 2D canvas context.');
}

const impactFrameCache = new Map<VariantId, { timeSec: number; canvas: HTMLCanvasElement }>();
let renderedConfigKeys: Partial<Record<VariantId, string>> = {};
let analysisController: AbortController | undefined;
let exportController: AbortController | undefined;
let debounceTimer: number | undefined;
const manualExportInFlight = new Map<VariantId | 'look', AbortController>();
let dragDepth = 0;

function cancelBackgroundWork(): void {
  if (debounceTimer !== undefined) {
    window.clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  exportController?.abort();
  exportController = undefined;
}

function cancelManualExports(): void {
  for (const job of manualExportInFlight.values()) job.abort();
  manualExportInFlight.clear();
  const { lookPreview } = store.getState();
  if (lookPreview && (lookPreview.progress !== undefined || lookPreview.error)) {
    store.setState({ lookPreview: { stylePreset: lookPreview.stylePreset } });
  }
}

function cancelClip(): void {
  analysisController?.abort();
  analysisController = undefined;
  cancelBackgroundWork();
  cancelManualExports();
}

function selectVariant(id: VariantId): void {
  const restartExports = cancelLookExport();
  store.setState({ activeVariantId: id, lookPreview: null });
  if (restartExports) void regenerateDirtyVariants();
  if (store.getState().video && !store.getState().isAnalyzing) {
    heroStage.playFromStart();
  }
}

function cancelLookExport(): boolean {
  const job = manualExportInFlight.get('look');
  job?.abort();
  return manualExportInFlight.delete('look');
}

function selectLook(stylePreset: LookPreset): void {
  const state = store.getState();
  if (!state.video || state.isAnalyzing) return;
  if (state.lookPreview?.stylePreset !== stylePreset) {
    const restartExports = cancelLookExport();
    store.setState({ lookPreview: { stylePreset } });
    if (restartExports) void regenerateDirtyVariants();
  }
  // A new look plays the clip from its first frame, so the build-up is seen before the hit.
  heroStage.playFromStart();
}

const heroStage = mountHeroStage(heroStageMount, store);
const timeline = mountFilmstripTimeline(timelineMount, store);
const inspector = mountInspectorRail(inspectorMount, store, {
  onSelectVariant(id) {
    selectVariant(id);
  },
  onHeadlineChange(id, draft) {
    workflow.setHeadline(id, draft);
    const state = store.getState();
    if (state.video && !state.isPlaying) {
      heroStage.renderCurrentFrame();
    }
  },
  onPaletteChange(paletteId) {
    workflow.setPalette(paletteId);
    const state = store.getState();
    if (state.video && !state.isPlaying) {
      heroStage.renderCurrentFrame();
    }
  },
  onWatermarkToggle(enabled) {
    if (store.getState().showWatermark === enabled) return;
    store.setState({ showWatermark: enabled });
    const state = store.getState();
    if (state.video && !state.isPlaying) {
      heroStage.renderCurrentFrame();
    }
  },
  onExportVariant(id) {
    void handleExport(id);
  },
  onExportLook() {
    void handleExport('look');
  },
  onApplyLook() {
    const state = store.getState();
    const stylePreset = state.lookPreview?.stylePreset;
    if (stylePreset && stylePreset !== getActiveVariant(state).stylePreset) {
      store.updateVariant(state.activeVariantId, { stylePreset, label: STYLE_LABELS[stylePreset] });
      store.setState({ lookPreview: null });
      heroStage.playFromStart();
    }
  },
  onPreviewLook(look) {
    const state = store.getState();
    if (!state.video || state.isAnalyzing) return;
    if (look === getActiveVariant(state).stylePreset) {
      // The cut's own look: leave preview mode.
      if (state.lookPreview) {
        const restartExports = cancelLookExport();
        store.setState({ lookPreview: null });
        if (restartExports) void regenerateDirtyVariants();
      }
      heroStage.playFromStart();
      return;
    }
    selectLook(look);
  },
});

/* Five-look strip in the rail: the active cut's hero frame in every look. */
let lookThumbKey = '';
let lookThumbTimer: number | undefined;

function clearLookThumbnails(): void {
  lookThumbKey = '';
  for (const look of LOOK_PRESETS) inspector.setLookThumbnail(look, null);
}

function renderLookThumbnails(): void {
  const state = store.getState();
  const video = state.video;
  if (!video || state.isAnalyzing) return;
  const active = getActiveVariant(state);
  const cached = impactFrameCache.get(active.id);
  if (!cached) return;
  const base = buildVariantRenderConfig(state, active, false);
  const key = `${getVariantConfigKey({ ...base, stylePreset: LOOK_PRESETS[0] })}|${cached.timeSec}`;
  if (key === lookThumbKey) return;
  lookThumbKey = key;
  const stills = new Map([[cached.timeSec, cached.canvas]]);
  for (const look of LOOK_PRESETS) {
    const config: VariantRenderConfig = { ...base, stylePreset: look };
    const timing = createCinemaTiming(video.duration, config);
    if (!timing.primary) continue;
    renderCinemaTimelineFrame(offscreenCtx!, video, config, timing, previewCinemaImpact(timing.primary), stills);
    inspector.setLookThumbnail(look, offscreenCanvas.toDataURL('image/jpeg', 0.82));
  }
}

function scheduleLookThumbnails(): void {
  window.clearTimeout(lookThumbTimer);
  lookThumbTimer = window.setTimeout(renderLookThumbnails, 180);
}

async function renderVariantThumbnails(
  video: HTMLVideoElement,
  variants: readonly StudioVariant[],
  signal: AbortSignal,
  onVariantRendered?: (completedIndex: number, total: number) => void,
): Promise<void> {
  let decoder: HTMLVideoElement | null = null;
  try {
    for (const [i, variant] of variants.entries()) {
      signal.throwIfAborted();
      const state = store.getState();
      if (state.video !== video) return;

      const config = buildVariantRenderConfig(state, variant, false);
      const timing = createCinemaTiming(video.duration, config);
      const { primary, sourceImpactSec } = timing;
      const cached = impactFrameCache.get(variant.id);
      let stills: Map<number, HTMLCanvasElement> | undefined;
      if (primary && cached?.timeSec === sourceImpactSec) {
        stills = new Map([[sourceImpactSec, cached.canvas]]);
      } else {
        decoder ??= await loadSafeVideo(video.currentSrc || video.src, signal);
        signal.throwIfAborted();
        if (primary) {
          const canvas = await captureCinemaImpact(decoder, config, signal);
          signal.throwIfAborted();
          impactFrameCache.set(variant.id, { timeSec: sourceImpactSec, canvas });
          stills = new Map([[sourceImpactSec, canvas]]);
        }
      }

      renderCinemaTimelineFrame(offscreenCtx!, decoder ?? video, config, timing, primary ? previewCinemaImpact(primary) : 0, stills);
      store.updateVariant(variant.id, { thumbnailDataUrl: offscreenCanvas.toDataURL('image/jpeg', 0.9) });
      onVariantRendered?.(i, variants.length);
    }
  } finally {
    releaseVideo(decoder);
  }
}

async function runBackgroundExports(
  video: HTMLVideoElement,
  variants: readonly StudioVariant[],
  signal: AbortSignal,
): Promise<void> {
  const variantsToExport = variants.filter((variant) => variant.copy.finalSfx?.trim());
  if (variantsToExport.length === 0) {
    if (store.getState().video === video) {
      store.setState({ status: 'ready', statusMessage: 'Ready' });
    }
    return;
  }

  const state = store.getState();
  if (state.video !== video) return;

  const configs = variantsToExport.map((variant) => buildVariantRenderConfig(state, variant, false));
  const keys = configs.map(getVariantConfigKey);

  for (const variant of variantsToExport) {
    store.updateVariant(variant.id, {
      isExporting: true,
      exportProgress: 0,
      exportError: undefined,
    });
  }
  store.setState({ status: 'rendering', statusMessage: 'Rendering' });

  try {
    const blobs = await exportVariantBatchWebm(
      video,
      configs,
      (pct) => {
        if (signal.aborted || store.getState().video !== video) return;
        for (const variant of variantsToExport) {
          store.updateVariant(variant.id, { isExporting: true, exportProgress: pct });
        }
      },
      signal,
    );

    signal.throwIfAborted();
    if (store.getState().video !== video) return;

    for (let i = 0; i < variantsToExport.length; i += 1) {
      const variant = variantsToExport[i];
      renderedConfigKeys[variant.id] = keys[i];
      store.updateVariant(variant.id, {
        isExporting: false,
        exportProgress: 100,
        exportBlob: blobs[i],
        exportError: undefined,
      });
    }

    store.setState({ status: 'ready', statusMessage: 'Ready' });
  } catch (error) {
    if (signal.aborted || store.getState().video !== video) return;
    const message = formatError(error);
    for (const variant of variantsToExport) {
      store.updateVariant(variant.id, {
        isExporting: false,
        exportError: message,
      });
    }
    store.setState({
      status: 'error',
      statusMessage: 'Export error',
      errorMessage: message,
    });
  }
}

function needsExport(state: StudioState, variant: StudioVariant): boolean {
  if (!variant.copy.finalSfx?.trim()) return false;
  const key = getVariantConfigKey(buildVariantRenderConfig(state, variant, false));
  return renderedConfigKeys[variant.id] !== key || !variant.exportBlob;
}

async function regenerateDirtyVariants(): Promise<void> {
  const state = store.getState();
  const video = state.video;
  if (!video) return;

  const dirty = state.variants.filter((variant) => !variant.thumbnailDataUrl || needsExport(state, variant));
  if (dirty.length === 0) {
    store.setState({ status: 'ready', statusMessage: 'Ready' });
    return;
  }

  exportController?.abort();
  const job = new AbortController();
  exportController = job;

  try {
    store.setState({ status: 'rendering', statusMessage: 'Rendering' });
    await renderVariantThumbnails(video, dirty, job.signal);
    job.signal.throwIfAborted();
    if (store.getState().video !== video) return;

    const latest = store.getState();
    const pendingExports = latest.variants.filter((variant) =>
      !manualExportInFlight.has(variant.id) && needsExport(latest, variant));
    if (pendingExports.length || !manualExportInFlight.size) {
      await runBackgroundExports(video, pendingExports, job.signal);
    }
  } catch (error) {
    if (job.signal.aborted || store.getState().video !== video) return;
    store.setState({
      status: 'error',
      statusMessage: 'Render error',
      errorMessage: formatError(error),
    });
  } finally {
    if (exportController === job) {
      exportController = undefined;
    }
  }
}

function scheduleRegeneration(): void {
  const state = store.getState();
  if (!state.video) return;

  cancelBackgroundWork();
  cancelManualExports();

  for (const variant of state.variants) {
    const key = getVariantConfigKey(buildVariantRenderConfig(state, variant, false));
    if (renderedConfigKeys[variant.id] !== key
      && (variant.thumbnailDataUrl || variant.exportBlob || variant.isExporting || variant.exportProgress)) {
      store.updateVariant(variant.id, {
        thumbnailDataUrl: undefined,
        exportBlob: undefined,
        exportProgress: 0,
        isExporting: false,
        exportError: undefined,
      });
    }
  }

  debounceTimer = window.setTimeout(() => {
    debounceTimer = undefined;
    void regenerateDirtyVariants();
  }, REGEN_DEBOUNCE_MS);
}

async function handleExport(target: VariantId | 'look'): Promise<void> {
  const state = store.getState();
  const video = state.video;
  if (!video) return;

  const look = target === 'look' ? state.lookPreview : null;
  if (target === 'look' && !look) return;
  const variant = target === 'look' ? getActiveVariant(state) : state.variants.find((item) => item.id === target);
  if (!variant?.copy.finalSfx?.trim()) return;

  const { id } = variant;
  const config = look ? buildActiveRenderConfig(state, false) : buildVariantRenderConfig(state, variant, false);
  const configKey = getVariantConfigKey(config);
  const cutName = look ? STYLE_LABELS[look.stylePreset].toLowerCase().replace(/ /g, '-') : id;

  if (variant.exportBlob && renderedConfigKeys[id] === configKey) {
    triggerWebmDownload(state.fileName, cutName, variant.exportBlob);
    return;
  }

  if (manualExportInFlight.has(target)) return;
  cancelBackgroundWork();
  const job = new AbortController();
  manualExportInFlight.set(target, job);

  function reportProgress(progress?: number, error?: string) {
    if (look) store.setState({ lookPreview: { stylePreset: look.stylePreset, progress, error } });
    else store.updateVariant(id, { isExporting: progress !== undefined, exportProgress: progress, exportError: error });
  }

  reportProgress(0);
  store.setState({ status: 'rendering', statusMessage: 'Rendering' });

  try {
    const blob = await exportVariantWebm(video, config, (pct) => {
      if (job.signal.aborted || store.getState().video !== video) return;
      reportProgress(pct);
    }, job.signal);

    const latestState = store.getState();
    if (job.signal.aborted || latestState.video !== video) return;

    const latestVariant = latestState.variants.find((item) => item.id === id);
    const latestConfig = look ? buildActiveRenderConfig(latestState, false)
      : latestVariant && buildVariantRenderConfig(latestState, latestVariant, false);

    if (!latestConfig || getVariantConfigKey(latestConfig) !== configKey) {
      scheduleRegeneration();
      return;
    }

    if (look) reportProgress();
    else {
      renderedConfigKeys[id] = configKey;
      store.updateVariant(id, { isExporting: false, exportProgress: 100, exportBlob: blob, exportError: undefined });
    }
    triggerWebmDownload(latestState.fileName, cutName, blob);
  } catch (error) {
    if (job.signal.aborted || store.getState().video !== video) return;
    const message = formatError(error);
    reportProgress(undefined, message);
    store.setState({
      status: 'error',
      statusMessage: 'Export error',
      errorMessage: message,
    });
    if (!look) return;
  } finally {
    if (manualExportInFlight.get(target) === job) manualExportInFlight.delete(target);
  }
  void regenerateDirtyVariants();
}

async function openClip(source: StudioSource) {
  cancelClip();
  impactFrameCache.clear();
  renderedConfigKeys = {};

  const previousVideo = store.getState().video;
  store.setState({
    video: null,
    fileName: source.name,
    resolution: null,
    duration: 0,
    motionType: null,
    dominantColorName: '',
    detectedPeakTimeSec: 0,
    peakTimeSec: 0,
    impactX: 0.5,
    impactY: 0.5,
    impactPeaks: null,
    detectedPeaks: null,
    selectedPeakIndex: 0,
    variants: createDefaultVariants(),
    lookPreview: null,
    director: null,
    isPlaying: false,
    isComparingRaw: false,
    motionCurve: [],
    playheadSec: 0,
    isAnalyzing: true,
    analysisStep: 'loading',
    analysisProgress: 15,
    analysisLabel: 'Loading video frames',
    status: 'analyzing',
    statusMessage: 'Analyzing motion',
    errorMessage: null,
  });
  releaseVideo(previousVideo);

  const job = new AbortController();
  analysisController = job;
  let loadedVideo: HTMLVideoElement | undefined;
  let detectTrickleTimer: number | undefined;
  function stopDetectTrickle() {
    if (detectTrickleTimer !== undefined) window.clearInterval(detectTrickleTimer);
    detectTrickleTimer = undefined;
  }

  try {
    loadedVideo = source.media instanceof HTMLVideoElement ? source.media : await loadSafeVideo(source.media, job.signal);
    if (job.signal.aborted) {
      releaseVideo(loadedVideo);
      return;
    }

    store.setState({
      analysisStep: 'detecting',
      analysisProgress: 38,
      analysisLabel: 'Analyzing motion',
      status: 'analyzing',
      statusMessage: 'Analyzing motion',
    });

    detectTrickleTimer = window.setInterval(() => {
      if (job.signal.aborted) {
        stopDetectTrickle();
        return;
      }
      const current = store.getState();
      if (!current.isAnalyzing || current.analysisStep !== 'detecting') {
        stopDetectTrickle();
        return;
      }
      if (current.analysisProgress < 60) {
        store.setState({
          analysisProgress: Math.min(60, current.analysisProgress + 3),
        });
      }
    }, 240);

    const analysis = await detectPeakAndCentroid(loadedVideo, job.signal, true);
    stopDetectTrickle();
    job.signal.throwIfAborted();

    const video = loadedVideo;
    const previous = store.getState();
    const snapshot = source.restored
      ? reviewStoredCreative(source.restored, source.kit, source.look)
      : buildLocalCreative({
        analysis,
        look: source.look,
        showSafeZones: previous.showSafeZones,
        showWatermark: previous.showWatermark,
      }, source.kit).creative;
    const creative = studioCreativeFields(snapshot);
    const detectedPeaks = analysis.peaks.map(({ peakTimeSec, impactX, impactY, score }) => ({
      peakTimeSec, impactX, impactY, motionScore: score,
    }));
    const impactPeaks = source.restored ? creative.impactPeaks?.map((peak) => peak.motionScore === undefined
      ? { ...peak, motionScore: motionScoreAt(analysis.timeline, peak.peakTimeSec) } : peak) ?? null : detectedPeaks;
    const peakTimeSec = Math.min(creative.peakTimeSec, Math.max(0, video.duration - 0.001));
    const kitColors = source.kit.primaryHex === source.look.primaryHex && source.kit.accentHex === source.look.accentHex;
    const palette = PALETTES.find((item) => item.primaryHex === source.look.primaryHex && item.accentHex === source.look.accentHex);

    store.setState({
      ...creative,
      video,
      fileName: source.name,
      resolution: { width: video.videoWidth, height: video.videoHeight },
      duration: video.duration,
      motionType: analysis.motionType,
      dominantColorName: analysis.dominantColorName,
      detectedPeakTimeSec: analysis.peakTimeSec,
      peakTimeSec,
      impactPeaks,
      detectedPeaks,
      logoUrl: source.logoUrl,
      activePaletteId: kitColors ? 'kit' : palette?.id ?? '',
      motionCurve: analysis.timeline,
      playheadSec: peakTimeSec,
      isPlaying: false,
      isComparingRaw: false,
      isAnalyzing: true,
      analysisStep: 'rendering',
      analysisProgress: 65,
      analysisLabel: 'Preparing previews',
      status: 'rendering',
      statusMessage: 'Rendering',
      errorMessage: null,
    });
    loadedVideo = undefined;

    await timeline.extractThumbnails(video, job.signal);
    job.signal.throwIfAborted();
    if (store.getState().video !== video) return;

    store.setState({ analysisProgress: 75 });

    const bgJob = new AbortController();
    exportController = bgJob;

    const latestState = store.getState();
    await renderVariantThumbnails(
      video,
      latestState.variants,
      job.signal,
      (completedIndex, total) => {
        if (job.signal.aborted || store.getState().video !== video) return;
        const pct =
          total === INITIAL_VARIANT_PROGRESS.length
            ? INITIAL_VARIANT_PROGRESS[completedIndex]
            : Math.min(100, Math.round(75 + ((completedIndex + 1) / total) * 25));
        store.setState({ analysisProgress: pct });
      },
    );

    job.signal.throwIfAborted();
    if (store.getState().video !== video) return;

    if (analysisController === job) {
      analysisController = undefined;
    }

    store.setState({
      isAnalyzing: false,
      analysisStep: 'ready',
      analysisProgress: 100,
      analysisLabel: 'Ready',
      status: 'ready',
      statusMessage: 'Ready',
    });

    heroStage.playFromStart();
    void runBackgroundExports(video, store.getState().variants, bgJob.signal);
    return analysis;
  } catch (error) {
    stopDetectTrickle();
    if (loadedVideo) {
      releaseVideo(loadedVideo);
    }
    if (job.signal.aborted) return;
    releaseVideo(store.getState().video);
    store.setState({
      video: null,
      isAnalyzing: false,
      analysisStep: 'loading',
      analysisProgress: 0,
      analysisLabel: '',
      status: 'error',
      statusMessage: 'Clip error',
      errorMessage: formatError(error),
    });
  } finally {
    stopDetectTrickle();
    if (analysisController === job) {
      analysisController = undefined;
    }
  }
}

function syncShell(state: StudioState): void {
  const hasClip = state.video !== null;

  emptyStateEl.hidden = hasClip || state.isAnalyzing;
  workspaceEl.hidden = !hasClip;
  analysisOverlayEl.hidden = !state.isAnalyzing;

  statusPillEl.dataset.status = state.status;
  statusTextEl.textContent = state.statusMessage;

  if (state.isAnalyzing) {
    const pct = Math.max(0, Math.min(100, Math.round(state.analysisProgress)));
    analysisTitleEl.textContent = state.analysisLabel || 'Analyzing motion';
    analysisSubtitleEl.textContent = state.fileName;
    analysisProgressFillEl.style.width = `${pct}%`;
    analysisProgressTrackEl.setAttribute('aria-valuenow', String(pct));
    analysisProgressPctEl.textContent = `${pct}%`;

    const currentOrder = ANALYSIS_STEP_ORDER[state.analysisStep];
    for (const stepEl of analysisStepEls) {
      const stepKey = stepEl.dataset.step as AnalysisStep | undefined;
      const stepOrder = stepKey ? ANALYSIS_STEP_ORDER[stepKey] : 0;
      if (stepOrder < currentOrder) {
        stepEl.dataset.state = 'done';
      } else if (stepOrder === currentOrder) {
        stepEl.dataset.state = 'active';
      } else {
        stepEl.dataset.state = 'pending';
      }
    }
  }

  if (state.status === 'error' && state.errorMessage && !hasClip && !state.isAnalyzing) {
    dropzoneErrorEl.hidden = false;
    dropzoneErrorEl.textContent = state.errorMessage;
  } else {
    dropzoneErrorEl.hidden = true;
    dropzoneErrorEl.textContent = '';
  }

  const currentStyle = state.lookPreview?.stylePreset ?? getActiveVariant(state).stylePreset;
  for (const { button, style } of switcherButtons) {
    button.setAttribute('aria-pressed', String(style === currentStyle));
    button.disabled = !hasClip || state.isAnalyzing;
  }

  if (hasClip && state.resolution) {
    clipMetaBadgeEl.hidden = false;
    clipMetaBadgeEl.textContent = `${state.resolution.width}×${state.resolution.height} · ${state.duration.toFixed(1)}s`;
  } else {
    clipMetaBadgeEl.hidden = true;
    clipMetaBadgeEl.textContent = '';
  }
}

const workflow = mountStudioWorkflow({
  store, openClip, cancelClip, inspector: inspector.extras,
  projectTools: requireElement('#project-tools'),
  projectButton: requireElement('#project-tools-button'),
});

syncShell(store.getState());
store.subscribe((state, prevState) => {
  syncShell(state);

  if (state.video !== prevState.video) clearLookThumbnails();
  if (state.video && !state.isAnalyzing) scheduleLookThumbnails();

  if (
    state.video &&
    prevState.video === state.video &&
    !state.isAnalyzing &&
    renderInputsChanged(state, prevState)
  ) {
    scheduleRegeneration();
  }
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) {
    void workflow.importFile(file);
  }
});

dropzoneCtaEl.addEventListener('click', (event) => {
  event.stopPropagation();
  fileInput.click();
});

emptyDropzoneEl.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('button')) return;
  fileInput.click();
});

emptyDropzoneEl.addEventListener('keydown', (event) => {
  if (event.target !== emptyDropzoneEl) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fileInput.click();
  }
});

function setDragging(active: boolean): void {
  const value = active ? 'true' : 'false';
  emptyDropzoneEl.dataset.dragging = value;
  workspaceEl.dataset.dragging = value;
}

window.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragDepth += 1;
  setDragging(true);
});

window.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    setDragging(false);
  }
});

window.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragDepth = 0;
  setDragging(false);
  const file = event.dataTransfer.files[0];
  if (file) {
    void workflow.importFile(file);
  }
});

window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (isEditableTarget(event.target)) return;
  if (store.getState().isAnalyzing) return;

  const key = event.key;
  if (key === '1') {
    event.preventDefault();
    selectVariant('A');
    return;
  }
  if (key === '2') {
    event.preventDefault();
    selectVariant('B');
    return;
  }
  if (key === '3') {
    event.preventDefault();
    selectVariant('C');
    return;
  }
  if (key === '4') {
    event.preventDefault();
    selectVariant('D');
    return;
  }
  if (key === '5') {
    event.preventDefault();
    selectVariant('E');
    return;
  }

  if (!store.getState().video) return;

  if (event.code === 'Space') {
    event.preventDefault();
    heroStage.togglePlay();
    return;
  }

  if (key === 'r' || key === 'R') {
    if (!event.repeat) {
      event.preventDefault();
      heroStage.replayImpact();
    }
    return;
  }

  if (key === 'c' || key === 'C') {
    if (!event.repeat && !store.getState().isComparingRaw) {
      store.setState({ isComparingRaw: true });
      heroStage.renderCurrentFrame();
    }
  }
});

window.addEventListener('keyup', (event) => {
  if (event.key === 'c' || event.key === 'C') {
    if (store.getState().isComparingRaw) {
      store.setState({ isComparingRaw: false });
      heroStage.renderCurrentFrame();
    }
  }
});

window.addEventListener('blur', () => {
  if (store.getState().isComparingRaw) {
    store.setState({ isComparingRaw: false });
    heroStage.renderCurrentFrame();
  }
});

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  cancelClip();
  heroStage.destroy();
  timeline.destroy();
  inspector.destroy();
  releaseVideo(store.getState().video);
});

fileInput.disabled = false;
dropzoneCtaEl.disabled = false;
requireElement<HTMLButtonElement>('#project-tools-button').disabled = false;
