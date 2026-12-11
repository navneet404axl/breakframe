import {
  VOTE_CHOICES,
  isVoteChoice,
  type PublicBallot,
  type VoteReceipt,
  type VoteResults,
  type VoteSessionId,
  type VoteSessionRef,
  type VoteSubmission,
} from '../../../backend/base44/shared/contracts/voting.ts';
import type { ServiceError, ServiceResult } from '../../../backend/base44/shared/contracts/result.ts';
import type { CreativeFingerprint, CreativeRevision } from '../../../backend/base44/shared/contracts/project.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 256;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isCreativeFingerprint(value: unknown): value is CreativeFingerprint {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

export function readCreativeRevision(value: unknown): CreativeRevision | null {
  if (!isRecord(value)) return null;
  const { projectId, projectRevision, clipRevision, kitId, kitRevision, creativeRevision } = value;
  if (
    !isIdentifier(projectId) || !isIdentifier(kitId)
    || !isNonNegativeInteger(projectRevision) || !isNonNegativeInteger(clipRevision)
    || !isNonNegativeInteger(kitRevision) || !isNonNegativeInteger(creativeRevision)
  ) return null;
  return { projectId, projectRevision, clipRevision, kitId, kitRevision, creativeRevision };
}

export function readVoteSessionId(value: unknown): VoteSessionId | null {
  if (!isRecord(value)) return null;
  const { projectId, voteSessionId } = value;
  return isIdentifier(projectId) && isIdentifier(voteSessionId) ? { projectId, voteSessionId } : null;
}

export function sameVoteSessionId(a: VoteSessionId, b: VoteSessionId): boolean {
  return a.projectId === b.projectId && a.voteSessionId === b.voteSessionId;
}

export function readVoteSessionRef(value: unknown): VoteSessionRef | null {
  if (!isRecord(value)) return null;
  const id = readVoteSessionId(value);
  const { creativeRevision, fingerprint } = value;
  if (!id || !isNonNegativeInteger(creativeRevision) || !isCreativeFingerprint(fingerprint)) return null;
  return { ...id, creativeRevision, fingerprint };
}

export function readPublicBallot(value: unknown): PublicBallot | null {
  if (!isRecord(value)) return null;
  const session = readVoteSessionRef(value.session);
  return session && (value.status === 'open' || value.status === 'closed') ? { session, status: value.status } : null;
}

export function readVoteSubmission(value: unknown): VoteSubmission | null {
  if (!isRecord(value)) return null;
  const session = readVoteSessionRef(value.session);
  const { voterSessionId, choice } = value;
  return session && isIdentifier(voterSessionId) && isVoteChoice(choice) ? { session, voterSessionId, choice } : null;
}

export function readVoteReceipt(value: unknown): VoteReceipt | null {
  if (!isRecord(value)) return null;
  const session = readVoteSessionRef(value.session);
  const { choice } = value;
  return session && isVoteChoice(choice) ? { session, choice } : null;
}

export function readVoteResults(value: unknown): VoteResults | null {
  if (!isRecord(value) || !isRecord(value.counts)) return null;
  const session = readVoteSessionRef(value.session);
  const { counts, totalVotes } = value;
  const { RAW, A, B, C, D, E } = counts;
  if (
    !session || Object.keys(counts).length !== VOTE_CHOICES.length
    || !isNonNegativeInteger(RAW) || !isNonNegativeInteger(A)
    || !isNonNegativeInteger(B) || !isNonNegativeInteger(C)
    || !isNonNegativeInteger(D) || !isNonNegativeInteger(E)
    || !isNonNegativeInteger(totalVotes) || RAW + A + B + C + D + E !== totalVotes
  ) return null;
  return { session, counts: { RAW, A, B, C, D, E }, totalVotes };
}

export function voteFailure(code: ServiceError['code'], message: string): ServiceResult<never> {
  return { status: 'failed', error: { code, message } };
}
