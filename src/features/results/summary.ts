import type { CreativeFingerprint } from '../../../backend/base44/shared/contracts/project.ts';
import { VOTE_CHOICES, type PublicBallot, type VoteChoice, type VoteResults } from '../../../backend/base44/shared/contracts/voting.ts';

export interface DisplayedCreative {
  readonly projectId: string;
  readonly creativeRevision: number;
  readonly fingerprint: CreativeFingerprint | null;
}

export function ballotForCreative(creative: DisplayedCreative | null, ballot: PublicBallot | null): PublicBallot | null {
  if (!creative?.fingerprint || !ballot) return null;
  const { session } = ballot;
  return session.projectId === creative.projectId && session.creativeRevision === creative.creativeRevision
    && session.fingerprint === creative.fingerprint ? ballot : null;
}

export function summarizeAudience(results: VoteResults): {
  readonly leaders: readonly VoteChoice[];
  readonly preference: Readonly<Record<VoteChoice, number>>;
} {
  const { counts, totalVotes } = results;
  const maximum = Math.max(...VOTE_CHOICES.map((choice) => counts[choice]));
  const ratio = (count: number) => totalVotes > 0 ? count / totalVotes : 0;
  return {
    leaders: maximum > 0 ? VOTE_CHOICES.filter((choice) => counts[choice] === maximum) : [],
    preference: {
      RAW: ratio(counts.RAW), A: ratio(counts.A), B: ratio(counts.B),
      C: ratio(counts.C), D: ratio(counts.D), E: ratio(counts.E),
    },
  };
}
