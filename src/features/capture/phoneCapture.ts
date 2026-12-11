import type { CaptureReceipt } from '../../../backend/base44/shared/contracts/capture.ts';
import type { CreatorSessionService, RequestOptions, ServiceResult, UploadService } from '../../contracts/services.ts';
import { clearCaptureToken, readCaptureToken } from './captureLink.ts';
import { withCaptureDeadline, type CaptureSchedule } from './deadline.ts';

const PHONE_UPLOAD_TIMEOUT_MS = 90_000;
const CREATOR_CHECK_TIMEOUT_MS = 12_000;

type CreatorCheckResult = Awaited<ReturnType<CreatorSessionService['getCreator']>>;

export function createCaptureUpload(
  uploads: Pick<UploadService, 'uploadCapture'>,
  token: string,
  makeRequestId: () => string = () => crypto.randomUUID(),
  schedule?: CaptureSchedule,
) {
  let attempt: { file: File; requestId: string } | undefined;
  let active: Promise<ServiceResult<CaptureReceipt>> | undefined;

  return (file: File, options?: RequestOptions): Promise<ServiceResult<CaptureReceipt>> => {
    if (active) return active;
    if (attempt?.file !== file) attempt = { file, requestId: makeRequestId() };
    const { requestId } = attempt;
    active = withCaptureDeadline((signal) => uploads.uploadCapture({ pairingToken: token, file, requestId }, { signal }),
      PHONE_UPLOAD_TIMEOUT_MS, options?.signal, schedule)
      .then((completion): ServiceResult<CaptureReceipt> => {
        if (completion.status === 'completed') return completion.value;
        return completion.status === 'cancelled'
          ? { status: 'failed', error: { code: 'cancelled', message: 'The upload was cancelled.' } }
          : { status: 'failed', error: { code: 'unexpected', message: 'The upload timed out. Retry the same clip.' } };
      })
      .catch((): ServiceResult<CaptureReceipt> => ({
        status: 'failed', error: { code: 'unexpected', message: 'The upload could not be confirmed. Retry this clip.' },
      }))
      .finally(() => { active = undefined; });
    return active;
  };
}

export function createPhoneCreatorCheck(creator: CreatorSessionService, schedule?: CaptureSchedule) {
  let active: AbortController | undefined;

  function cancel(): void {
    const pending = active;
    active = undefined;
    pending?.abort();
  }

  return {
    async check(): Promise<CreatorCheckResult | undefined> {
      cancel();
      const attempt = new AbortController();
      active = attempt;
      let result: CreatorCheckResult;
      try {
        const completion = await withCaptureDeadline((signal) => creator.getCreator({ signal }),
          CREATOR_CHECK_TIMEOUT_MS, attempt.signal, schedule);
        if (completion.status === 'cancelled') return undefined;
        result = completion.status === 'completed' ? completion.value : {
          status: 'failed', error: { code: 'unexpected', message: 'Checking your creator session timed out. Try again.' },
        };
      } catch {
        result = { status: 'failed', error: { code: 'unexpected', message: 'The creator session could not be checked. Try again.' } };
      }
      if (active !== attempt) return undefined;
      active = undefined;
      return result;
    },
    cancel,
  };
}

export interface PhoneCaptureOptions {
  readonly localBrowser?: boolean;
  readonly creator: CreatorSessionService;
  readonly uploads: Pick<UploadService, 'uploadCapture'>;
  readonly signIn?: (returnTo: URL) => ServiceResult<void>;
}

export function mountPhoneCapture(root: HTMLElement, options: PhoneCaptureOptions): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) return () => {};
  const lifetime = new AbortController();
  const routeUrl = new URL(win.location.href);
  let storage: Storage | undefined;
  try { storage = win.sessionStorage; } catch { /* The current mount can still upload. */ }
  const token = readCaptureToken(routeUrl.hash, storage);
  if (routeUrl.hash) {
    routeUrl.hash = '';
    win.history.replaceState(win.history.state, '', routeUrl);
  }

  const panel = doc.createElement('section');
  panel.className = 'bf-capture-panel';
  const heading = doc.createElement('h1');
  heading.textContent = options.localBrowser ? 'Local capture' : 'Send a clip to Studio';
  const status = doc.createElement('p');
  status.className = 'bf-capture-status';
  status.setAttribute('role', 'status');

  function button(label: string, action: () => void) {
    const element = doc.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action, { signal: lifetime.signal });
    return element;
  }

  function picker(label: string, capture: boolean) {
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = 'video/*,.mp4,.mov,.m4v,.webm,.ogv';
    if (capture) input.setAttribute('capture', 'environment');
    input.tabIndex = -1;
    input.hidden = true;
    const control = button(label, () => input.click());
    input.addEventListener('change', () => {
      const selected = input.files?.[0];
      input.value = '';
      if (!selected) return;
      file = selected;
      status.textContent = `Ready to send ${selected.name}.`;
      send.hidden = false;
      send.textContent = 'Send clip';
    }, { signal: lifetime.signal });
    return { control, input };
  }

  let file: File | undefined;
  let busy = false;
  let finished = false;
  const upload = token ? createCaptureUpload(options.uploads, token) : null;
  const creatorCheck = createPhoneCreatorCheck(options.creator);
  const camera = picker('Record video', true);
  const library = picker('Choose video', false);
  const send = button('Send clip', () => { void sendClip(); });
  send.hidden = true;
  const signIn = button('Sign in to Base44', () => {
    const result = options.signIn?.(new URL('/capture', routeUrl.origin));
    if (result?.status === 'failed') status.textContent = result.error.message;
    if (result?.status === 'unavailable') status.textContent = result.reason;
  });
  signIn.hidden = true;
  const retrySession = button('Retry connection', () => { void checkSession(); });
  retrySession.hidden = true;
  const actions = doc.createElement('div');
  actions.className = 'bf-capture-actions';
  actions.hidden = true;
  actions.append(camera.control, camera.input, library.control, library.input, send);
  panel.append(heading, status, signIn, retrySession, actions);
  root.append(panel);

  function setUploading(value: boolean): void {
    busy = value;
    for (const control of [camera.control, library.control, send]) control.disabled = value;
  }

  async function sendClip() {
    if (!upload || !file || busy || finished) return;
    setUploading(true);
    status.textContent = 'Sending your clip…';
    const result = await upload(file, { signal: lifetime.signal });
    if (lifetime.signal.aborted) return;
    setUploading(false);
    if (result.status === 'ready') {
      finished = true;
      clearCaptureToken(storage);
      file = undefined;
      actions.hidden = true;
      status.textContent = 'Clip sent. Return to your studio.';
      return;
    }
    if (result.status === 'failed' && (result.error.code === 'expired' || result.error.code === 'stale_revision'
      || result.error.code === 'not_found' || result.error.code === 'conflict')) {
      clearCaptureToken(storage);
      actions.hidden = true;
      status.textContent = 'This pairing is no longer active. Open a new capture link from your studio.';
      return;
    }
    if (result.status === 'failed' && result.error.code === 'unauthenticated') {
      await checkSession();
      return;
    }
    status.textContent = result.status === 'failed' ? result.error.message : result.reason;
    send.textContent = 'Retry upload';
  }

  async function checkSession() {
    if (!token) {
      status.textContent = 'Open the phone capture link shown in your studio.';
      return;
    }
    status.textContent = 'Checking your creator session…';
    signIn.hidden = true;
    retrySession.hidden = true;
    actions.hidden = true;
    const result = await creatorCheck.check();
    if (!result || lifetime.signal.aborted) return;
    if (result.status === 'ready') {
      signIn.hidden = !!result.value || !options.signIn;
      actions.hidden = !result.value;
      status.textContent = result.value
        ? 'Record or choose a video to send to the paired studio.'
        : 'Sign in with the same creator account you use in Studio.';
      return;
    }
    status.textContent = result.status === 'failed' ? result.error.message : result.reason;
    retrySession.hidden = false;
  }

  void checkSession();
  return () => {
    lifetime.abort();
    creatorCheck.cancel();
    panel.remove();
  };
}
