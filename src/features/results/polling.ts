import { sameVoteSession, type PublicBallot, type VoteResults } from '../../../backend/base44/shared/contracts/voting.ts';
import type { AppMode, ServiceResult, ServiceState, VotingService } from '../../contracts/services.ts';
import { readVoteResults, voteFailure } from '../voting/protocol.ts';
import { requestWithinDeadline } from '../voting/request.ts';

export interface ResultsPollingOptions {
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
}

const MAX_AUTOMATIC_FAILURES = 4;
const MAX_AUTOMATIC_DELAY_MS = 30_000;

export function createResultsPoller(
  service: Pick<VotingService, 'getResults'> | null,
  onState: (state: ServiceState<VoteResults>) => void,
  { intervalMs = 2000, timeoutMs = 10_000 }: ResultsPollingOptions = {},
) {
  let mode: AppMode = 'local';
  let ballot: PublicBallot | null = null;
  let generation = 0;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | null = null;
  let disposed = false;

  function schedule(delay: number) {
    if (delay <= MAX_AUTOMATIC_DELAY_MS) timer = setTimeout(() => void poll(), delay);
  }

  function accept(value: VoteResults, expected: PublicBallot): ServiceResult<VoteResults> {
    const results = readVoteResults(value);
    if (!results) return voteFailure('unexpected', 'The tally could not be read.');
    if (!sameVoteSession(results.session, expected.session)) {
      return voteFailure('stale_revision', 'This tally belongs to a different vote session.');
    }
    return { status: 'ready', value: results };
  }

  async function poll() {
    if (disposed || !ballot || active) return;
    if (!service) {
      onState({ mode, status: 'unavailable', reason: 'Voting is unavailable.' });
      return;
    }

    const version = generation;
    const expected = ballot;
    const request = new AbortController();
    active = request;
    const result = await requestWithinDeadline(
      request, timeoutMs, async (signal) => {
        const response = await service.getResults(expected.session, { signal });
        return response.status === 'ready' ? accept(response.value, expected) : response;
      },
      { failure: 'The tally could not be loaded.', timeout: 'The tally request timed out.' },
    );
    active = null;

    if (disposed) return;
    if (version !== generation) {
      void poll();
      return;
    }
    onState({ mode, ...result });
    if (disposed || version !== generation || active) return;

    if (result.status === 'ready') {
      failures = 0;
      if (expected.status === 'open') schedule(intervalMs);
    } else if (result.status === 'failed' && ['unexpected', 'rate_limited'].includes(result.error.code)) {
      failures++;
      if (failures < MAX_AUTOMATIC_FAILURES) {
        const retryAfterMs = result.error.retryAfterMs ?? 0;
        schedule(Math.max(intervalMs * 2 ** failures, retryAfterMs));
      }
    }
  }

  return {
    setTarget(nextMode: AppMode, nextBallot: PublicBallot | null) {
      if (disposed) return;
      if (mode === nextMode && ballot === nextBallot) return;
      if (
        mode === nextMode && ballot && nextBallot && ballot.status === nextBallot.status
        && sameVoteSession(ballot.session, nextBallot.session)
      ) return;

      generation++;
      failures = 0;
      mode = nextMode;
      ballot = nextBallot;
      clearTimeout(timer);
      active?.abort();
      onState({ mode, status: ballot ? 'loading' : 'idle' });
      void poll();
    },

    retry() {
      if (disposed || !ballot || active) return;
      failures = 0;
      clearTimeout(timer);
      onState({ mode, status: 'loading' });
      void poll();
    },

    dispose() {
      disposed = true;
      clearTimeout(timer);
      active?.abort();
    },
  };
}
