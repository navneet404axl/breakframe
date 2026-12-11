import {
  sameVoteSession,
  type RoomVote,
  type VoteResults,
  type VoteSession,
} from '../../../backend/base44/shared/contracts/voting.ts';
import { isIdentifier, readVoteSubmission } from './protocol.ts';

function isCountableRoomVote(session: VoteSession, vote: RoomVote): boolean {
  const submission = readVoteSubmission(vote);
  if (!submission || !isIdentifier(vote.voteId) || !sameVoteSession(session.session, submission.session)) return false;

  const createdAt = Date.parse(vote.createdAt);
  const openedAt = Date.parse(session.openedAt);
  const closedAt = session.closedAt === null ? Infinity : Date.parse(session.closedAt);
  return Number.isFinite(createdAt) && createdAt >= openedAt && createdAt < closedAt;
}

export function firstVotesByBrowser(session: VoteSession, votes: readonly RoomVote[]): ReadonlyMap<string, RoomVote> {
  const earliest = new Map<string, RoomVote>();
  for (const vote of votes) {
    if (!isCountableRoomVote(session, vote)) continue;
    const previous = earliest.get(vote.voterSessionId);
    const time = Date.parse(vote.createdAt);
    const previousTime = previous ? Date.parse(previous.createdAt) : Infinity;
    if (!previous || time < previousTime || (time === previousTime && vote.voteId < previous.voteId)) {
      earliest.set(vote.voterSessionId, vote);
    }
  }
  return earliest;
}

export function tallyRoomVotes(session: VoteSession, votes: readonly RoomVote[]): VoteResults {
  const earliest = firstVotesByBrowser(session, votes);
  const counts = { RAW: 0, A: 0, B: 0, C: 0, D: 0, E: 0 };
  for (const vote of earliest.values()) counts[vote.choice]++;
  const { projectId, voteSessionId, creativeRevision, fingerprint } = session.session;
  return { session: { projectId, voteSessionId, creativeRevision, fingerprint }, counts, totalVotes: earliest.size };
}
