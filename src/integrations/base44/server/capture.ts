import {
  createCapturePairing, isCapturePairingToken, matchesCaptureReceipt,
  type CapturePairing, type CapturePairingRef, type CapturePoll, type CaptureReceipt, type CaptureTarget,
} from '../../../../backend/base44/shared/contracts/capture.ts';
import {
  sameProjectClipRevision, type ProjectClipRevision, type StoredAsset,
} from '../../../../backend/base44/shared/contracts/project.ts';
import type { ServiceError, ServiceResult } from '../../../../backend/base44/shared/contracts/result.ts';
import { isId, isProjectClipRevision, isRecord } from '../decode.ts';
import { fingerprintPrivateUpload, isPrivateVideo } from '../privateUpload.ts';

type StoredPairing = {
  readonly ref: CapturePairingRef;
  readonly tokenHash: string;
  readonly expiresAt: string;
  readonly issuanceRequestId: string;
} & (
  | { readonly status: 'waiting' | 'cancelled'; readonly receipt: null; readonly uploadProof: null }
  | { readonly status: 'received'; readonly receipt: CaptureReceipt; readonly uploadProof: string }
);

export interface CaptureProjectRecord extends ProjectClipRevision {
  readonly ownerId: string;
  readonly creativeRevision: number;
  readonly pairing: StoredPairing | null;
}

export interface CaptureCommitWrite {
  readonly current: ProjectClipRevision;
  readonly creativeRevision: number;
  readonly clip: StoredAsset;
}

export interface CaptureProjectRepository {
  getProject(projectId: string): Promise<CaptureProjectRecord | null>;
  findPairingsByTokenHash(tokenHash: string): Promise<readonly CaptureProjectRecord[]>;
  /** Match exact row id, owner, revisions, and the previous pairing id/status. Write attachment and pairing together. */
  compareAndSet(expected: CaptureProjectRecord, nextPairing: StoredPairing, attachment?: CaptureCommitWrite): Promise<boolean>;
}

export interface CaptureAssetRepository {
  stageVideo(ownerId: string, file: File): Promise<StoredAsset>;
  discardUnattached?(clip: StoredAsset): Promise<void>;
}

function ready<T>(value: T): ServiceResult<T> {
  return { status: 'ready', value };
}

function failed(code: ServiceError['code'], message: string): ServiceResult<never> {
  return { status: 'failed', error: { code, message } };
}

function stale(): ServiceResult<never> {
  return failed('stale_revision', 'The project or pairing changed. Open a new capture link.');
}

function exactFields(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key));
}

function captureId(value: unknown): value is string {
  return isId(value) && value.length <= 128;
}

function readTarget(value: unknown): ProjectClipRevision | null {
  if (!exactFields(value, ['projectId', 'projectRevision', 'clipRevision']) || !isProjectClipRevision(value)
    || !captureId(value.projectId)) return null;
  const { projectId, projectRevision, clipRevision } = value;
  return { projectId, projectRevision, clipRevision };
}

function readRef(value: unknown): CapturePairingRef | null {
  if (!exactFields(value, ['studioSessionId', 'target', 'pairingId'])
    || !captureId(value.studioSessionId) || !captureId(value.pairingId)) return null;
  const target = readTarget(value.target);
  return target ? { studioSessionId: value.studioSessionId, pairingId: value.pairingId, target } : null;
}

function sameBinding(ref: CapturePairingRef, pairing: CapturePairingRef): boolean {
  return ref.pairingId === pairing.pairingId && ref.studioSessionId === pairing.studioSessionId
    && sameProjectClipRevision(ref.target, pairing.target);
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createCaptureServer(
  projects: CaptureProjectRepository,
  assets: CaptureAssetRepository,
  now = Date.now,
) {
  async function findPairing(ownerId: string, tokenHash: string): Promise<CaptureProjectRecord | null> {
    const matches = await projects.findPairingsByTokenHash(tokenHash);
    if (matches.length !== 1 || matches[0].ownerId !== ownerId || matches[0].pairing?.tokenHash !== tokenHash) return null;
    return matches[0];
  }

  async function discardUnattached(clip: StoredAsset): Promise<void> {
    await assets.discardUnattached?.(clip).catch(() => undefined);
  }

  return {
    async createPairing(
      creatorId: string | null,
      input: unknown,
    ): Promise<ServiceResult<CapturePairing>> {
      if (!creatorId) return failed('unauthenticated', 'Sign in to create a phone pairing.');
      if (!exactFields(input, ['studioSessionId', 'target', 'requestId'])
        || !captureId(input.studioSessionId) || !captureId(input.requestId)) {
        return failed('invalid_input', 'The studio pairing request is incomplete.');
      }
      const target = readTarget(input.target);
      if (!target) return failed('invalid_input', 'The studio project revision is invalid.');
      const binding: CaptureTarget = { studioSessionId: input.studioSessionId, target };

      const project = await projects.getProject(target.projectId);
      if (!project || project.ownerId !== creatorId) return failed('not_found', 'This project is unavailable.');
      if (!sameProjectClipRevision(project, target)) return stale();
      if (project.pairing?.issuanceRequestId === input.requestId) {
        return failed('conflict', 'Start a new pairing to receive a new capture link.');
      }

      const pairing = createCapturePairing(binding);
      const wrote = await projects.compareAndSet(project, {
        ref: pairing.ref,
        tokenHash: await hashToken(pairing.token),
        expiresAt: pairing.expiresAt,
        issuanceRequestId: input.requestId,
        status: 'waiting',
        receipt: null,
        uploadProof: null,
      });
      return wrote ? ready(pairing) : stale();
    },

    async pollPairing(creatorId: string | null, input: unknown): Promise<ServiceResult<CapturePoll>> {
      if (!creatorId) return failed('unauthenticated', 'Sign in to read the phone pairing.');
      const ref = readRef(input);
      if (!ref) return failed('invalid_input', 'The studio pairing reference is invalid.');
      const project = await projects.getProject(ref.target.projectId);
      if (!project || project.ownerId !== creatorId) return failed('not_found', 'This project is unavailable.');
      const current = project.pairing;
      if (!current || !sameBinding(ref, current.ref)) return ready({ status: 'cancelled' });
      if (current.status === 'received') {
        if (!matchesCaptureReceipt(current.receipt, ref, ref.target)
          || !sameProjectClipRevision(current.receipt.current, project)) return stale();
        return ready({ status: 'received', receipt: current.receipt });
      }
      if (current.status === 'cancelled') return ready({ status: 'cancelled' });
      if (!sameProjectClipRevision(project, ref.target)) return stale();
      return Date.parse(current.expiresAt) > now()
        ? ready({ status: 'waiting', retryAfterMs: 1000 })
        : ready({ status: 'expired' });
    },

    async cancelPairing(creatorId: string | null, input: unknown): Promise<ServiceResult<void>> {
      if (!creatorId) return failed('unauthenticated', 'Sign in to cancel this phone pairing.');
      const ref = readRef(input);
      if (!ref) return failed('invalid_input', 'The studio pairing reference is invalid.');
      const project = await projects.getProject(ref.target.projectId);
      if (!project || project.ownerId !== creatorId) return failed('not_found', 'This project is unavailable.');
      if (!project.pairing || project.pairing.status !== 'waiting' || !sameBinding(ref, project.pairing.ref)) return ready(undefined);
      const cancelled = await projects.compareAndSet(project, { ...project.pairing, status: 'cancelled' });
      return cancelled ? ready(undefined) : stale();
    },

    async uploadCapture(
      creatorId: string | null,
      input: unknown,
    ): Promise<ServiceResult<CaptureReceipt>> {
      if (!creatorId) return failed('unauthenticated', 'Sign in to send a clip to the studio.');
      if (!exactFields(input, ['pairingToken', 'requestId', 'file']) || !isCapturePairingToken(input.pairingToken)
        || !captureId(input.requestId) || !isPrivateVideo(input.file)) {
        return failed('invalid_input', 'Use an active capture link and a non-empty video up to 50 MiB.');
      }

      const tokenHash = await hashToken(input.pairingToken);
      const project = await findPairing(creatorId, tokenHash);
      const pairing = project?.pairing;
      if (!project || !pairing) return failed('not_found', 'This pairing is unavailable for the signed-in account.');
      if (pairing.status === 'received' && pairing.receipt.uploadRequestId !== input.requestId) {
        return failed('conflict', 'This pairing already received a clip.');
      }
      if (pairing.status !== 'received' && (pairing.status === 'cancelled' || !(Date.parse(pairing.expiresAt) > now()))) {
        return failed('expired', 'The pairing has expired. Open a new capture link.');
      }
      const uploadProof = await fingerprintPrivateUpload(input.file).catch(() => null);
      if (!uploadProof) return failed('unexpected', 'The clip could not be read. Choose the file again.');
      if (pairing.status === 'received') {
        return pairing.uploadProof === uploadProof
          ? ready(pairing.receipt)
          : failed('conflict', 'That upload request was used for a different file.');
      }
      if (!sameProjectClipRevision(project, pairing.ref.target)) return stale();

      const clip = await assets.stageVideo(creatorId, input.file).catch(() => null);
      if (!clip) return failed('unexpected', 'Private upload failed. Retry the same clip.');
      if (!(Date.parse(pairing.expiresAt) > now())) {
        await discardUnattached(clip);
        return failed('expired', 'The pairing expired while the clip was uploading.');
      }
      const current = {
        projectId: project.projectId,
        projectRevision: project.projectRevision + 1,
        clipRevision: project.clipRevision + 1,
      };
      const receipt: CaptureReceipt = {
        pairingId: pairing.ref.pairingId,
        studioSessionId: pairing.ref.studioSessionId,
        uploadRequestId: input.requestId,
        previous: pairing.ref.target,
        current,
        clip,
      };
      let written: boolean;
      try {
        written = await projects.compareAndSet(project, { ...pairing, status: 'received', receipt, uploadProof }, {
          current,
          creativeRevision: project.creativeRevision + 1,
          clip,
        });
      } catch {
        // A transport failure can arrive after commit. Leave the asset attached or quarantined for reconciliation.
        return failed('unexpected', 'The upload could not be confirmed. Retry the same clip.');
      }
      if (written) return ready(receipt);

      const latest = (await findPairing(creatorId, tokenHash))?.pairing;
      if (latest?.status === 'received' && latest.receipt.uploadRequestId === input.requestId) {
        if (latest.receipt.clip.assetId !== clip.assetId) await discardUnattached(clip);
        return latest.uploadProof === uploadProof
          ? ready(latest.receipt)
          : failed('conflict', 'That upload request was used for a different file.');
      }
      await discardUnattached(clip);
      return stale();
    },
  };
}
