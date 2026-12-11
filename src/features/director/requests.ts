import {
  matchesDirectorContext,
  type DirectorRequest,
  type DirectorResponse,
} from '../../../backend/base44/shared/contracts/director.ts';
import {
  sameBrandKitRevision,
  sameCreativeRevision,
  type BrandKitRevision,
  type ClipAnalysis,
  type CreativeRevision,
} from '../../../backend/base44/shared/contracts/project.ts';
import type { DirectorService, ServiceResult } from '../../contracts/services.ts';

const MAX_TIMEOUT_MS = 20_000;

export interface DirectorSnapshot {
  readonly basis: CreativeRevision;
  readonly targetKit: BrandKitRevision;
  readonly editVersion: number;
}

export interface DirectorIntent extends DirectorSnapshot {
  readonly analysis: ClipAnalysis;
  readonly frameJpegBase64: string;
}

interface DirectorRequests {
  request(intent: DirectorIntent): Promise<ServiceResult<DirectorResponse>>;
  invalidate(): void;
}

function sameSnapshot(left: DirectorSnapshot, right: DirectorSnapshot | null): boolean {
  return right !== null && left.editVersion === right.editVersion
    && sameCreativeRevision(left.basis, right.basis) && sameBrandKitRevision(left.targetKit, right.targetKit);
}

function sameIntent(left: DirectorIntent, right: DirectorIntent): boolean {
  return sameSnapshot(left, right) && left.frameJpegBase64 === right.frameJpegBase64
    && left.analysis.peakTimeSec === right.analysis.peakTimeSec
    && left.analysis.impactX === right.analysis.impactX && left.analysis.impactY === right.analysis.impactY
    && left.analysis.motionType === right.analysis.motionType
    && left.analysis.dominantColorName === right.analysis.dominantColorName;
}

function staleResult(): ServiceResult<never> {
  return { status: 'failed', error: { code: 'stale_revision', message: 'The creative changed before the recommendation was ready.' } };
}

export function createDirectorRequests(
  service: DirectorService,
  current: () => DirectorSnapshot | null,
  timeoutMs = MAX_TIMEOUT_MS,
): DirectorRequests {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError(`Director timeout must be between 1 and ${MAX_TIMEOUT_MS}ms.`);
  }

  let pending: {
    readonly intent: DirectorIntent;
    readonly controller: AbortController;
    readonly result: Promise<ServiceResult<DirectorResponse>>;
  } | undefined;
  let cached: { readonly intent: DirectorIntent; readonly response: DirectorResponse } | undefined;
  let retryAt = 0;

  function invalidate() {
    pending?.controller.abort();
    pending = undefined;
    cached = undefined;
  }

  return {
    invalidate,
    request(intent) {
      if (!sameSnapshot(intent, current())) return Promise.resolve(staleResult());
      if (pending && sameIntent(pending.intent, intent)) return pending.result;
      if (cached && sameIntent(cached.intent, intent)) {
        return Promise.resolve({ status: 'ready', value: cached.response });
      }

      const retryAfterMs = retryAt - Date.now();
      if (retryAfterMs > 0) {
        return Promise.resolve({
          status: 'failed',
          error: { code: 'rate_limited', message: 'The director is busy. Try again shortly.', retryAfterMs },
        });
      }

      invalidate();
      const selected = {
        ...intent,
        basis: { ...intent.basis },
        targetKit: { ...intent.targetKit },
        analysis: { ...intent.analysis },
      };
      const input: DirectorRequest = {
        requestId: crypto.randomUUID(),
        basis: selected.basis,
        targetKit: selected.targetKit,
        analysis: selected.analysis,
        frameJpegBase64: selected.frameJpegBase64,
      };
      const controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const stopped = new Promise<ServiceResult<DirectorResponse>>((resolve) => {
        controller.signal.addEventListener('abort', () => {
          resolve(timedOut
            ? { status: 'failed', error: { code: 'unexpected', message: 'Creative direction timed out. Try again.' } }
            : staleResult());
        }, { once: true });
      });

      const send = Promise.resolve().then(() => {
        if (controller.signal.aborted || !sameSnapshot(selected, current())) return staleResult();
        return service.direct(input, { signal: controller.signal });
      });
      const result = Promise.race([send, stopped])
        .then((response): ServiceResult<DirectorResponse> => {
          if (pending?.controller !== controller || !sameSnapshot(selected, current())) return staleResult();
          if (response.status === 'ready') {
            if (!matchesDirectorContext(response.value, input)) return staleResult();
            cached = { intent: selected, response: response.value };
          }
          if (response.status === 'failed' && response.error.code === 'rate_limited') {
            const delay = response.error.retryAfterMs;
            retryAt = Date.now() + (typeof delay === 'number' && Number.isFinite(delay) ? Math.max(1000, delay) : 1000);
          }
          return response;
        })
        .catch((): ServiceResult<DirectorResponse> => {
          if (pending?.controller !== controller || !sameSnapshot(selected, current())) return staleResult();
          return {
            status: 'failed',
            error: { code: 'unexpected', message: 'The director could not be reached. Try again.' },
          };
        })
        .finally(() => {
          clearTimeout(timeout);
          if (pending?.controller === controller) pending = undefined;
        });

      pending = { intent: selected, controller, result };
      return result;
    },
  };
}
