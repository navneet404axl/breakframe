import assert from 'node:assert/strict';
import test from 'node:test';
import { createHostedRepositories } from '../../../../backend/hosted/repository.ts';
import { createVotingHandlers } from '../../../features/voting/server.ts';

test('a ballot for a missing hosted project expires regardless of whether its ID fits Base44', async () => {
  const lookupIds = [];
  const repos = createHostedRepositories({
    asServiceRole: {
      entities: {
        Project: {
          async filter({ id }, { limit }) {
            assert.match(id, /^[a-f0-9]{24}$/);
            assert.equal(limit, 1);
            lookupIds.push(id);
            return { items: [], has_more: false, next_cursor: null };
          },
        },
      },
      integrations: { Core: {} },
    },
  });
  const voting = createVotingHandlers(repos.voting);
  const voteSessionId = crypto.randomUUID();
  const expired = { status: 'failed', error: { code: 'expired', message: 'This ballot has ended.' } };
  const missingId = '0123456789abcdef01234567';

  assert.deepEqual(await voting.getBallot({ projectId: crypto.randomUUID(), voteSessionId }), expired);
  assert.deepEqual(await voting.getBallot({ projectId: missingId, voteSessionId }), expired);
  assert.deepEqual(lookupIds, [missingId]);
});
