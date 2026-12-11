import { CAPTURE_PAIRING_TTL_MS, isCapturePairingToken } from '../../../backend/base44/shared/contracts/capture.ts';
import { publicHttpsOrigin } from '../../utils/publicOrigin.ts';

const STORAGE_KEY = 'breakframe.capture.pending-pairing';
type PairingStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export { publicHttpsOrigin as capturePublicOrigin };

export function capturePhoneUrl(origin: string, token: string): URL | null {
  if (!isCapturePairingToken(token)) return null;
  const base = publicHttpsOrigin(origin);
  if (!base) return null;
  const url = new URL('/capture', base);
  url.hash = new URLSearchParams({ pair: token }).toString();
  return url;
}

export function clearCaptureToken(storage?: PairingStorage): void {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be disabled in a private browsing context.
  }
}

export function readCaptureToken(hash: string, storage?: PairingStorage, now = Date.now()): string | null {
  const fragment = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  if (fragment.has('pair')) {
    const candidates = fragment.getAll('pair');
    const token = candidates.length === 1 ? candidates[0] : null;
    clearCaptureToken(storage);
    if (!isCapturePairingToken(token)) return null;
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify({ token, expiresAt: now + CAPTURE_PAIRING_TTL_MS }));
    } catch {
      // Keep the token in this mount for an already signed-in phone.
    }
    return token;
  }

  try {
    const pending: { token?: unknown; expiresAt?: unknown } | null = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null');
    if (pending && isCapturePairingToken(pending.token)
      && typeof pending.expiresAt === 'number' && Number.isFinite(pending.expiresAt) && pending.expiresAt > now) {
      return pending.token;
    }
  } catch {
    // Treat malformed or inaccessible storage as an absent pairing.
  }
  clearCaptureToken(storage);
  return null;
}
