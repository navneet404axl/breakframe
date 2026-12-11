import type { FunctionTransport, RequestOptions, ServiceResult } from '../../contracts/services.ts';
import { decodeServiceResult, isRecord } from './decode.ts';

export interface Base44BrowserClient {
  readonly functions: { fetch(path: string, init?: RequestInit): Promise<Response> };
  readonly auth: { me(options?: RequestOptions): Promise<unknown> };
}

export function failed(code: Extract<ServiceResult<never>, { status: 'failed' }>['error']['code'], message: string): ServiceResult<never> {
  return { status: 'failed', error: { code, message } };
}

export function unavailable(): ServiceResult<never> {
  return { status: 'unavailable', reason: 'Connect a Base44 app to use live projects and phone capture.' };
}

export function httpStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined;
  if (typeof error.status === 'number') return error.status;
  if (isRecord(error.response) && typeof error.response.status === 'number') return error.response.status;
  return undefined;
}

function retryDelay(value: string | null): number | undefined {
  if (value === null) return undefined;
  const delay = /^[0-9]+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(delay) && delay >= 0 ? delay : undefined;
}

function statusResult(status: number, retryAfterMs?: number): ServiceResult<never> {
  if (status === 401) return failed('unauthenticated', 'Sign in with your creator account to continue.');
  if (status === 403) return failed('forbidden', 'This account does not have access to the operation.');
  if (status === 404 || status === 501) {
    return { status: 'unavailable', reason: 'This Base44 operation has not been enabled.' };
  }
  if (status === 413) return failed('invalid_input', 'The file is too large for this upload. Try a shorter clip.');
  if (status === 429) {
    return { status: 'failed', error: { code: 'rate_limited', message: 'Base44 is busy. Try again shortly.', retryAfterMs } };
  }
  return failed('unexpected', 'Base44 could not finish the operation. Try again.');
}

export function createFunctionTransport(client: Base44BrowserClient | null): FunctionTransport & {
  upload(name: string, input: object, file: Blob, fileName: string, options?: RequestOptions): Promise<ServiceResult<unknown>>;
} {
  async function post(name: string, body: string | FormData, options?: RequestOptions): Promise<ServiceResult<unknown>> {
    if (!client) return unavailable();
    const { signal } = options ?? {};
    if (signal?.aborted) return failed('cancelled', 'The operation was cancelled.');

    try {
      const response = await client.functions.fetch(name, {
        method: 'POST',
        headers: typeof body === 'string' ? { 'Content-Type': 'application/json' } : undefined,
        body,
        signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (signal?.aborted) return failed('cancelled', 'The operation was cancelled.');
      const result = decodeServiceResult(payload);
      if (result && (response.ok || result.status !== 'ready')) return result;
      return response.ok
        ? failed('unexpected', 'Base44 returned an invalid response.')
        : statusResult(response.status, retryDelay(response.headers.get('Retry-After')));
    } catch (error) {
      return signal?.aborted
        ? failed('cancelled', 'The operation was cancelled.')
        : statusResult(httpStatus(error) ?? 0);
    }
  }

  return {
    invoke(name, body, options) {
      return post(name, JSON.stringify(body), options);
    },
    upload(name, input, file, fileName, options) {
      const body = new FormData();
      body.set('input', JSON.stringify(input));
      body.set('file', file, fileName);
      return post(name, body, options);
    },
  };
}
