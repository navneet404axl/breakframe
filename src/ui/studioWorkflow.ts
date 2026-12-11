import {
  fingerprintCreative, sameBrandKitRevision, sameProjectClipRevision,
  type BrandKit, type BrandLook, type CreativeProject, type CreativeSnapshot, type Project,
} from '../../backend/base44/shared/contracts/project.ts';
import type { CaptureReceipt } from '../../backend/base44/shared/contracts/capture.ts';
import type { PublicBallot } from '../../backend/base44/shared/contracts/voting.ts';
import type { ServiceResult } from '../contracts/services';
import { brandGuardrails } from '../features/brand/guardrails';
import { guardCreativeEdits } from '../features/brand/creative';
import { mountStudioPairing } from '../features/capture/studioPairing';
import { buildDirectedCreative, buildLocalCreative } from '../features/director/creative';
import { preparePeakPreview } from '../features/director/frame';
import { createDirectorRequests } from '../features/director/requests';
import { mountResults } from '../features/results/results';
import { liveConfigured, liveServices, publicStudioOrigin } from '../integrations/base44/browser';
import { MAX_PRIVATE_VIDEO_BYTES } from '../integrations/base44/privateUpload';
import { LOCAL_KITS, localBallotUrl, localServices } from '../integrations/local/studio';
import { loadSafeVideo, preloadCinemaLogo } from '../utils/breakframeEngine';
import type { PeakDetectionResult } from '../utils/engine/types';
import { authoringChanged, creativeEdits, lookFromKit, studioCreativeFields } from './studioCreative';
import { PALETTES, type StudioStore, type VariantId } from './state';
import '../features/capture/capture.css';

export interface StudioSource {
  readonly media: File | HTMLVideoElement;
  readonly name: string;
  readonly kit: BrandKit;
  readonly look: BrandLook;
  readonly logoUrl?: string;
  readonly restored?: CreativeSnapshot;
}

interface WorkflowOptions {
  readonly store: StudioStore;
  readonly projectTools: HTMLElement;
  readonly projectButton: HTMLButtonElement;
  readonly inspector: HTMLElement;
  readonly openClip: (source: StudioSource) => Promise<PeakDetectionResult | undefined>;
  readonly cancelClip: () => void;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function message(result: Exclude<ServiceResult<unknown>, { status: 'ready' }>): string {
  return result.status === 'failed' ? result.error.message : result.reason;
}

function storageRead(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function storageWrite(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* The project URL still identifies the draft. */ }
}

function relinquishVideo(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute('src');
  video.load();
}

async function loadStoredVideo(source: string | Blob, signal?: AbortSignal): Promise<HTMLVideoElement> {
  if (typeof source !== 'string') return loadSafeVideo(source, signal);
  const local = source.startsWith('blob:');
  const timeout = AbortSignal.timeout(25_000);
  const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let blob: Blob;
  try {
    // A private URL may expire while a clip is open. Read it once so the
    // preview, thumbnails, and export decoders can share a local object URL.
    const response = await fetch(source, { credentials: 'omit', signal: downloadSignal });
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_PRIVATE_VIDEO_BYTES) {
      throw new Error('The saved clip could not be downloaded.');
    }
    blob = await response.blob();
    if (blob.size === 0 || blob.size > MAX_PRIVATE_VIDEO_BYTES) throw new Error('Invalid saved clip size.');
  } catch {
    signal?.throwIfAborted();
    throw new Error('The saved clip could not be downloaded. Reopen the project or import the original video.');
  } finally {
    if (local) URL.revokeObjectURL(source);
  }
  return loadSafeVideo(blob, signal);
}

export function mountStudioWorkflow({ store, projectTools, projectButton, inspector, openClip, cancelClip }: WorkflowOptions) {
  const url = new URL(location.href);
  const live = url.searchParams.get('mode') === 'live';
  const services = live ? liveServices : localServices;
  const voting = services.voting;
  const projectKey = live ? 'breakframe:last-live-project' : 'breakframe:last-local-project';
  const sessionKey = (projectId: string) => `breakframe:vote:${projectId}`;
  let scope = new AbortController();
  let project: Project | null = null;
  let kits = LOCAL_KITS;
  let kit = kits[0];
  let connected = !live;
  let fileToSave: File | null = null;
  let loading = false;
  let writing = false;
  let applying = false;
  let editVersion = 0;
  let savedVersion = -1;
  let preview = '';
  let ballot: PublicBallot | null = null;
  let oasisConnection: ServiceResult<true> | null = null;
  let oasisSending = false;
  let oasisError = '';
  const requestIds = new Map<string, { basis: string; id: string }>();

  const projectCard = element('section', undefined, 'studio-workflow-card');
  const projectTitle = element('h2', live ? 'Base44 project' : 'Local project');
  const storageLabel = element('p', live ? 'Base44 storage' : 'Browser storage', 'studio-workflow-note');
  const saveStatus = element('p', live ? 'Connecting to Base44…' : 'Saved in this browser.', 'studio-workflow-note');
  saveStatus.setAttribute('role', 'status');
  const projectActions = element('div', undefined, 'studio-workflow-row');
  const signIn = button('Sign in to Base44', () => {
    const result = liveServices.signIn(new URL(location.href));
    if (result.status !== 'ready') saveStatus.textContent = message(result);
  });
  signIn.hidden = true;
  const switchMode = element('a', live ? 'Use local studio' : 'Use Base44');
  switchMode.href = live ? '/studio' : '/studio?mode=live';
  switchMode.hidden = !live && !liveConfigured;
  const saveButton = button('Save project', write(async () => { await saveCreative(); }));
  projectActions.append(saveButton, signIn, switchMode);
  const captureHost = element('div');
  projectCard.append(projectTitle, storageLabel, saveStatus, projectActions, captureHost);
  projectTools.append(projectCard);

  const creativeCard = element('section', undefined, 'studio-workflow-card');
  const kitSelect = element('select');
  kitSelect.setAttribute('aria-label', 'Brand kit');
  const directionButton = button(live ? 'Request AI direction' : 'Apply local suggestions', () => void direct());
  const directionStatus = element('p', live ? 'AI direction is ready for a saved clip.' : 'Local motion presets.', 'studio-workflow-note');
  directionStatus.setAttribute('role', 'status');
  const approval = button('Brand Lead Approve', write(approve));
  const approvalStatus = element('p', 'Awaiting brand approval.', 'studio-workflow-note');
  approvalStatus.setAttribute('role', 'status');
  const oasisReview = button('Send to Oasis', write(sendOasisReview));
  const oasisStatus = element('p', undefined, 'studio-workflow-note');
  oasisStatus.setAttribute('role', 'status');
  const openVote = button(live ? 'Open voting' : 'Open demo voting', write(publishBallot));
  const closeVote = button('Close voting', write(closeBallot));
  const demoLink = element('a', 'Open demo ballot');
  demoLink.target = '_blank';
  demoLink.rel = 'noopener';
  const creativeActions = element('div', undefined, 'studio-workflow-row');
  creativeActions.append(approval, oasisReview, openVote, closeVote, demoLink);
  const directionTools = element('div', undefined, 'studio-workflow-row');
  directionTools.append(kitSelect, directionButton);
  creativeCard.append(element('h2', 'Creative direction'), directionTools, directionStatus, creativeActions, approvalStatus, oasisStatus);
  inspector.append(creativeCard);

  const results = mountResults(inspector, { service: voting, publicOrigin: live ? publicStudioOrigin : null });
  const director = createDirectorRequests(liveServices.director, () => project?.clip && preview
    ? { basis: project, targetKit: kit, editVersion } : null);
  let directionRun: AbortController | null = null;

  const capture = mountStudioPairing(captureHost, {
    captures: services.captures,
    uploads: services.uploads,
    publicOrigin: publicStudioOrigin,
    localBrowser: !live,
    loadVideo: loadStoredVideo,
    getCurrentRevision: () => project,
    beforePair: preparePairing,
    onReady: (receipt, video) => { void acceptCapture(receipt, video); },
  });

  projectButton.addEventListener('click', () => toggleTools(projectTools.hidden));
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || projectTools.hidden) return;
    toggleTools(false);
    projectButton.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (projectTools.hidden || !(event.target instanceof Node)) return;
    if (projectTools.contains(event.target) || projectButton.contains(event.target)) return;
    toggleTools(false);
  });
  kitSelect.addEventListener('change', write(selectKit));

  function button(text: string, onClick: () => void) {
    const node = element('button', text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function toggleTools(open: boolean) {
    projectTools.hidden = !open;
    projectButton.setAttribute('aria-expanded', String(open));
  }

  function renderKits() {
    const available = kits.map((item) => {
      const option = element('option', item.brandName);
      option.value = item.kitId;
      return option;
    });
    const matchesProject = !project || sameBrandKitRevision(project, kit);
    if (!matchesProject) {
      const prompt = element('option', 'Choose a current brand kit');
      prompt.value = '';
      prompt.disabled = true;
      available.unshift(prompt);
    }
    kitSelect.replaceChildren(...available);
    kitSelect.value = matchesProject ? kit.kitId : '';
  }

  function approvedProject(): CreativeProject | null {
    return project?.status === 'creative_ready' && !!project.approval && savedVersion === editVersion
      && !loading ? project : null;
  }

  function render() {
    const state = store.getState();
    const approved = approvedProject();
    const readyClip = !!state.video && !state.isAnalyzing && !loading;
    const canWrite = readyClip && connected && !writing;
    saveButton.disabled = !canWrite || (!project?.clip && !fileToSave);
    directionButton.disabled = !readyClip || !preview || !!directionRun || (live && (!project?.clip || writing));
    kitSelect.disabled = loading || writing || state.isAnalyzing;
    approval.disabled = !canWrite || (!project?.clip && !fileToSave)
      || !!approved || state.variants.some((variant) => !variant.copy.finalSfx?.trim());
    openVote.disabled = !approved || writing || ballot?.status === 'open';
    closeVote.disabled = ballot?.status !== 'open' || writing;
    closeVote.hidden = ballot?.status !== 'open';
    demoLink.hidden = live || ballot?.status !== 'open';
    if (!live && ballot?.status === 'open') demoLink.href = localBallotUrl(ballot.session).href;
    else demoLink.removeAttribute('href');
    approvalStatus.textContent = approved
      ? 'Approved by Brand Lead' : (state.video && savedVersion !== editVersion ? 'Changes need Brand Lead approval.' : 'Awaiting brand approval.');
    const oasisSynced = !!approved && approved.approval!.fingerprint === approved.oasisSyncedFingerprint;
    oasisReview.hidden = !live || oasisConnection?.status !== 'ready';
    oasisReview.disabled = !approved || writing || oasisSynced;
    if (!live) oasisStatus.textContent = 'Oasis unavailable in Local Studio.';
    else if (!connected) oasisStatus.textContent = 'Sign in to check Oasis access.';
    else if (oasisSending) oasisStatus.textContent = 'Sending the approved creative to Oasis…';
    else if (oasisSynced) oasisStatus.textContent = 'This creative was sent to Oasis for review.';
    else if (oasisError) oasisStatus.textContent = oasisError;
    else if (!oasisConnection) oasisStatus.textContent = 'Checking Oasis access…';
    else if (oasisConnection.status !== 'ready') oasisStatus.textContent = message(oasisConnection);
    else oasisStatus.textContent = approved ? 'Ready to send the approved cuts to Oasis.' : 'Brand Lead approval is required to send to Oasis.';
    results.update({
      mode: live ? 'live' : 'demo',
      displayedCreative: approved && {
        projectId: approved.projectId, creativeRevision: approved.creativeRevision, fingerprint: approved.approval!.fingerprint,
      },
      ballot,
      director: state.director,
    });
  }

  function write(action: () => Promise<unknown>): () => void {
    return () => {
      if (writing || loading) return;
      const active = scope;
      writing = true;
      render();
      void action().catch((error: unknown) => {
        if (active === scope) saveStatus.textContent = error instanceof Error ? error.message : 'The project operation failed.';
      }).finally(() => {
        if (active !== scope) return;
        writing = false;
        render();
      });
    };
  }

  function rememberProject(value: Project) {
    project = value;
    const next = new URL(location.href);
    next.searchParams.set('project', value.projectId);
    history.replaceState(history.state, '', next);
    storageWrite(projectKey, value.projectId);
    projectTitle.textContent = value.title;
  }

  function requestId(operation: string, basis: string): string {
    const previous = requestIds.get(operation);
    if (previous?.basis === basis) return previous.id;
    const id = crypto.randomUUID();
    requestIds.set(operation, { basis, id });
    return id;
  }

  function retireBallot() {
    const previous = ballot;
    ballot = null;
    if (previous) {
      storageWrite(sessionKey(previous.session.projectId), null);
      if (previous.status === 'open') void voting.closeSession(previous.session).catch(() => undefined);
    }
  }

  function cancelDirection(): boolean {
    const pending = directionRun;
    directionRun = null;
    pending?.abort();
    director.invalidate();
    return pending !== null;
  }

  function newContext(): AbortController {
    scope.abort();
    scope = new AbortController();
    cancelClip();
    capture.controller.stop();
    retireBallot();
    project = null;
    preview = '';
    fileToSave = null;
    writing = false;
    oasisSending = false;
    oasisError = '';
    loading = true;
    requestIds.clear();
    editVersion++;
    savedVersion = -1;
    cancelDirection();
    directionStatus.textContent = live ? 'AI direction is ready for a saved clip.' : 'Local motion presets.';
    render();
    return scope;
  }

  async function prepareBrand(active: AbortController, look: BrandLook): Promise<{ look: BrandLook; logoUrl?: string }> {
    if (!look.logoAssetId) return { look };
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(8000)]);
    try {
      const asset = await services.uploads.getAssetSource(look.logoAssetId, { signal });
      if (asset.status === 'ready' && asset.value.assetId === look.logoAssetId) {
        signal.throwIfAborted();
        const logoUrl = asset.value.url;
        await Promise.race([
          preloadCinemaLogo(logoUrl),
          new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
        ]);
        if (!signal.aborted) return { look, logoUrl };
      }
    } catch { /* The name watermark stands in for an unavailable logo. */ }
    return { look: { ...look, logoAssetId: null } };
  }

  async function makeProject(title: string, active: AbortController): Promise<Project | null> {
    const result = await services.projects.createProject({
      title, requestId: requestId('create', `${kit.kitId}/${kit.kitRevision}/${title}`),
      kit: { kitId: kit.kitId, kitRevision: kit.kitRevision },
    }, { signal: active.signal });
    if (active !== scope) return null;
    if (result.status !== 'ready') { saveStatus.textContent = message(result); return null; }
    return result.value;
  }

  async function preparePairing(): Promise<boolean> {
    await connection;
    if (writing || loading || !connected) return false;
    if (project) return true;
    const active = scope;
    writing = true;
    try {
      const draft = await makeProject('Phone capture', active);
      if (!draft || active !== scope) return false;
      rememberProject(draft);
      return true;
    } finally {
      if (active === scope) {
        writing = false;
        render();
      }
    }
  }

  async function storeFile(file: File, active: AbortController): Promise<Project | null> {
    if (project?.clip) return project;
    const draft = project ?? await makeProject(file.name, active);
    if (!draft || active !== scope) return null;
    project = draft;
    const uploaded = await services.uploads.uploadLocalClip({
      expected: draft, file, requestId: requestId('clip', draft.projectId),
    }, { signal: active.signal });
    if (active !== scope) return null;
    if (uploaded.status !== 'ready') {
      saveStatus.textContent = message(uploaded);
      return null;
    }
    const result = await services.projects.getProject(draft.projectId, { signal: active.signal });
    if (active !== scope) return null;
    if (result.status !== 'ready') {
      saveStatus.textContent = message(result);
      return null;
    }
    if (!sameProjectClipRevision(result.value, uploaded.value.current)) {
      saveStatus.textContent = 'A newer clip was saved. Reopen the project to restore it.';
      return null;
    }
    rememberProject(result.value);
    fileToSave = null;
    return result.value;
  }

  async function importFile(file: File): Promise<void> {
    const active = newContext();
    fileToSave = file;
    projectTitle.textContent = file.name;
    try {
      await connection;
      if (active !== scope) return;
      saveStatus.textContent = connected ? 'Saving source clip…' : 'The clip can be edited and exported locally.';
      const brand = await prepareBrand(active, lookFromKit(kit));
      if (active !== scope) return;
      const [analyzed, stored] = await Promise.all([
        openClip({ media: file, name: file.name, kit, ...brand }),
        connected ? storeFile(file, active) : Promise.resolve(null),
      ]);
      if (active !== scope || !analyzed) return;
      preview = analyzed.previewDataUrl;
      if (stored) saveStatus.textContent = 'Source saved. Save the creative to keep your edits.';
    } catch (error) {
      if (active === scope) saveStatus.textContent = error instanceof Error ? error.message : 'The clip could not be opened.';
    } finally {
      if (active === scope) {
        loading = false;
        render();
      }
    }
  }

  async function openProject(value: Project, active: AbortController, acceptedVideo?: HTMLVideoElement) {
    const selected = kits.find((candidate) => sameBrandKitRevision(value, candidate))
      ?? kits.find((candidate) => candidate.kitId === value.kitId);
    if (selected) kit = selected;
    rememberProject(value);
    renderKits();
    if (!value.clip) return;

    const sameKit = sameBrandKitRevision(value, kit);
    const restored = sameKit ? value.creative ?? undefined : undefined;
    const brand = await prepareBrand(active, restored?.look ?? lookFromKit(kit));
    if (active !== scope) return;
    let media: StudioSource['media'] | undefined = acceptedVideo;
    if (!media && !live) media = await localServices.readFile(value.clip.assetId);
    if (!media && live) {
      const asset = await services.uploads.getAssetSource(value.clip.assetId, { signal: active.signal });
      if (active !== scope) return;
      if (asset.status !== 'ready') throw new Error(message(asset));
      media = await loadStoredVideo(asset.value.url, active.signal);
      if (active !== scope) {
        relinquishVideo(media);
        return;
      }
    }
    if (active !== scope) return;
    if (!media) throw new Error('The saved video is unavailable in this browser.');
    const analyzed = await openClip({ media, name: value.clip.fileName, kit, restored, ...brand });
    if (active !== scope) return;
    if (!analyzed) {
      saveStatus.textContent = store.getState().errorMessage ?? 'The saved video could not be opened.';
      return;
    }
    preview = analyzed.previewDataUrl;
    const restoredCreative = value.status === 'creative_ready' && restored && brand.look.logoAssetId === restored.look.logoAssetId;
    if (restoredCreative) {
      const effective = guardCreativeEdits(creativeEdits(store.getState()), kit);
      const sameFingerprint = await fingerprintCreative({ ...value, creative: effective }) === await fingerprintCreative(value);
      if (active !== scope) return;
      if (sameFingerprint) {
        savedVersion = editVersion;
        directionStatus.textContent = restored.director ? 'Saved AI direction.' : 'Local motion presets.';
        if (value.approval) await restoreBallot(value, active);
      }
    }
    if (active === scope) saveStatus.textContent = savedVersion === editVersion
      ? 'Saved project restored.' : 'Source restored. Save the current creative to keep these settings.';
  }

  async function restoreBallot(value: CreativeProject, active: AbortController) {
    const remembered = storageRead(sessionKey(value.projectId));
    const stored = !live
      ? await localServices.currentBallot(value.projectId)
      : remembered ? await voting.getBallot({ projectId: value.projectId, voteSessionId: remembered }, { signal: active.signal }) : null;
    const candidate = stored && ('status' in stored && stored.status === 'ready' ? stored.value : ('session' in stored ? stored : null));
    if (active === scope && candidate?.session.fingerprint === value.approval?.fingerprint
      && candidate?.session.creativeRevision === value.creativeRevision) ballot = candidate;
  }

  async function acceptCapture(receipt: CaptureReceipt, video: HTMLVideoElement) {
    if (!project || !sameProjectClipRevision(receipt.previous, project)) {
      relinquishVideo(video);
      return;
    }
    const active = newContext();
    saveStatus.textContent = 'Opening captured clip…';
    let passedToStudio = false;
    try {
      const result = await services.projects.getProject(receipt.current.projectId, { signal: active.signal });
      if (active !== scope) return;
      if (result.status !== 'ready') throw new Error(message(result));
      if (!sameProjectClipRevision(result.value, receipt.current) || result.value.clip?.assetId !== receipt.clip.assetId) {
        throw new Error('A newer clip replaced this capture.');
      }
      passedToStudio = true;
      await openProject(result.value, active, video);
      if (active === scope) toggleTools(false);
    } catch (error) {
      if (active === scope) saveStatus.textContent = error instanceof Error ? error.message : 'The captured clip could not be opened.';
    } finally {
      if (!passedToStudio || store.getState().video !== video) relinquishVideo(video);
      if (active === scope) {
        loading = false;
        render();
      }
    }
  }

  async function saveCreative(): Promise<CreativeProject | null> {
    const active = scope;
    if (!connected || !store.getState().video) return null;
    if (!project?.clip && fileToSave) await storeFile(fileToSave, active);
    if (active !== scope || !project?.clip) return null;
    if (project.status === 'creative_ready' && savedVersion === editVersion) return project;
    if (!sameBrandKitRevision(project, kit)) {
      saveStatus.textContent = 'Choose a current brand kit before saving.';
      return null;
    }
    const version = editVersion;
    const edits = creativeEdits(store.getState());
    capture.controller.stop();
    saveStatus.textContent = 'Saving creative…';
    const result = await services.projects.saveCreative({
      expected: project, creative: edits, requestId: requestId('save', `${project.projectRevision}/${version}`),
    }, { signal: active.signal });
    if (active !== scope) return null;
    if (result.status !== 'ready') {
      saveStatus.textContent = message(result);
      return null;
    }
    rememberProject(result.value);
    const localCreative = guardCreativeEdits(edits, kit);
    const identical = await fingerprintCreative({ ...result.value, creative: localCreative }) === await fingerprintCreative(result.value);
    if (active !== scope) return null;
    if (!identical) {
      savedVersion = -1;
      saveStatus.textContent = 'The saved render differs from the current studio. Reopen the project before approval.';
      return null;
    }
    savedVersion = version;
    saveStatus.textContent = editVersion === version ? 'Creative saved.' : 'New edits are ready to save.';
    return editVersion === version ? result.value : null;
  }

  function markEdited() {
    editVersion++;
    oasisError = '';
    if (cancelDirection()) directionStatus.textContent = 'Creative edited. Request a fresh AI direction.';
    capture.controller.stop();
    retireBallot();
    if (project?.clip) saveStatus.textContent = 'Unsaved creative changes.';
  }

  function applyCreative(snapshot: CreativeSnapshot) {
    applying = true;
    try {
      store.setState(studioCreativeFields(snapshot, store.getState()));
    } finally {
      applying = false;
    }
  }

  async function selectKit() {
    const selected = kits.find((item) => item.kitId === kitSelect.value);
    if (!selected) return;
    if (sameBrandKitRevision(kit, selected) && (!project || sameBrandKitRevision(project, selected))) return;
    const active = scope;
    const directionWasPending = cancelDirection();
    const previousDirection = directionStatus.textContent;
    renderKits();
    directionStatus.textContent = `Switching to ${selected.brandName}…`;
    capture.controller.stop();
    if (project && !sameBrandKitRevision(project, selected)) {
      const outcome = await services.projects.selectBrandKit({
        expected: project, kit: selected, requestId: crypto.randomUUID(),
      }, { signal: active.signal });
      if (active !== scope) return;
      if (outcome.status !== 'ready') {
        saveStatus.textContent = message(outcome);
        directionStatus.textContent = directionWasPending ? 'Request direction again for the current kit.' : previousDirection;
        return;
      }
      rememberProject(outcome.value);
    }
    const brand = await prepareBrand(active, lookFromKit(selected));
    if (active !== scope) return;
    kit = selected;
    applying = true;
    try {
      store.setState((state) => ({
        ...state, brandLook: brand.look, logoUrl: brand.logoUrl, activePaletteId: 'kit', director: null,
        variants: state.variants.map((variant) => ({
          ...variant, copy: brandGuardrails.reviewCopy(variant.copy.draftSfx, selected), directorNote: null,
        })) as typeof state.variants,
      }));
    } finally {
      applying = false;
    }
    directionStatus.textContent = live ? 'Request direction for the selected kit.' : 'Local motion presets.';
    markEdited();
    renderKits();
  }

  async function approve() {
    const active = scope;
    const version = editVersion;
    const saved = await saveCreative();
    if (!saved || active !== scope || version !== editVersion) return;
    const fingerprint = await fingerprintCreative(saved);
    if (active !== scope || version !== editVersion) return;
    const result = await services.projects.approveCreative({
      expected: saved, fingerprint, requestId: requestId('approve', fingerprint),
    }, { signal: active.signal });
    if (active !== scope) return;
    if (result.status !== 'ready') { saveStatus.textContent = message(result); return; }
    rememberProject(result.value);
    if (version === editVersion) saveStatus.textContent = 'Brand approval saved.';
  }

  async function sendOasisReview() {
    const approved = approvedProject();
    if (!approved?.approval || oasisConnection?.status !== 'ready') return;
    const active = scope;
    const version = editVersion;
    const { fingerprint } = approved.approval;
    oasisSending = true;
    oasisError = '';
    render();
    try {
      const result = await liveServices.oasis.send({
        expected: approved, fingerprint, requestId: requestId('oasis', `${fingerprint}/${approved.projectRevision}`),
      }, { signal: AbortSignal.any([active.signal, AbortSignal.timeout(18_000)]) });
      if (active !== scope) return;
      if (result.status === 'ready') rememberProject(result.value);
      else if (version === editVersion) oasisError = message(result);
    } finally {
      if (active === scope) oasisSending = false;
    }
  }

  async function publishBallot() {
    const approved = approvedProject();
    if (!approved?.approval) return;
    const active = scope;
    const version = editVersion;
    const result = await voting.openSession({
      expected: approved, fingerprint: approved.approval.fingerprint, requestId: crypto.randomUUID(),
    }, { signal: active.signal });
    if (result.status !== 'ready') {
      if (active === scope) saveStatus.textContent = message(result);
      return;
    }
    if (active !== scope || version !== editVersion) {
      void voting.closeSession(result.value.session).catch(() => undefined);
      return;
    }
    ballot = result.value;
    storageWrite(sessionKey(approved.projectId), ballot.session.voteSessionId);
  }

  async function closeBallot() {
    if (!ballot) return;
    const active = scope;
    const closing = ballot;
    const result = await voting.closeSession(closing.session, { signal: active.signal });
    if (active !== scope || ballot !== closing) return;
    if (result.status === 'ready') ballot = result.value;
    else saveStatus.textContent = message(result);
  }

  async function direct() {
    const active = scope;
    const version = editVersion;
    const state = store.getState();
    if (!state.video || !preview || directionRun || (live && writing)) return;
    const edits = creativeEdits(state);
    if (!live) {
      applyCreative(buildLocalCreative(edits, kit).creative);
      directionStatus.textContent = 'Local motion presets applied.';
      markEdited();
      render();
      return;
    }
    const basis = project;
    if (!basis?.clip) return;
    const attempt = new AbortController();
    directionRun = attempt;
    const isCurrent = () => directionRun === attempt && active === scope && version === editVersion;
    directionStatus.textContent = 'Requesting AI direction…';
    render();
    try {
      const frameJpegBase64 = await preparePeakPreview(preview, attempt.signal);
      if (!isCurrent()) return;
      const result = await director.request({ basis, targetKit: kit, editVersion: version, analysis: edits.analysis, frameJpegBase64 });
      if (!isCurrent()) return;
      if (result.status !== 'ready') { directionStatus.textContent = message(result); return; }
      applyCreative(buildDirectedCreative(edits, result.value, kit).creative);
      markEdited();
      directionStatus.textContent = 'AI direction applied.';
    } catch {
      if (isCurrent()) directionStatus.textContent = 'The peak preview could not be sent.';
    } finally {
      if (active === scope) {
        if (directionRun === attempt) directionRun = null;
        render();
      }
    }
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (!applying && state.video && state.video === previous.video && authoringChanged(state, previous)) {
      markEdited();
      if (state.director) {
        applying = true;
        store.setState({
          director: null,
          variants: state.variants.map((variant) => ({ ...variant, directorNote: null })) as typeof state.variants,
        });
        applying = false;
        directionStatus.textContent = 'Creative edited. Request a fresh AI direction.';
      }
      render();
    } else if (state.video !== previous.video || state.isAnalyzing !== previous.isAnalyzing) render();
  });

  async function connectLive() {
    const signal = AbortSignal.timeout(12000);
    const timedOut = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }));
    const creator = await Promise.race([liveServices.creator.getCreator({ signal }), timedOut]);
    if (!creator) { saveStatus.textContent = 'Base44 connection timed out.'; return; }
    if (creator.status !== 'ready') { saveStatus.textContent = message(creator); return; }
    if (!creator.value) {
      signIn.hidden = false;
      saveStatus.textContent = 'Sign in to save projects and pair a phone.';
      return;
    }
    const available = await liveServices.projects.listBrandKits({ signal });
    const seeded = available.status === 'ready' && available.value.length < 2
      ? await liveServices.seedBrandKits({ signal }) : available;
    if (seeded.status !== 'ready') { saveStatus.textContent = message(seeded); return; }
    if (!seeded.value.length) { saveStatus.textContent = 'Brand kits are unavailable for this creator.'; return; }
    kits = seeded.value;
    kit = kits[0];
    connected = true;
    saveStatus.textContent = 'Connected to Base44.';
    renderKits();
    void liveServices.oasis.status({ signal: AbortSignal.timeout(10_000) }).then((status) => {
      oasisConnection = status;
      render();
    });
  }

  async function initialize() {
    const active = scope;
    await connection;
    if (active !== scope || !connected) { render(); return; }
    const linked = url.searchParams.get('project');
    const id = linked ?? storageRead(projectKey);
    if (!id || (live === id.startsWith('local-'))) { render(); return; }
    // A shared ?project= link opens straight into that project. Otherwise the
    // studio starts on the upload screen and offers the last project to resume.
    if (!linked) { await offerResume(id, active); render(); return; }
    await restoreProject(id, active);
  }

  async function offerResume(id: string, active: AbortController) {
    const resume = document.querySelector<HTMLElement>('#dropzone-resume');
    const resumeButton = document.querySelector<HTMLButtonElement>('#dropzone-resume-btn');
    const resumeName = document.querySelector<HTMLElement>('#dropzone-resume-name');
    if (!resume || !resumeButton || !resumeName) return;
    try {
      const result = await services.projects.getProject(id, { signal: active.signal });
      if (active !== scope || result.status !== 'ready' || !result.value.clip) return;
      resumeName.textContent = result.value.clip.fileName;
      resume.hidden = false;
      resumeButton.onclick = (event) => {
        event.stopPropagation();
        resume.hidden = true;
        void restoreProject(id, scope);
      };
    } catch {
      // No resumable project; the upload screen stays as it is.
    }
  }

  async function restoreProject(id: string, active: AbortController) {
    if (active !== scope) return;
    loading = true;
    saveStatus.textContent = 'Restoring saved project…';
    render();
    try {
      const result = await services.projects.getProject(id, { signal: active.signal });
      if (active !== scope) return;
      if (result.status !== 'ready') { saveStatus.textContent = message(result); return; }
      await openProject(result.value, active);
      if (active === scope && !result.value.clip) saveStatus.textContent = 'Project is ready for a clip.';
    } catch (error) {
      if (active === scope) saveStatus.textContent = error instanceof Error ? error.message : 'Unable to restore the project.';
    } finally {
      if (active === scope) {
        loading = false;
        render();
      }
    }
  }

  kitSelect.value = kit.kitId;
  renderKits();
  render();
  const connection = live ? connectLive().catch(() => { saveStatus.textContent = 'Base44 connection unavailable.'; }) : Promise.resolve();
  void initialize();
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    scope.abort();
    cancelDirection();
    unsubscribe();
    capture.dispose();
    results.dispose();
  });

  return {
    importFile,
    setHeadline(id: VariantId, draft: string) { store.updateVariant(id, { copy: brandGuardrails.reviewCopy(draft, kit) }); },
    setPalette(id: string) {
      const state = store.getState();
      const colors = id === 'kit' ? kit : PALETTES.find((item) => item.id === id);
      if (!colors || id === state.activePaletteId) return;
      store.setState({ activePaletteId: id, brandLook: { ...state.brandLook, primaryHex: colors.primaryHex, accentHex: colors.accentHex } });
    },
  };
}
