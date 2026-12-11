export interface ServiceError {
  readonly code: 'invalid_input' | 'unauthenticated' | 'forbidden' | 'not_found'
    | 'stale_revision' | 'expired' | 'conflict' | 'rate_limited' | 'cancelled' | 'unexpected';
  readonly message: string;
  readonly retryAfterMs?: number;
}

export type ServiceResult<T> =
  | { readonly status: 'ready'; readonly value: T }
  | { readonly status: 'failed'; readonly error: ServiceError }
  | { readonly status: 'unavailable'; readonly reason: string };
