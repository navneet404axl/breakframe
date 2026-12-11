import assert from 'node:assert/strict';
import test from 'node:test';
import { createBase44Adapters, createBase44Services } from './client.ts';
import { creatorLoginReturn } from './loginReturn.ts';

const target = { projectId: 'project-a', projectRevision: 2, clipRevision: 0 };
const pairRef = { pairingId: 'pair-1', studioSessionId: 'studio-1', target };
const token = 'a'.repeat(64);
const success = (value) => Response.json({ status: 'ready', value });

test('creator login returns to live Studio or capture and keeps tokens out of the return URL', () => {
  const origin = 'https://studio.example';
  const project = '0123456789abcdef01234567';
  assert.equal(creatorLoginReturn(origin, '/').href, origin + '/studio?mode=live');
  assert.equal(creatorLoginReturn(origin, '/studio?mode=live&project=' + project + '&access_token=discarded').href,
    origin + '/studio?mode=live&project=' + project);
  assert.equal(creatorLoginReturn(origin, '/capture?mode=local').href, origin + '/capture');
  for (const target of ['//other.example/studio', '/login', '/vote/project-a', '/capture#pair=private', '/capture?pair=private']) {
    assert.equal(creatorLoginReturn(origin, target), null);
  }
});

test('the installed Base44 SDK opens the app login page and provider flow for the same Studio return', (t) => {
  const origin = 'https://creator-test.base44.app';
  const destination = new URL(origin + '/studio?mode=live');
  const location = { origin, href: destination.href, search: '' };
  const topLevelWindow = { location, get parent() { return this; } };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: topLevelWindow });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });

  const services = createBase44Services({ appId: 'creator-app', apiOrigin: origin, loginOrigin: origin });
  assert.equal(services.signIn(destination).status, 'ready');
  let request = new URL(location.href);
  assert.equal(request.origin + request.pathname, origin + '/login');
  assert.equal(request.searchParams.get('from_url'), destination.href);

  assert.equal(services.login.withGoogle(destination).status, 'ready');
  request = new URL(location.href);
  assert.equal(request.origin + request.pathname, origin + '/api/apps/auth/login');
  assert.equal(request.searchParams.get('app_id'), 'creator-app');
  assert.equal(request.searchParams.get('from_url'), destination.href);
  assert.equal(services.login.withGoogle(new URL('https://other.example/studio')).error.code, 'invalid_input');
  assert.equal(location.href, request.href);
});

test('forwards function requests with a cancellable SDK fetch and validates the envelope', async () => {
  const requests = [];
  const client = {
    functions: { fetch: async (...args) => { requests.push(args); return success({ ok: true }); } },
  };
  const { functions } = createBase44Adapters(client);
  const controller = new AbortController();
  const result = await functions.invoke('voting/getBallot', { projectId: 'project-a' }, { signal: controller.signal });
  assert.deepEqual(result, { status: 'ready', value: { ok: true } });
  assert.equal(requests[0][0], 'voting/getBallot');
  assert.equal(requests[0][1].signal, controller.signal);
  assert.deepEqual(JSON.parse(requests[0][1].body), { projectId: 'project-a' });
  controller.abort();
  assert.equal((await functions.invoke('voting/getBallot', {}, { signal: controller.signal })).error.code, 'cancelled');
  assert.equal(requests.length, 1);
});

test('uses the installed SDK app-hosted function URL for anonymous requests and propagates abort', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    if (requests.length === 1) return success({ open: true });
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  });
  const generic = createBase44Services({ appId: 'app-id', apiOrigin: 'https://base44.app' });
  assert.equal((await generic.functions.invoke('voting/getBallot', {})).status, 'unavailable');
  assert.equal(requests.length, 0);

  const { functions } = createBase44Services({
    appId: 'app-id', apiOrigin: 'https://verified-app.base44.app', loginOrigin: 'https://verified-app.base44.app',
  });
  assert.deepEqual(await functions.invoke('voting/getBallot', { projectId: 'public-project' }), { status: 'ready', value: { open: true } });
  assert.equal(requests[0].url, 'https://verified-app.base44.app/api/functions/voting/getBallot');
  assert.deepEqual(JSON.parse(requests[0].init.body), { projectId: 'public-project' });
  const controller = new AbortController();
  const pending = functions.invoke('voting/getBallot', {}, { signal: controller.signal });
  controller.abort();
  assert.equal((await pending).error.code, 'cancelled');
  assert.equal(requests[1].init.signal, controller.signal);
});

test('installed SDK creator lookup starts an authenticated fetch per attempt and cancelled 401 cannot clear the session', async (t) => {
  const session = 'creator-test-session';
  const tokens = new Map([['base44_access_token', session], ['token', session]]);
  const storage = {
    getItem: (key) => tokens.get(key) ?? null,
    setItem: (key, value) => tokens.set(key, value),
    removeItem: (key) => tokens.delete(key),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { location: { search: '', origin: 'https://studio.example' }, localStorage: storage },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });

  let releaseFirst;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    if (requests.length === 1) return new Promise((resolve) => { releaseFirst = resolve; });
    if (requests.length === 2) return Response.json({ id: 'owner' });
    return new Response(null, { status: 401 });
  });
  const apiOrigin = 'https://creator-review.base44.app';
  const { creator } = createBase44Services({ appId: 'creator-app', apiOrigin });
  const controller = new AbortController();
  const first = creator.getCreator({ signal: controller.signal });
  controller.abort();
  const second = await creator.getCreator();
  assert.deepEqual(second, { status: 'ready', value: { creatorId: 'owner' } });
  assert.equal(requests.length, 2);
  for (const { url, init } of requests) {
    assert.equal(url, apiOrigin + '/api/apps/creator-app/entities/User/me');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${session}`);
    assert.equal(new Headers(init.headers).get('X-App-Id'), 'creator-app');
  }
  assert.equal(requests[0].init.signal, controller.signal);
  releaseFirst(new Response(null, { status: 401 }));
  assert.equal((await first).error.code, 'cancelled');
  assert.equal(tokens.get('base44_access_token'), session);
  assert.deepEqual(await creator.getCreator(), { status: 'ready', value: null });
  assert.equal(tokens.size, 0);
});

test('distinguishes disabled operations, rate limits, missing configuration and malformed replies', async () => {
  const unavailable = createBase44Adapters(null);
  assert.equal((await unavailable.projects.listBrandKits()).status, 'unavailable');
  const responses = [
    new Response('Not Found', { status: 404 }),
    new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '3' } }),
    Response.json({ status: 'ok' }),
  ];
  const { functions } = createBase44Adapters({ functions: { fetch: async () => responses.shift() } });
  assert.equal((await functions.invoke('missing', {})).status, 'unavailable');
  assert.equal((await functions.invoke('busy', {})).error.retryAfterMs, 3000);
  assert.equal((await functions.invoke('malformed', {})).error.code, 'unexpected');
});

test('polling projects a token-free ref and rejects a receipt from another studio', async () => {
  const receipt = {
    ...pairRef, studioSessionId: 'studio-2', uploadRequestId: 'upload-1', previous: target,
    current: { ...target, projectRevision: 3, clipRevision: 1 },
    clip: { assetId: 'asset-1', fileName: 'take.mov', contentType: 'video/quicktime', sizeBytes: 32 },
  };
  const { captures } = createBase44Adapters({
    functions: { fetch: async (path, init) => {
      assert.equal(path, 'capture/pollPairing');
      assert.equal(init.body.includes(token), false);
      assert.deepEqual(JSON.parse(init.body), pairRef);
      return success({ status: 'received', receipt });
    } },
  });
  assert.equal((await captures.pollPairing({ ...pairRef, token })).error.code, 'stale_revision');
});

test('uploads private bytes over multipart and rejects the wrong signed asset', async () => {
  const receipt = {
    ...pairRef, uploadRequestId: 'upload-1', previous: target,
    current: { ...target, projectRevision: 3, clipRevision: 1 },
    clip: { assetId: 'asset-1', fileName: 'take.mov', contentType: 'video/quicktime', sizeBytes: 32 },
  };
  const { uploads } = createBase44Adapters({
    functions: { fetch: async (path, init) => {
      if (path === 'project/getAssetSource') return success({ assetId: 'another-asset', url: 'https://store.example/video', expiresAt: null });
      assert.equal(path, 'capture/uploadCapture');
      assert.ok(init.body instanceof FormData);
      assert.deepEqual(JSON.parse(init.body.get('input')), { requestId: 'upload-1', pairingToken: token });
      assert.equal(init.body.get('file').size, 32);
      assert.equal(init.headers, undefined);
      return success(receipt);
    } },
  });
  const file = new File([new Uint8Array(32)], 'take.mov', { type: 'video/quicktime' });
  assert.deepEqual(await uploads.uploadCapture({ requestId: 'upload-1', pairingToken: token, file }),
    { status: 'ready', value: receipt });
  assert.equal((await uploads.getAssetSource('asset-1')).error.code, 'stale_revision');
});

test('reports a signed-out creator without treating a permission failure as signed-out', async () => {
  const { creator } = createBase44Adapters({
    auth: { me: async () => { throw { response: { status: 401 } }; } },
  });
  assert.deepEqual(await creator.getCreator(), { status: 'ready', value: null });
  const blocked = createBase44Adapters({ auth: { me: async () => ({ id: 'disabled', disabled: true }) } });
  assert.equal((await blocked.creator.getCreator()).error.code, 'forbidden');
});

test('accepts an unchanged active kit and requires a new cleared creative for a real switch', async () => {
  const stamp = new Date().toISOString();
  const active = { kitId: 'one', kitRevision: 1 };
  const nextKit = { kitId: 'two', kitRevision: 2 };
  const project = {
    ...target, ...active, creativeRevision: 2, ownerId: 'owner', title: 'Original', createdAt: stamp, updatedAt: stamp,
    status: 'awaiting_clip', clip: null, creative: null, approval: null, oasisSyncedFingerprint: null,
  };
  const changed = { ...project, ...nextKit, projectRevision: 3, creativeRevision: 3 };
  const replies = [project, changed, { ...changed, creativeRevision: 2 }];
  const { projects } = createBase44Adapters({ functions: { fetch: async () => success(replies.shift()) } });
  assert.equal((await projects.selectBrandKit({ expected: project, kit: active, requestId: 'same' })).status, 'ready');
  assert.equal((await projects.selectBrandKit({ expected: project, kit: nextKit, requestId: 'switch' })).status, 'ready');
  assert.equal((await projects.selectBrandKit({ expected: project, kit: nextKit, requestId: 'wrong-revision' })).error.code, 'stale_revision');
});
