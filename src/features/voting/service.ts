import { sameVoteSession } from '../../../backend/base44/shared/contracts/voting.ts';
import type { FunctionTransport, RequestOptions, ServiceResult, VotingService } from '../../contracts/services.ts';
import {
  readPublicBallot,
  readVoteReceipt,
  readVoteResults,
  sameVoteSessionId,
  voteFailure,
} from './protocol.ts';

export const VOTING_ENDPOINTS = {
  openSession: 'voting/openSession',
  closeSession: 'voting/closeSession',
  getBallot: 'voting/getBallot',
  submitVote: 'voting/submitVote',
  getResults: 'voting/getResults',
} as const;

export function createVotingService(transport: FunctionTransport): VotingService & { readonly mode: 'live' } {
  async function invoke<T>(
    endpoint: string,
    body: object,
    read: (value: unknown) => T | null,
    matches: (value: T) => boolean,
    options?: RequestOptions,
  ): Promise<ServiceResult<T>> {
    try {
      if (options?.signal?.aborted) return voteFailure('cancelled', 'Voting request cancelled.');
      const result = await transport.invoke(endpoint, body, options);
      if (options?.signal?.aborted) return voteFailure('cancelled', 'Voting request cancelled.');
      if (result.status !== 'ready') return result;
      const value = read(result.value);
      if (!value) return voteFailure('unexpected', 'The voting service returned an invalid response.');
      if (!matches(value)) return voteFailure('stale_revision', 'This response belongs to a different vote session.');
      return { status: 'ready', value };
    } catch {
      return options?.signal?.aborted
        ? voteFailure('cancelled', 'Voting request cancelled.')
        : voteFailure('unexpected', 'The voting service could not be reached.');
    }
  }

  return {
    mode: 'live',
    openSession(input, options) {
      return invoke(VOTING_ENDPOINTS.openSession, input, readPublicBallot, ({ session }) => (
        session.projectId === input.expected.projectId && session.creativeRevision === input.expected.creativeRevision
        && session.fingerprint === input.fingerprint
      ), options);
    },
    closeSession(session, options) {
      return invoke(VOTING_ENDPOINTS.closeSession, session, readPublicBallot, (ballot) => (
        ballot.status === 'closed' && sameVoteSession(session, ballot.session)
      ), options);
    },
    getBallot(session, options) {
      return invoke(VOTING_ENDPOINTS.getBallot, session, readPublicBallot, (ballot) => (
        sameVoteSessionId(session, ballot.session)
      ), options);
    },
    submitVote(input, options) {
      return invoke(VOTING_ENDPOINTS.submitVote, input, readVoteReceipt, ({ session }) => (
        sameVoteSession(input.session, session)
      ), options);
    },
    getResults(session, options) {
      return invoke(VOTING_ENDPOINTS.getResults, session, readVoteResults, (value) => (
        sameVoteSession(session, value.session)
      ), options);
    },
  };
}
