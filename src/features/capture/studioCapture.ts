import { matchesCaptureReceipt, type CapturePairing, type CapturePoll, type CaptureReceipt } from '../../../backend/base44/shared/contracts/capture.ts';
import { sameProjectClipRevision, type ProjectClipRevision } from '../../../backend/base44/shared/contracts/project.ts';
import type { CaptureService, ServiceError, ServiceResult, UploadService } from '../../contracts/services.ts';
import { loadSafeVideo } from '../../utils/breakframeEngine.ts';
import { capturePhoneUrl, capturePublicOrigin } from './captureLink.ts';
import { withCaptureDeadline } from './deadline.ts';

const NORMAL_POLL_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const POLL_TIMEOUT_MS = 12_000;
const VIDEO_TIMEOUT_MS = 25_000;

export type StudioCaptureState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly operation: 'pairing' | 'clip' }
  | { readonly status: 'waiting'; readonly link: string; readonly expiresAt: string }
  | { readonly status: 'ready'; readonly receipt: CaptureReceipt }
  | { readonly status: 'failed'; readonly error: ServiceError; readonly retry: 'scheduled' | 'pair' | 'clip' }
  | { readonly status: 'unavailable'; readonly reason: string };

interface CaptureClock {
  now(): number;
  schedule(task: () => void, delayMs: number): () => void;
}

const systemClock: CaptureClock = {
  now: Date.now,
  schedule(task, delayMs) {
    const timer = setTimeout(task, delayMs);
    return () => clearTimeout(timer);
  },
};

export interface StudioCaptureOptions {
  readonly captures: CaptureService;
  readonly uploads: Pick<UploadService, 'getAssetSource'>;
  readonly publicOrigin: string | undefined;
  readonly localBrowser?: boolean;
  readonly studioSessionId?: string;
  readonly getCurrentRevision: () => ProjectClipRevision | null;
  readonly onState: (state: StudioCaptureState) => void;
  readonly onReady: (receipt: CaptureReceipt, video: HTMLVideoElement) => void;
  readonly loadVideo?: typeof loadSafeVideo;
  readonly clock?: CaptureClock;
}

interface Flow {
  readonly controller: AbortController;
  readonly target: ProjectClipRevision;
  pairing?: CapturePairing;
  link?: string;
  stopTimer?: () => void;
  receipt?: CaptureReceipt;
  loadingClip: boolean;
  errors: number;
}

function failure(code: ServiceError['code'], message: string): ServiceError {
  return { code, message };
}

function releaseVideo(video: HTMLVideoElement): void {
  video.removeAttribute('src');
  video.load();
}

export function createStudioCaptureController(options: StudioCaptureOptions) {
  const studioSessionId = options.studioSessionId ?? crypto.randomUUID();
  const clock = options.clock ?? systemClock;
  const loadVideo = options.loadVideo ?? loadSafeVideo;
  let flow: Flow | undefined;
  let inFlightPoll: Promise<void> | undefined;
  let disposed = false;
  const operationTimer: CaptureClock['schedule'] = (task, delay) => clock.schedule(task, delay);

  function cancelPairing(pairing: CapturePairing): void {
    void options.captures.cancelPairing(pairing.ref, { signal: AbortSignal.timeout(POLL_TIMEOUT_MS) })
      .catch(() => undefined);
  }

  function close(active: Flow): void {
    active.stopTimer?.();
    active.controller.abort();
    if (flow === active) flow = undefined;
  }

  function stop(): void {
    const active = flow;
    if (!active) return;
    close(active);
    if (active.pairing && !active.receipt) cancelPairing(active.pairing);
    if (!disposed) options.onState({ status: 'idle' });
  }

  function isCurrent(active: Flow): boolean {
    if (disposed || flow !== active || active.controller.signal.aborted) return false;
    const current = options.getCurrentRevision();
    if (current && sameProjectClipRevision(current, active.target)) return true;
    stop();
    return false;
  }

  function finishPoll(active: Flow, error: ServiceError): void {
    close(active);
    if (active.pairing) cancelPairing(active.pairing);
    options.onState({ status: 'failed', error, retry: 'pair' });
  }

  async function receiveClip(active: Flow): Promise<void> {
    if (!active.receipt || active.loadingClip || !isCurrent(active)) return;
    active.loadingClip = true;
    const receipt = active.receipt;
    let video: HTMLVideoElement | undefined;
    options.onState({ status: 'loading', operation: 'clip' });
    try {
      const signing = await withCaptureDeadline(
        (signal) => options.uploads.getAssetSource(receipt.clip.assetId, { signal }),
        POLL_TIMEOUT_MS, active.controller.signal, operationTimer,
      );
      if (!isCurrent(active)) return;
      if (signing.status !== 'completed') {
        options.onState({
          status: 'failed', error: failure('unexpected', 'The private clip link timed out. Retry opening the clip.'), retry: 'clip',
        });
        return;
      }
      const asset = signing.value;
      if (asset.status === 'unavailable') {
        options.onState(asset);
        return;
      }
      if (asset.status === 'failed') {
        options.onState({ status: 'failed', error: asset.error, retry: 'clip' });
        return;
      }
      const expiry = asset.value.expiresAt === null ? Infinity : Date.parse(asset.value.expiresAt);
      if (asset.value.assetId !== receipt.clip.assetId || !(expiry > clock.now())) {
        options.onState({
          status: 'failed', error: failure('expired', 'The clip link expired. Request a fresh link.'), retry: 'clip',
        });
        return;
      }

      const opened = await withCaptureDeadline((signal) => loadVideo(asset.value.url, signal),
        VIDEO_TIMEOUT_MS, active.controller.signal, operationTimer, releaseVideo);
      if (opened.status !== 'completed') throw new Error('Opening the remote clip stopped.');
      video = opened.value;
      if (!isCurrent(active)) return;
      options.onReady(receipt, video);
      video = undefined; // The studio owns the accepted video element.
      close(active);
      options.onState({ status: 'ready', receipt });
    } catch {
      if (isCurrent(active)) {
        options.onState({
          status: 'failed',
          error: failure('unexpected', 'The studio could not read the remote clip for rendering. Retry or import the original video locally.'),
          retry: 'clip',
        });
      }
    } finally {
      if (video) releaseVideo(video);
      active.loadingClip = false;
    }
  }

  function schedule(active: Flow, delayMs: number): void {
    if (!active.pairing) return;
    active.stopTimer?.();
    const remaining = Date.parse(active.pairing.expiresAt) - clock.now();
    active.stopTimer = clock.schedule(() => {
      active.stopTimer = undefined;
      beginPoll(active);
    }, Math.max(0, Math.min(delayMs, remaining)));
  }

  async function poll(active: Flow): Promise<void> {
    if (!active.pairing || !isCurrent(active)) return;
    const { ref, expiresAt } = active.pairing;
    if (Date.parse(expiresAt) <= clock.now()) {
      finishPoll(active, failure('expired', 'The capture link expired. Open a new pairing.'));
      return;
    }

    let result: ServiceResult<CapturePoll>;
    try {
      const completion = await withCaptureDeadline(
        (signal) => options.captures.pollPairing(ref, { signal }),
        POLL_TIMEOUT_MS, active.controller.signal, operationTimer,
      );
      result = completion.status === 'completed' ? completion.value : {
        status: 'failed', error: failure('unexpected', 'Checking for the clip timed out. Reconnecting…'),
      };
    } catch {
      result = { status: 'failed', error: failure('unexpected', 'Could not check for the clip. Reconnecting…') };
    }
    if (!isCurrent(active)) return;
    if (result.status === 'unavailable') {
      close(active);
      cancelPairing(active.pairing);
      options.onState(result);
      return;
    }
    if (result.status === 'failed') {
      const { error } = result;
      if (error.code !== 'rate_limited' && error.code !== 'unexpected' && error.code !== 'cancelled') {
        finishPoll(active, error);
        return;
      }
      active.errors++;
      const delay = Math.min(MAX_BACKOFF_MS, NORMAL_POLL_MS * 2 ** active.errors);
      options.onState({ status: 'failed', error, retry: 'scheduled' });
      schedule(active, Math.max(delay, error.retryAfterMs ?? 0));
      return;
    }

    const status = result.value;
    if (status.status === 'waiting') {
      active.errors = 0;
      if (active.link) options.onState({ status: 'waiting', link: active.link, expiresAt });
      schedule(active, Math.max(NORMAL_POLL_MS, status.retryAfterMs));
      return;
    }
    if (status.status === 'received') {
      if (!matchesCaptureReceipt(status.receipt, ref, active.target)) {
        finishPoll(active, failure('stale_revision', 'The clip no longer matches this studio pairing.'));
        return;
      }
      active.receipt = status.receipt;
      void receiveClip(active);
      return;
    }
    finishPoll(active, failure(status.status === 'expired' ? 'expired' : 'conflict',
      'The capture link is no longer active. Open a new pairing.'));
  }

  function beginPoll(active: Flow): void {
    if (!isCurrent(active)) return;
    if (inFlightPoll) {
      void inFlightPoll.then(() => beginPoll(active));
      return;
    }
    inFlightPoll = poll(active).finally(() => { inFlightPoll = undefined; });
  }

  async function start(): Promise<void> {
    if (disposed || flow) return;
    const target = options.getCurrentRevision();
    if (!target) {
      options.onState({ status: 'unavailable', reason: 'Open a saved project to pair a phone.' });
      return;
    }
    const origin = options.localBrowser ? window.location.origin : capturePublicOrigin(options.publicOrigin);
    if (!origin) {
      options.onState({ status: 'unavailable', reason: 'A public HTTPS studio address is needed for phone capture.' });
      return;
    }
    const active: Flow = {
      controller: new AbortController(),
      target: { projectId: target.projectId, projectRevision: target.projectRevision, clipRevision: target.clipRevision },
      errors: 0,
      loadingClip: false,
    };
    flow = active;
    options.onState({ status: 'loading', operation: 'pairing' });
    let result: ServiceResult<CapturePairing>;
    try {
      const completion = await withCaptureDeadline(
        (signal) => options.captures.createPairing({
          target: active.target, studioSessionId, requestId: crypto.randomUUID(),
        }, { signal }),
        POLL_TIMEOUT_MS, active.controller.signal, operationTimer,
        (late) => { if (late.status === 'ready') cancelPairing(late.value); },
      );
      result = completion.status === 'completed' ? completion.value : {
        status: 'failed', error: failure('unexpected', 'Opening the pairing timed out. Try again.'),
      };
    } catch {
      result = { status: 'failed', error: failure('unexpected', 'The pairing could not be opened. Try again.') };
    }
    if (!isCurrent(active)) {
      if (result.status === 'ready') cancelPairing(result.value);
      return;
    }
    if (result.status !== 'ready') {
      close(active);
      options.onState(result.status === 'failed' ? { ...result, retry: 'pair' } : result);
      return;
    }

    const pairing = result.value;
    active.pairing = pairing;
    const link = options.localBrowser
      ? new URL(`/capture?mode=local#pair=${encodeURIComponent(pairing.token)}`, origin)
      : capturePhoneUrl(origin, pairing.token);
    if (!link || pairing.ref.studioSessionId !== studioSessionId
      || !sameProjectClipRevision(pairing.ref.target, active.target) || !(Date.parse(pairing.expiresAt) > clock.now())) {
      finishPoll(active, failure('stale_revision', 'The server returned an invalid or expired pairing.'));
      return;
    }
    active.link = link.href;
    options.onState({ status: 'waiting', link: link.href, expiresAt: pairing.expiresAt });
    beginPoll(active);
  }

  return {
    studioSessionId,
    start,
    stop,
    retry(): Promise<void> {
      if (flow?.receipt) return receiveClip(flow);
      return start();
    },
    dispose(): void {
      disposed = true;
      stop();
    },
  };
}
