import type { RequestOptions, VotingService } from '../../contracts/services.ts';
import {
  sameVoteSession,
  type RoomVote,
  type VoteSession,
  type VoteSessionRef,
} from '../../../backend/base44/shared/contracts/voting.ts';
import { isCreativeFingerprint, readVoteSubmission, voteFailure } from './protocol.ts';
import { tallyRoomVotes } from './tally.ts';

export function createDemoVotingService(): VotingService & { readonly mode: 'demo' } {
  const sessions = new Map<string, VoteSession>();
  const opened = new Map<string, string>();
  const votes = new Map<string, RoomVote[]>();
  const cancelled = (options?: RequestOptions) => options?.signal?.aborted;
  const cancelledResult = voteFailure('cancelled', 'Demo voting request cancelled.');
  const expired = voteFailure('expired', 'This demo ballot has ended.');
  let lastTimestamp = 0;

  function timestamp() {
    lastTimestamp = Math.max(Date.now(), lastTimestamp + 1);
    return new Date(lastTimestamp).toISOString();
  }

  function find(ref: VoteSessionRef): VoteSession | null {
    const session = sessions.get(ref.voteSessionId);
    return session && sameVoteSession(session.session, ref) ? session : null;
  }

  return {
    mode: 'demo',
    async openSession({ expected, fingerprint, requestId }, options) {
      if (cancelled(options)) return cancelledResult;
      if (!isCreativeFingerprint(fingerprint)) return voteFailure('invalid_input', 'Choose a demo creative.');
      const key = JSON.stringify([expected.projectId, requestId]);
      const previousId = opened.get(key);
      const previous = previousId ? sessions.get(previousId) : undefined;
      if (previous) {
        return previous.session.creativeRevision === expected.creativeRevision && previous.session.fingerprint === fingerprint
          ? { status: 'ready', value: { session: previous.session, status: previous.status } }
          : voteFailure('conflict', 'This demo request belongs to a different creative.');
      }

      const now = timestamp();
      for (const [id, existing] of sessions) {
        if (existing.session.projectId === expected.projectId && existing.status === 'open') {
          sessions.set(id, { ...existing, status: 'closed', closedAt: now });
        }
      }
      const session = {
        projectId: expected.projectId,
        voteSessionId: `demo-${crypto.randomUUID()}`,
        creativeRevision: expected.creativeRevision,
        fingerprint,
      };
      sessions.set(session.voteSessionId, { session, status: 'open', openedAt: now, closedAt: null });
      opened.set(key, session.voteSessionId);
      return { status: 'ready', value: { session, status: 'open' } };
    },
    async closeSession(ref, options) {
      if (cancelled(options)) return cancelledResult;
      const value = find(ref);
      if (!value) return expired;
      if (value.status === 'open') sessions.set(ref.voteSessionId, { ...value, status: 'closed', closedAt: timestamp() });
      return { status: 'ready', value: { session: ref, status: 'closed' } };
    },
    async getBallot(ref, options) {
      if (cancelled(options)) return cancelledResult;
      const value = sessions.get(ref.voteSessionId);
      return value?.session.projectId === ref.projectId
        ? { status: 'ready', value: { session: value.session, status: value.status } }
        : expired;
    },
    async submitVote(input, options) {
      if (cancelled(options)) return cancelledResult;
      const submission = readVoteSubmission(input);
      if (!submission) return voteFailure('invalid_input', 'Choose one demo cut.');
      const ballot = find(submission.session);
      if (ballot?.status !== 'open') return expired;
      const { voteSessionId } = submission.session;
      const rows = votes.get(voteSessionId) ?? [];
      const recorded = rows.find((vote) => vote.voterSessionId === submission.voterSessionId);
      if (!recorded) {
        rows.push({ ...submission, voteId: crypto.randomUUID(), createdAt: timestamp() });
        votes.set(voteSessionId, rows);
      }
      return { status: 'ready', value: { session: submission.session, choice: recorded?.choice ?? submission.choice } };
    },
    async getResults(ref, options) {
      if (cancelled(options)) return cancelledResult;
      const value = find(ref);
      return value
        ? { status: 'ready', value: tallyRoomVotes(value, votes.get(ref.voteSessionId) ?? []) }
        : expired;
    },
  };
}
