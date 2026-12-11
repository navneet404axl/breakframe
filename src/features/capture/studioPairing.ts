import qrcode from 'qrcode-generator';
import { createStudioCaptureController, type StudioCaptureOptions, type StudioCaptureState } from './studioCapture.ts';

function paintQr(canvas: HTMLCanvasElement, link: string): void {
  const code = qrcode(0, 'M');
  code.addData(link);
  code.make();
  const modules = code.getModuleCount();
  const size = 4;
  const margin = 4;
  canvas.width = canvas.height = (modules + margin * 2) * size;
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#121316';
  for (let row = 0; row < modules; row++) {
    for (let column = 0; column < modules; column++) {
      if (code.isDark(row, column)) context.fillRect((column + margin) * size, (row + margin) * size, size, size);
    }
  }
}

export function mountStudioPairing(
  root: HTMLElement,
  options: Omit<StudioCaptureOptions, 'onState'> & { readonly beforePair?: () => Promise<boolean> },
) {
  const doc = root.ownerDocument;
  const lifetime = new AbortController();
  const panel = doc.createElement('section');
  panel.className = 'bf-capture-panel bf-capture-inline';
  const heading = doc.createElement('h2');
  heading.textContent = options.localBrowser ? 'Local capture' : 'Phone capture';
  const idleMessage = options.localBrowser ? 'Open capture in another tab of this browser.' : 'Send a clip from your phone to this studio.';
  const pairLabel = options.localBrowser ? 'Pair capture tab' : 'Pair phone';
  const status = doc.createElement('p');
  status.className = 'bf-capture-status';
  status.setAttribute('role', 'status');
  status.textContent = idleMessage;
  const actions = doc.createElement('div');
  actions.className = 'bf-capture-actions';
  const pair = doc.createElement('button');
  pair.type = 'button';
  pair.textContent = pairLabel;
  const stop = doc.createElement('button');
  stop.type = 'button';
  stop.textContent = 'Cancel pairing';
  stop.hidden = true;
  const canvas = doc.createElement('canvas');
  canvas.hidden = !!options.localBrowser;
  canvas.setAttribute('aria-hidden', 'true');
  const link = doc.createElement('a');
  link.target = '_blank';
  link.rel = 'noreferrer';
  link.textContent = 'Open capture link';
  const share = doc.createElement('div');
  share.className = 'bf-capture-share';
  share.hidden = true;
  share.append(canvas, link);
  actions.append(pair, stop);
  panel.append(heading, status, share, actions);
  root.append(panel);

  let lastLink: string | undefined;
  const controller = createStudioCaptureController({ ...options, onState: update });
  pair.addEventListener('click', async () => {
    pair.disabled = true;
    try {
      if ((!options.beforePair || await options.beforePair()) && !lifetime.signal.aborted) await controller.retry();
    } finally {
      pair.disabled = false;
    }
  }, { signal: lifetime.signal });
  stop.addEventListener('click', controller.stop, { signal: lifetime.signal });

  function update(state: StudioCaptureState): void {
    pair.hidden = state.status === 'waiting' || state.status === 'loading'
      || (state.status === 'failed' && state.retry === 'scheduled');
    stop.hidden = state.status !== 'waiting' && state.status !== 'loading'
      && !(state.status === 'failed' && state.retry !== 'pair');
    pair.textContent = state.status === 'failed' && state.retry === 'clip' ? 'Retry opening clip' : pairLabel;

    const retainLink = state.status === 'waiting' || (state.status === 'failed' && state.retry === 'scheduled');
    if (!retainLink) {
      lastLink = undefined;
      link.removeAttribute('href');
      canvas.width = 0;
    }
    share.hidden = !retainLink || !lastLink;

    if (state.status === 'waiting') {
      if (!options.localBrowser && lastLink !== state.link) paintQr(canvas, state.link);
      lastLink = state.link;
      link.href = state.link;
      share.hidden = false;
      status.textContent = options.localBrowser ? idleMessage : 'Scan this code on your phone while signed in with the same creator account.';
    } else if (state.status === 'failed') {
      status.textContent = state.error.message;
    } else if (state.status === 'unavailable') {
      status.textContent = state.reason;
    } else if (state.status === 'loading') {
      status.textContent = state.operation === 'pairing' ? 'Creating a capture link…' : 'Opening the clip in Studio…';
    } else if (state.status === 'ready') {
      status.textContent = 'Phone clip received.';
    } else {
      status.textContent = idleMessage;
    }
  }

  return {
    controller,
    dispose() {
      lifetime.abort();
      controller.dispose();
      panel.remove();
    },
  };
}
