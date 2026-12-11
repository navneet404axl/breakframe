import {
  sameProjectClipRevision,
  type ProjectClipRevision,
  type StoredAsset,
} from './project.ts';

export const CAPTURE_PAIRING_TTL_MS = 10 * 60_000;

export interface CaptureTarget {
  readonly studioSessionId: string;
  readonly target: ProjectClipRevision;
}

export interface CapturePairingRef extends CaptureTarget {
  readonly pairingId: string;
}

export interface CapturePairing {
  readonly ref: CapturePairingRef;
  readonly token: string;
  readonly expiresAt: string;
}

export interface ClipCommit {
  readonly previous: ProjectClipRevision;
  readonly current: ProjectClipRevision;
  readonly clip: StoredAsset;
}

export interface CaptureReceipt extends ClipCommit {
  readonly pairingId: string;
  readonly studioSessionId: string;
  readonly uploadRequestId: string;
}

export type CapturePoll =
  | { readonly status: 'waiting'; readonly retryAfterMs: number }
  | { readonly status: 'received'; readonly receipt: CaptureReceipt }
  | { readonly status: 'expired' | 'cancelled' };

export function isCapturePairingToken(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function createCapturePairing(input: CaptureTarget): CapturePairing {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const { projectId, projectRevision, clipRevision } = input.target;
  return {
    ref: {
      pairingId: crypto.randomUUID(),
      studioSessionId: input.studioSessionId,
      target: { projectId, projectRevision, clipRevision },
    },
    token,
    expiresAt: new Date(Date.now() + CAPTURE_PAIRING_TTL_MS).toISOString(),
  };
}

export function matchesCaptureReceipt(
  receipt: CaptureReceipt,
  pairing: CapturePairingRef,
  current: ProjectClipRevision,
): boolean {
  return receipt.pairingId === pairing.pairingId
    && receipt.studioSessionId === pairing.studioSessionId
    && sameProjectClipRevision(receipt.previous, pairing.target)
    && sameProjectClipRevision(current, pairing.target)
    && receipt.current.projectId === current.projectId
    && receipt.current.projectRevision > current.projectRevision
    && receipt.current.clipRevision > current.clipRevision;
}
