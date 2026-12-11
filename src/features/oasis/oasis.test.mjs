import assert from 'node:assert/strict';
import test from 'node:test';
import { createOasisReview } from '../../../backend/hosted/oasis.ts';

const creatorId = 'owner-test';
const roomId = '00000000-0000-0000-0000-000000000001';
const orgId = '00000000-0000-0000-0000-000000000002';
const reviewerIds = [3, 4, 5].map((index) => `00000000-0000-0000-0000-00000000000${index}`);
const settings = { apiKey: 'test-only-key', target: JSON.stringify({ creatorId, roomId, orgId, reviewerIds }) };
const room = { id: roomId, org_id: orgId, visibility: 'private', archived: false, agent_participants: reviewerIds };
const fingerprint = `sha256:${'a'.repeat(64)}`;
const variant = {
  stylePreset: 'black_ink', freezeOffsetSec: 0,
  copy: { finalSfx: 'CLUTCH!', draftSfx: 'DRAFT THAT MUST STAY PRIVATE' },
};
const project = {
  creative: { analysis: { motionType: 'jump' }, variants: { A: variant, B: variant, C: variant, D: variant, E: variant } },
  clip: { assetId: 'PRIVATE_CLIP' },
};
const kit = { brandName: 'Test Brand', category: 'Sport', tone: 'Focused', bannedWords: ['PRIVATE BAN LIST'] };

test('Oasis is restricted to the configured creator, room, workspace and reviewer membership', async () => {
  assert.equal(createOasisReview('other-owner', settings), null);
  assert.equal(createOasisReview(creatorId, { ...settings, apiKey: '' }), null);
  for (const mismatched of [
    { ...room, org_id: roomId }, { ...room, visibility: 'public' }, { ...room, archived: true },
    { ...room, agent_participants: reviewerIds.slice(1) },
  ]) {
    const methods = [];
    const review = createOasisReview(creatorId, settings, async (url, { method }) => {
      methods.push(method);
      assert.equal(url, `https://api.joinoasis.com/api/v1/organizations/${orgId}/rooms?room_ids=${roomId}&limit=1`);
      return Response.json([mismatched]);
    });
    assert.equal((await review.send(project, kit, fingerprint)).status, 'unavailable');
    assert.deepEqual(methods, ['GET']);
  }
});

test('Oasis sends guarded metadata for all five cuts and uses the same idempotency key on retry', async () => {
  const posts = [];
  const review = createOasisReview(creatorId, settings, async (url, options) => {
    assert.equal(options.headers['X-API-Key'], settings.apiKey);
    assert.equal(options.redirect, 'manual');
    if (options.method === 'GET') return Response.json([room]);
    assert.equal(url, `https://api.joinoasis.com/api/v1/rooms/${roomId}/messages`);
    posts.push(JSON.parse(options.body));
    if (posts.length === 1) return Response.json({ error: 'test failure' }, { status: 503 });
    return Response.json({ id: orgId, room_id: roomId, mentions: reviewerIds }, { status: 201 });
  });
  assert.deepEqual(await review.status(), { status: 'ready', value: true });
  assert.equal((await review.send(project, kit, fingerprint)).status, 'failed');
  assert.deepEqual(await review.send(project, kit, fingerprint), { status: 'ready', value: true });
  assert.deepEqual(posts[0], posts[1]);
  assert.deepEqual(posts[0].mentions, reviewerIds);
  assert.equal(posts[0].idempotency_key, `breakframe-review:${'a'.repeat(64)}`);
  const data = JSON.parse(posts[0].content.split('\n\n')[1]);
  assert.deepEqual(data.cuts.map(({ slot, finalCopy }) => [slot, finalCopy]), [
    ['A', 'CLUTCH!'], ['B', 'CLUTCH!'], ['C', 'CLUTCH!'], ['D', 'CLUTCH!'], ['E', 'CLUTCH!'],
  ]);
  assert.doesNotMatch(posts[0].content, /PRIVATE|DRAFT|test-only-key/);
});
