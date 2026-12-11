import type { VoteSessionRef } from '../../../backend/base44/shared/contracts/voting.ts';
import { isIdentifier } from './protocol.ts';

export function createVoterSessionProvider(
  mode: 'live' | 'demo',
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  newId: () => string = () => crypto.randomUUID(),
): (session: VoteSessionRef) => string {
  const memory = new Map<string, string>();

  return ({ projectId, voteSessionId, creativeRevision, fingerprint }) => {
    const key = `breakframe.vote.${mode}.${JSON.stringify([projectId, voteSessionId, creativeRevision, fingerprint])}`;
    const cached = memory.get(key);
    if (cached) return cached;

    let stored: string | null | undefined;
    try { stored = storage?.getItem(key); } catch { /* storage is optional */ }
    const id = isIdentifier(stored) ? stored : newId();
    memory.set(key, id);
    if (stored !== id) {
      try { storage?.setItem(key, id); } catch { /* retain the id for this view */ }
    }
    return id;
  };
}
