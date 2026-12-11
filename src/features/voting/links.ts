import type { VoteSessionId } from '../../../backend/base44/shared/contracts/voting.ts';
import { publicHttpsOrigin } from '../../utils/publicOrigin.ts';
import { readVoteSessionId } from './protocol.ts';

export function readBallotLink(url: URL): VoteSessionId | null {
  const match = /^\/vote\/([^/]+)\/?$/.exec(url.pathname);
  const sessions = url.searchParams.getAll('session');
  if (!match || sessions.length !== 1) return null;
  try {
    return readVoteSessionId({ projectId: decodeURIComponent(match[1]), voteSessionId: sessions[0] });
  } catch {
    return null;
  }
}

export function buildPublicBallotUrl(
  publicOrigin: string | URL | null | undefined,
  session: VoteSessionId,
): URL | null {
  const origin = publicHttpsOrigin(publicOrigin);
  if (!origin || !readVoteSessionId(session) || ['.', '..'].includes(session.projectId)) return null;
  try {
    const url = new URL(`/vote/${encodeURIComponent(session.projectId)}`, origin);
    url.searchParams.set('session', session.voteSessionId);
    return url;
  } catch {
    return null;
  }
}
