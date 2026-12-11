import {
  VARIANT_SLOTS,
  fingerprintCreative,
  sameCreativeRevision,
  type Project,
} from '../../../backend/base44/shared/contracts/project.ts';
import type { ServiceResult } from '../../../backend/base44/shared/contracts/result.ts';
import {
  sameVoteSession,
  type PublicBallot,
  type RoomVote,
  type VoteReceipt,
  type VoteResults,
  type VoteSession,
  type VoteSessionRef,
  type VoteSubmission,
} from '../../../backend/base44/shared/contracts/voting.ts';
import {
  isCreativeFingerprint,
  isIdentifier,
  isRecord,
  readCreativeRevision,
  readVoteSessionId,
  readVoteSessionRef,
  readVoteSubmission,
  sameVoteSessionId,
  voteFailure,
} from './protocol.ts';
import { firstVotesByBrowser, tallyRoomVotes } from './tally.ts';

export interface PublishedVoteSession {
  readonly ballot: VoteSession;
  readonly openRequestId: string;
}

export interface VotingProjectRecord {
  readonly project: Project;
  readonly published: PublishedVoteSession | null;
}

export interface VotingRepository {
  readProject(projectId: string): Promise<VotingProjectRecord | null>;
  // Compare owner, project revision, and previous session ID/status in one conditional write.
  replacePublication(previous: VotingProjectRecord, next: PublishedVoteSession): Promise<boolean>;
  listVotes(session: VoteSessionRef, voterSessionId?: string): Promise<readonly RoomVote[]>;
  // The backing store supplies voteId and createdAt.
  appendVote(submission: VoteSubmission): Promise<RoomVote>;
}

function canVote(project: Project, ref: Pick<VoteSessionRef, 'projectId' | 'creativeRevision' | 'fingerprint'>): boolean {
  return project.status === 'creative_ready'
    && project.projectId === ref.projectId && project.creativeRevision === ref.creativeRevision
    && project.approval?.creativeRevision === ref.creativeRevision && project.approval.fingerprint === ref.fingerprint;
}

function publicBallot(voteSession: VoteSession, status = voteSession.status): ServiceResult<PublicBallot> {
  const { projectId, voteSessionId, creativeRevision, fingerprint } = voteSession.session;
  return { status: 'ready', value: { session: { projectId, voteSessionId, creativeRevision, fingerprint }, status } };
}

export function createVotingHandlers(
  repository: VotingRepository,
  now: () => string = () => new Date().toISOString(),
  newId: () => string = () => crypto.randomUUID(),
) {
  return {
    async openSession(body: unknown, creatorId: string | null): Promise<ServiceResult<PublicBallot>> {
      if (!creatorId) return voteFailure('unauthenticated', 'Sign in to open a vote.');
      if (!isRecord(body)) return voteFailure('invalid_input', 'A creative revision and fingerprint are required.');
      const expected = readCreativeRevision(body.expected);
      const { requestId, fingerprint } = body;
      if (!expected || !isIdentifier(requestId) || !isCreativeFingerprint(fingerprint)) {
        return voteFailure('invalid_input', 'A creative revision and fingerprint are required.');
      }
      const record = await repository.readProject(expected.projectId);
      if (!record || record.project.ownerId !== creatorId) return voteFailure('not_found', 'Project not found.');
      const { project, published } = record;
      if (!sameCreativeRevision(project, expected)) return voteFailure('stale_revision', 'The creative has changed.');
      if (
        project.status !== 'creative_ready' || !canVote(project, { ...expected, fingerprint })
        || !VARIANT_SLOTS.every((slot) => project.creative.variants[slot].copy.finalSfx?.trim())
        || fingerprint !== await fingerprintCreative(project)
      ) return voteFailure('conflict', 'Approve the current creative before opening a vote.');

      if (
        published && canVote(project, published.ballot.session)
        && (published.ballot.status === 'open' || published.openRequestId === requestId)
      ) return publicBallot(published.ballot);

      const ballot: VoteSession = {
        session: { projectId: expected.projectId, voteSessionId: newId(), creativeRevision: expected.creativeRevision, fingerprint },
        status: 'open',
        openedAt: now(),
        closedAt: null,
      };
      if (!await repository.replacePublication(record, { ballot, openRequestId: requestId })) {
        return voteFailure('stale_revision', 'The project or vote changed. Refresh before trying again.');
      }
      return publicBallot(ballot);
    },

    async closeSession(body: unknown, creatorId: string | null): Promise<ServiceResult<PublicBallot>> {
      if (!creatorId) return voteFailure('unauthenticated', 'Sign in to close a vote.');
      const expected = readVoteSessionRef(body);
      if (!expected) return voteFailure('invalid_input', 'A vote session is required.');
      const record = await repository.readProject(expected.projectId);
      if (!record || record.project.ownerId !== creatorId) return voteFailure('not_found', 'Project not found.');
      const published = record.published;
      if (!published || !sameVoteSession(expected, published.ballot.session)) {
        return voteFailure('expired', 'This ballot has ended.');
      }
      if (published.ballot.status === 'closed') return publicBallot(published.ballot);

      const ballot: VoteSession = { ...published.ballot, status: 'closed', closedAt: now() };
      if (!await repository.replacePublication(record, { ...published, ballot })) {
        return voteFailure('stale_revision', 'The project or vote changed. Refresh before trying again.');
      }
      return publicBallot(ballot);
    },

    async getBallot(body: unknown): Promise<ServiceResult<PublicBallot>> {
      const id = readVoteSessionId(body);
      if (!id) return voteFailure('invalid_input', 'A vote session is required.');
      const record = await repository.readProject(id.projectId);
      const ballot = record?.published?.ballot;
      if (!record || !ballot || !sameVoteSessionId(id, ballot.session)) {
        return voteFailure('expired', 'This ballot has ended.');
      }
      return publicBallot(ballot, canVote(record.project, ballot.session) ? ballot.status : 'closed');
    },

    async submitVote(body: unknown): Promise<ServiceResult<VoteReceipt>> {
      const submission = readVoteSubmission(body);
      if (!submission) return voteFailure('invalid_input', 'A valid choice and vote session are required.');
      const { session, voterSessionId } = submission;
      const record = await repository.readProject(session.projectId);
      const ballot = record?.published?.ballot;
      if (!record || !ballot || ballot.status !== 'open' || !sameVoteSession(session, ballot.session)
        || !canVote(record.project, session)) return voteFailure('expired', 'This ballot has ended.');

      let votes = await repository.listVotes(session, voterSessionId);
      if (!firstVotesByBrowser(ballot, votes).has(voterSessionId)) {
        const appended = await repository.appendVote(submission);
        // Concurrent requests may have appended another row. Include the confirmed append if list visibility lags.
        votes = [appended, ...await repository.listVotes(session, voterSessionId)];
      }
      const latest = await repository.readProject(session.projectId);
      const current = latest?.published?.ballot;
      if (!latest || !current || !sameVoteSession(session, current.session) || !canVote(latest.project, session)) {
        return voteFailure('expired', 'This ballot has ended.');
      }
      const recorded = firstVotesByBrowser(current, votes).get(voterSessionId);
      if (!recorded) return voteFailure('expired', 'This ballot has ended.');
      return { status: 'ready', value: { session, choice: recorded.choice } };
    },

    async getResults(body: unknown, creatorId: string | null): Promise<ServiceResult<VoteResults>> {
      if (!creatorId) return voteFailure('unauthenticated', 'Sign in to read vote results.');
      const expected = readVoteSessionRef(body);
      if (!expected) return voteFailure('invalid_input', 'A vote session is required.');
      const record = await repository.readProject(expected.projectId);
      if (!record || record.project.ownerId !== creatorId) return voteFailure('not_found', 'Project not found.');
      const ballot = record.published?.ballot;
      if (!ballot || !sameVoteSession(expected, ballot.session)) return voteFailure('expired', 'This ballot has ended.');

      const votes = await repository.listVotes(expected);
      const latest = await repository.readProject(expected.projectId);
      const current = latest?.published?.ballot;
      if (
        !latest || latest.project.ownerId !== creatorId || !current || !sameVoteSession(expected, current.session)
        || (current.status === 'open' && !canVote(latest.project, expected))
      ) return voteFailure('stale_revision', 'This ballot has ended.');
      return { status: 'ready', value: tallyRoomVotes(current, votes) };
    },
  };
}
