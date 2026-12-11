export type CaptureSchedule = (callback: () => void, delayMs: number) => () => void;

function systemSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
}

type CaptureCompletion<T> =
  | { readonly status: 'completed'; readonly value: T }
  | { readonly status: 'cancelled' | 'timed_out' };

export function withCaptureDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal,
  schedule: CaptureSchedule = systemSchedule,
  discardLate?: (value: T) => void,
): Promise<CaptureCompletion<T>> {
  if (parentSignal?.aborted) return Promise.resolve({ status: 'cancelled' });

  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;

    function finish() {
      settled = true;
      clear();
      parentSignal?.removeEventListener('abort', cancel);
    }

    function halt(status: 'cancelled' | 'timed_out') {
      if (settled) return;
      finish();
      controller.abort();
      resolve({ status });
    }

    function cancel() {
      halt('cancelled');
    }

    const clear = schedule(() => halt('timed_out'), timeoutMs);
    parentSignal?.addEventListener('abort', cancel, { once: true });
    void (async () => {
      try {
        const value = await work(controller.signal);
        if (settled) {
          discardLate?.(value);
          return;
        }
        finish();
        resolve({ status: 'completed', value });
      } catch (error) {
        if (settled) return;
        finish();
        reject(error);
      }
    })();
  });
}
