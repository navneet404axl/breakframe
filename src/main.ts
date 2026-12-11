import { mountFilmstripTimeline } from './ui/filmstripTimeline';
import { mountHeroStage } from './ui/heroStage';
import { mountInspectorRail } from './ui/inspectorRail';
import {
  buildVariantRenderConfig,
  createDefaultVariants,
  createStudioStore,
  MOTION_HOOKS,
  PALETTES,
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
  renderCinemaFrame,
  type VariantRenderConfig,
} from './utils/breakframeEngine';

const THUMB_WIDTH = 720;
const THUMB_HEIGHT = 1280;
const REGEN_DEBOUNCE_MS = 320;
const INITIAL_VARIANT_PROGRESS = [85, 95, 100] as const;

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

function buildDownloadName(fileName: string, variantId: VariantId): string {
  const stem = fileName.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || 'clip';
  return `${stem}-breakframe-${variantId}.webm`;
}

function triggerWebmDownload(fileName: string, variantId: VariantId, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = buildDownloadName(fileName, variantId);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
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
const switcherButtons = [...document.querySelectorAll<HTMLButtonElement>('.header-switcher .switcher-btn')];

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
let detectTrickleTimer: number | undefined;
let isInitialExtraction = false;
const manualExportInFlight = new Set<VariantId>();
let dragDepth = 0;

function stopDetectTrickle(): void {
  if (detectTrickleTimer !== undefined) {
    window.clearInterval(detectTrickleTimer);
    detectTrickleTimer = undefined;
  }
}

function cancelBackgroundWork(): void {
  if (debounceTimer !== undefined) {
    window.clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  exportController?.abort();
  exportController = undefined;
}

function selectVariant(id: VariantId): void {
  const prevId = store.getState().activeVariantId;
  if (prevId !== id) {
    store.setState({ activeVariantId: id });
  }
  if (store.getState().video && !store.getState().isAnalyzing) {
    heroStage.replayImpact();
  }
}

const heroStage = mountHeroStage(heroStageMount, store);
const timeline = mountFilmstripTimeline(timelineMount, store);
const inspector = mountInspectorRail(inspectorMount, store, {
  onSelectVariant(id) {
    selectVariant(id);
  },
  onHeadlineChange(id, sfxText) {
    store.updateVariant(id, { sfxText });
    const state = store.getState();
    if (state.video && !state.isPlaying) {
      heroStage.renderCurrentFrame();
    }
  },
  onPaletteChange(paletteId) {
    if (!PALETTES.some((palette) => palette.id === paletteId)) return;
    if (store.getState().activePaletteId === paletteId) return;
    store.setState({ activePaletteId: paletteId });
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
    void handleExportVariant(id);
  },
});

async function renderVariantThumbnails(
  video: HTMLVideoElement,
  variants: readonly StudioVariant[],
  signal: AbortSignal,
  onVariantRendered?: (completedIndex: number, total: number) => void,
): Promise<boolean> {
  let didSeek = false;
  for (let i = 0; i < variants.length; i += 1) {
    const variant = variants[i];
    signal.throwIfAborted();
    const state = store.getState();
    if (state.video !== video) return didSeek;

    const config = buildVariantRenderConfig(state, variant, false);
    const { sourceImpactSec } = createCinemaTiming(video.duration, config);
    const cached = impactFrameCache.get(variant.id);
    let impactCanvas: HTMLCanvasElement;

    if (cached && cached.timeSec === sourceImpactSec) {
      impactCanvas = cached.canvas;
    } else {
      impactCanvas = await captureCinemaImpact(video, config, signal);
      signal.throwIfAborted();
      impactFrameCache.set(variant.id, { timeSec: sourceImpactSec, canvas: impactCanvas });
      didSeek = true;
    }

    renderCinemaFrame(offscreenCtx!, video, config, 0.33, impactCanvas);
    const thumbnailDataUrl = offscreenCanvas.toDataURL('image/jpeg', 0.9);
    store.updateVariant(variant.id, { thumbnailDataUrl });
    onVariantRendered?.(i, variants.length);
  }
  return didSeek;
}

async function runBackgroundExports(
  video: HTMLVideoElement,
  variantsToExport: readonly StudioVariant[],
  signal: AbortSignal,
): Promise<void> {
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

function getDirtyVariants(state: StudioState): StudioVariant[] {
  return state.variants.filter((variant) => {
    const key = getVariantConfigKey(buildVariantRenderConfig(state, variant, false));
    return renderedConfigKeys[variant.id] !== key || !variant.thumbnailDataUrl || !variant.exportBlob;
  });
}

async function regenerateDirtyVariants(): Promise<void> {
  const state = store.getState();
  const video = state.video;
  if (!video) return;

  const dirty = getDirtyVariants(state);
  if (dirty.length === 0) {
    store.setState({ status: 'ready', statusMessage: 'Ready' });
    return;
  }

  exportController?.abort();
  const job = new AbortController();
  exportController = job;

  try {
    store.setState({ status: 'rendering', statusMessage: 'Rendering' });
    const didSeek = await renderVariantThumbnails(video, dirty, job.signal);
    job.signal.throwIfAborted();
    if (store.getState().video !== video) return;

    if (didSeek && !store.getState().isPlaying) {
      heroStage.renderCurrentFrame();
    }

    await runBackgroundExports(video, dirty, job.signal);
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

  for (const variant of state.variants) {
    const key = getVariantConfigKey(buildVariantRenderConfig(state, variant, false));
    if (renderedConfigKeys[variant.id] !== key && (variant.exportBlob || variant.isExporting || variant.exportProgress)) {
      store.updateVariant(variant.id, {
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

async function handleExportVariant(id: VariantId): Promise<void> {
  const state = store.getState();
  const video = state.video;
  if (!video) return;

  const variant = state.variants.find((item) => item.id === id);
  if (!variant) return;

  const config = buildVariantRenderConfig(state, variant, false);
  const configKey = getVariantConfigKey(config);

  if (variant.exportBlob && renderedConfigKeys[id] === configKey) {
    triggerWebmDownload(state.fileName, id, variant.exportBlob);
    return;
  }

  if (manualExportInFlight.has(id)) return;
  manualExportInFlight.add(id);
  cancelBackgroundWork();

  store.updateVariant(id, {
    isExporting: true,
    exportProgress: 0,
    exportError: undefined,
  });
  store.setState({ status: 'rendering', statusMessage: 'Rendering' });

  try {
    const blob = await exportVariantWebm(video, config, (pct) => {
      if (store.getState().video !== video) return;
      store.updateVariant(id, { isExporting: true, exportProgress: pct });
    });

    const latestState = store.getState();
    if (latestState.video !== video) return;

    const latestVariant = latestState.variants.find((item) => item.id === id);
    const latestKey = latestVariant
      ? getVariantConfigKey(buildVariantRenderConfig(latestState, latestVariant, false))
      : '';

    if (latestKey !== configKey) {
      scheduleRegeneration();
      return;
    }

    renderedConfigKeys[id] = configKey;
    store.updateVariant(id, {
      isExporting: false,
      exportProgress: 100,
      exportBlob: blob,
      exportError: undefined,
    });
    triggerWebmDownload(latestState.fileName, id, blob);

    const remaining = getDirtyVariants(store.getState());
    if (remaining.length > 0) {
      const bgJob = new AbortController();
      exportController = bgJob;
      void runBackgroundExports(video, remaining, bgJob.signal);
    } else {
      store.setState({ status: 'ready', statusMessage: 'Ready' });
    }
  } catch (error) {
    if (store.getState().video !== video) return;
    const message = formatError(error);
    store.updateVariant(id, {
      isExporting: false,
      exportError: message,
    });
    store.setState({
      status: 'error',
      statusMessage: 'Export error',
      errorMessage: message,
    });
  } finally {
    manualExportInFlight.delete(id);
  }
}

async function openClip(file: File): Promise<void> {
  analysisController?.abort();
  analysisController = undefined;
  stopDetectTrickle();
  cancelBackgroundWork();
  impactFrameCache.clear();
  renderedConfigKeys = {};
  manualExportInFlight.clear();
  isInitialExtraction = true;

  const previousVideo = store.getState().video;
  store.setState({
    video: null,
    fileName: file.name,
    resolution: null,
    duration: 0,
    motionType: null,
    dominantColorName: '',
    detectedPeakTimeSec: 0,
    peakTimeSec: 0,
    impactX: 0.5,
    impactY: 0.5,
    variants: createDefaultVariants(),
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

  try {
    loadedVideo = await loadSafeVideo(file);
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

    const analysis = await detectPeakAndCentroid(loadedVideo, job.signal);
    stopDetectTrickle();
    job.signal.throwIfAborted();

    const hooks = MOTION_HOOKS[analysis.motionType];
    const defaults = createDefaultVariants();
    const initialVariants: [StudioVariant, StudioVariant, StudioVariant] = [
      { ...defaults[0], sfxText: hooks[0] },
      { ...defaults[1], sfxText: hooks[1] },
      { ...defaults[2], sfxText: hooks[2] },
    ];

    const video = loadedVideo;
    loadedVideo = undefined;

    store.setState({
      video,
      fileName: file.name,
      resolution: { width: video.videoWidth, height: video.videoHeight },
      duration: video.duration,
      motionType: analysis.motionType,
      dominantColorName: analysis.dominantColorName,
      detectedPeakTimeSec: analysis.peakTimeSec,
      peakTimeSec: analysis.peakTimeSec,
      impactX: analysis.impactX,
      impactY: analysis.impactY,
      variants: initialVariants,
      motionCurve: analysis.timeline,
      playheadSec: analysis.peakTimeSec,
      isPlaying: false,
      isComparingRaw: false,
      isAnalyzing: true,
      analysisStep: 'rendering',
      analysisProgress: 65,
      analysisLabel: 'Rendering 3 variants',
      status: 'rendering',
      statusMessage: 'Rendering',
      errorMessage: null,
    });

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

    isInitialExtraction = false;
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

    heroStage.replayImpact();
    void runBackgroundExports(video, store.getState().variants, bgJob.signal);
  } catch (error) {
    stopDetectTrickle();
    if (loadedVideo) {
      releaseVideo(loadedVideo);
    }
    isInitialExtraction = false;
    if (job.signal.aborted) return;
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

  for (const btn of switcherButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.variant === state.activeVariantId));
  }

  if (hasClip && state.resolution) {
    clipMetaBadgeEl.hidden = false;
    clipMetaBadgeEl.textContent = `${state.resolution.width}×${state.resolution.height} · ${state.duration.toFixed(1)}s`;
  } else {
    clipMetaBadgeEl.hidden = true;
    clipMetaBadgeEl.textContent = '';
  }
}

function hasVariantConfigChanged(state: StudioState, prevState: StudioState): boolean {
  if (state.peakTimeSec !== prevState.peakTimeSec) return true;
  if (state.impactX !== prevState.impactX) return true;
  if (state.impactY !== prevState.impactY) return true;
  if (state.activePaletteId !== prevState.activePaletteId) return true;
  if (state.showWatermark !== prevState.showWatermark) return true;
  return state.variants.some((variant, index) => variant.sfxText !== prevState.variants[index].sfxText);
}

syncShell(store.getState());
store.subscribe((state, prevState) => {
  syncShell(state);

  if (
    state.video &&
    prevState.video === state.video &&
    !isInitialExtraction &&
    hasVariantConfigChanged(state, prevState)
  ) {
    scheduleRegeneration();
  }
});

for (const btn of switcherButtons) {
  btn.addEventListener('click', () => {
    const id = btn.dataset.variant as VariantId | undefined;
    if (id === 'A' || id === 'B' || id === 'C') {
      selectVariant(id);
    }
  });
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) {
    void openClip(file);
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
    void openClip(file);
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
  stopDetectTrickle();
  analysisController?.abort();
  cancelBackgroundWork();
  heroStage.destroy();
  timeline.destroy();
  inspector.destroy();
  releaseVideo(store.getState().video);
});
