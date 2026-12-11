import type { ServiceResult } from '../../contracts/services.ts';
import { voteFailure } from './protocol.ts';

export function requestWithinDeadline<T>(
  controller: AbortController,
  timeoutMs: number,
  send: (signal: AbortSignal) => Promise<ServiceResult<T>>,
  message: { readonly failure: string; readonly timeout: string },
): Promise<ServiceResult<T>> {
  const { signal } = controller;
  const cancelled = voteFailure('cancelled', 'Voting request cancelled.');
  if (signal.aborted) return Promise.resolve(cancelled);

  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      finish(voteFailure('unexpected', message.timeout));
      controller.abort();
    }, timeoutMs);

    function finish(result: ServiceResult<T>) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    }

    function onAbort() {
      finish(cancelled);
    }

    function onFailure() {
      finish(voteFailure('unexpected', message.failure));
    }

    signal.addEventListener('abort', onAbort, { once: true });
    try { void send(signal).then(finish, onFailure); } catch { onFailure(); }
  });
}
