import {
  isVoteChoice,
  sameVoteSession,
  type VoteChoice,
  type VoteSessionId,
  type VoteSessionRef,
  type VoteSubmission,
} from '../../../backend/base44/shared/contracts/voting.ts';
import type { VotingService } from '../../contracts/services.ts';
import { readPublicBallot, readVoteReceipt, sameVoteSessionId } from './protocol.ts';
import { requestWithinDeadline } from './request.ts';

export type BallotState =
  | { readonly status: 'loading' | 'closed' }
  | { readonly status: 'submitted'; readonly choice: VoteChoice; readonly recordedChoice: VoteChoice }
  | { readonly status: 'load_failed' | 'unavailable'; readonly message: string }
  | { readonly status: 'choosing'; readonly choice: VoteChoice | null }
  | { readonly status: 'submitting'; readonly choice: VoteChoice }
  | { readonly status: 'submit_failed'; readonly choice: VoteChoice; readonly message: string };

export interface BallotControllerOptions {
  readonly service: Pick<VotingService, 'getBallot' | 'submitVote'>;
  readonly session: VoteSessionId;
  readonly getVoterSessionId: (session: VoteSessionRef) => string;
  readonly onState: (state: BallotState) => void;
  readonly timeoutMs?: number;
}

export function createBallotController(options: BallotControllerOptions) {
  let state: BallotState = { status: 'loading' };
  let ref: VoteSessionRef | null = null;
  let attempt: VoteSubmission | null = null;
  let request: AbortController | null = null;
  let disposed = false;
  const timeoutMs = options.timeoutMs ?? 12_000;

  function publish(next: BallotState) {
    state = next;
    options.onState(next);
  }

  return {
    async load() {
      if (disposed || request || (state.status !== 'loading' && state.status !== 'load_failed')) return;
      const active = new AbortController();
      request = active;
      publish({ status: 'loading' });
      const result = await requestWithinDeadline(
        active, timeoutMs, (signal) => options.service.getBallot(options.session, { signal }),
        { failure: 'The ballot could not be loaded.', timeout: 'Loading the ballot timed out.' },
      );
      request = null;
      if (disposed) return;
      if (result.status === 'unavailable') {
        publish({ status: 'unavailable', message: result.reason });
      } else if (result.status === 'failed') {
        if (result.error.code === 'expired' || result.error.code === 'not_found') publish({ status: 'closed' });
        else publish({ status: 'load_failed', message: result.error.message });
      } else {
        const ballot = readPublicBallot(result.value);
        if (!ballot || !sameVoteSessionId(ballot.session, options.session)) {
          publish({ status: 'load_failed', message: 'The response did not match this ballot.' });
        } else if (ballot.status === 'closed') {
          publish({ status: 'closed' });
        } else {
          ref = ballot.session;
          publish({ status: 'choosing', choice: null });
        }
      }
    },

    select(choice: VoteChoice) {
      if (!disposed && state.status === 'choosing' && isVoteChoice(choice)) publish({ status: 'choosing', choice });
    },

    async submit() {
      if (disposed || request || !ref || (state.status !== 'choosing' && state.status !== 'submit_failed') || !state.choice) return;
      const choice = state.choice;
      attempt ??= { session: ref, voterSessionId: options.getVoterSessionId(ref), choice };
      const active = new AbortController();
      request = active;
      publish({ status: 'submitting', choice });
      const submission = attempt;
      const result = await requestWithinDeadline(
        active, timeoutMs, (signal) => options.service.submitVote(submission, { signal }),
        { failure: 'The voting service could not be reached.', timeout: 'Submitting the vote timed out.' },
      );
      request = null;
      if (disposed) return;
      if (result.status === 'ready') {
        const receipt = readVoteReceipt(result.value);
        if (receipt && sameVoteSession(receipt.session, submission.session)) {
          publish({ status: 'submitted', choice, recordedChoice: receipt.choice });
        }
        else publish({ status: 'submit_failed', choice, message: 'The response did not match this ballot.' });
      } else if (result.status === 'failed' && ['expired', 'not_found', 'stale_revision'].includes(result.error.code)) {
        publish({ status: 'closed' });
      } else {
        publish({
          status: 'submit_failed',
          choice,
          message: result.status === 'unavailable' ? result.reason : result.error.message,
        });
      }
    },

    dispose() {
      disposed = true;
      request?.abort();
    },
  };
}
