import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDirectedCreative } from './creative.ts';
import { preparePeakPreview } from './frame.ts';
import { createHostedDirectorHandler } from './hosted.ts';
import { decodeDirectorFrame } from './jpeg.ts';
import { createDirectorRequests } from './requests.ts';
import { createDirectorService } from './service.ts';

const jpeg = [
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaAD',
  'AAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEi',
  'AAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGh',
  'CCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqi',
  'o6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYH',
  'CAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpD',
  'REVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ',
  '2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8P',
  'Dw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwD',
  'AQACEQMRAD8A/JeiiivvD5c//9k=',
].join('');
const jpegBytes = Buffer.from(jpeg, 'base64');
const frameStart = jpegBytes.indexOf(Buffer.from([0xff, 0xc0]));
const cleanJpeg = Buffer.concat([jpegBytes.subarray(0, 2), jpegBytes.subarray(frameStart)]);
const comment = Buffer.from([0xff, 0xfe, 0x00, 0x06, 0x6e, 0x6f, 0x74, 0x65]);
const commentedJpeg = Buffer.concat([jpegBytes.subarray(0, -2), comment, jpegBytes.subarray(-2)]);
const peak = 'data:image/jpeg;base64,' + jpeg;
const basis = {
  projectId: 'project', projectRevision: 1, clipRevision: 1, kitId: 'kit',
  kitRevision: 0, creativeRevision: 2,
};
const targetKit = { kitId: 'kit', kitRevision: 0 };
const analysis = { peakTimeSec: 1, impactX: 0.5, impactY: 0.9, motionType: 'drop', dominantColorName: 'red' };
const input = { requestId: 'first', basis, targetKit, analysis, frameJpegBase64: jpeg };
const intent = { basis, targetKit, analysis, frameJpegBase64: jpeg, editVersion: 0 };
const variant = { stylePreset: 'black_ink', freezeOffsetSec: -0.10, draftSfx: 'E@SY M0N3Y', directorsNote: 'Hold the peak.' };
const output = {
  detectedAction: 'Landing', recommendedSlot: 'B', aiScore: 83, winnerRationale: 'B reveals the impact.',
  variants: { A: variant, B: { ...variant, stylePreset: 'neon_pulse' }, C: { ...variant, stylePreset: 'halftone_comic' }, D: { ...variant, stylePreset: 'neon_pulse' }, E: variant },
};

function ready(request, recommendation = output) {
  const { requestId, basis, targetKit } = request;
  return { status: 'ready', value: { requestId, basis, targetKit, output: recommendation } };
}

test('accepts a single JPEG, strips APP and COM segments, and checks dimensions and size', async () => {
  const valid = decodeDirectorFrame(jpeg);
  assert.equal(valid.width, 1);
  assert.equal(valid.height, 1);
  assert.deepEqual(Buffer.from(valid.bytes), cleanJpeg);
  assert.equal(await preparePeakPreview(peak), cleanJpeg.toString('base64'));
  assert.deepEqual(Buffer.from(decodeDirectorFrame(commentedJpeg.toString('base64')).bytes), cleanJpeg);
  assert.equal(decodeDirectorFrame(jpeg.replace(/.{4}$/, 'AAAA')), null);
  assert.equal(decodeDirectorFrame('A'.repeat(350_000)), null);
  await assert.rejects(preparePeakPreview('data:image/png;base64,test'), /JPEG/);

  const portrait = Buffer.from(jpeg, 'base64');
  portrait.writeUInt16BE(910, portrait.indexOf(Buffer.from([0xff, 0xc0])) + 5);
  assert.equal(decodeDirectorFrame(portrait.toString('base64')), null);
});

test('rejects multiple images, data after EOI, and empty scan data', async () => {
  const doubled = Buffer.concat([jpegBytes, jpegBytes]).toString('base64');
  const trailing = Buffer.concat([jpegBytes, Buffer.from([0, 0xff, 0xd9])]).toString('base64');
  const scanStart = jpegBytes.indexOf(Buffer.from([0xff, 0xda]));
  const scanEnd = scanStart + 2 + jpegBytes.readUInt16BE(scanStart + 2);
  const emptyScan = Buffer.concat([jpegBytes.subarray(0, scanEnd), jpegBytes.subarray(-2)]).toString('base64');
  assert.equal(decodeDirectorFrame(doubled), null);
  assert.equal(decodeDirectorFrame(trailing), null);
  assert.equal(decodeDirectorFrame(emptyScan), null);
  await assert.rejects(preparePeakPreview('data:image/jpeg;base64,' + doubled), /could not be read/);
});

test('preserves the complete scan stream in a progressive JPEG', () => {
  const progressive = [
    '/9j/4AAQSkZJRgABAQAASABIAAD/4QBARXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAABKADAAQAAAABAAAABAAA',
    'AAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8IAEQgABAAEAwEiAAIRAQMRAf/EAB8A',
    'AAEFAQEBAQEBAAAAAAAAAAMCBAEFAAYHCAkKC//EAMMQAAEDAwIEAwQGBAcGBAgGcwECAAMRBBIhBTETIhAGQVEyFGFxIweBIJFCFaFSM7EkYjAW',
    'wXLRQ5I0ggjhU0AlYxc18JNzolBEsoPxJlQ2ZJR0wmDShKMYcOInRTdls1V1pJXDhfLTRnaA40dWZrQJChkaKCkqODk6SElKV1hZWmdoaWp3eHl6',
    'hoeIiYqQlpeYmZqgpaanqKmqsLW2t7i5usDExcbHyMnK0NTV1tfY2drg5OXm5+jp6vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAQIAAwQF',
    'BgcICQoL/8QAwxEAAgIBAwMDAgMFAgUCBASHAQACEQMQEiEEIDFBEwUwIjJRFEAGMyNhQhVxUjSBUCSRoUOxFgdiNVPw0SVgwUThcvEXgmM2cCZF',
    'VJInotIICQoYGRooKSo3ODk6RkdISUpVVldYWVpkZWZnaGlqc3R1dnd4eXqAg4SFhoeIiYqQk5SVlpeYmZqgo6SlpqeoqaqwsrO0tba3uLm6wMLD',
    'xMXGx8jJytDT1NXW19jZ2uDi4+Tl5ufo6ery8/T19vf4+fr/2wBDAAICAgICAgMCAgMFAwMDBQYFBQUFBggGBgYGBggKCAgICAgICgoKCgoKCgoM',
    'DAwMDAwODg4ODg8PDw8PDw8PDw//2wBDAQICAgQEBAcEBAcQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ',
    'EBAQEBD/2gAMAwEAAhEDEQAAAfnHbfcfM//aAAgBAQABBQJ//9oACAEDEQE/AX//2gAIAQIRAT8Bf//aAAgBAQAGPwJ//8QAMxABAAMAAgICAgID',
    'AQEAAAILAREAITFBUWFxgZGhscHw0RDh8SAwQFBgcICQoLDA0OD/2gAIAQEAAT8hv//aAAwDAQACEQMRAAAQA//EADMRAQEBAAMAAQIFBQEBAAEB',
    'CQEAESExEEFRYSBx8JGBobHRweHxMEBQYHCAkKCwwNDg/9oACAEDEQE/EL//2gAIAQIRAT8Qv//aAAgBAQABPxC//9k=',
  ].join('');
  const raw = Buffer.from(progressive, 'base64');
  const startOfScan = Buffer.from([0xff, 0xda]);
  assert.ok(raw.indexOf(startOfScan, raw.indexOf(startOfScan) + 2) > 0);
  const frame = decodeDirectorFrame(progressive);
  assert.deepEqual([frame.width, frame.height], [4, 4]);
  const clean = Buffer.from(frame.bytes);
  assert.equal(clean.includes(Buffer.from('Exif')), false);
  assert.ok(clean.indexOf(startOfScan, clean.indexOf(startOfScan) + 2) > 0);
  assert.deepEqual(Buffer.from(decodeDirectorFrame(clean.toString('base64')).bytes), clean);
});

test('resizes a portrait preview to the longest-side limit and releases the bitmap', async () => {
  const base64WithSize = (width, height) => {
    const bytes = Buffer.from(jpeg, 'base64');
    const header = bytes.indexOf(Buffer.from([0xff, 0xc0]));
    bytes.writeUInt16BE(height, header + 5);
    bytes.writeUInt16BE(width, header + 7);
    return bytes.toString('base64');
  };
  let closed = false;
  const bitmap = { width: 512, height: 910, close: () => { closed = true; } };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (...args) => assert.deepEqual(args, [bitmap, 0, 0, 288, 512]),
    }),
    toDataURL: (type) => `data:${type};base64,${base64WithSize(canvas.width, canvas.height)}`,
  };
  const originalBitmap = globalThis.createImageBitmap;
  const originalDocument = globalThis.document;
  try {
    globalThis.createImageBitmap = async () => bitmap;
    globalThis.document = { createElement: () => canvas };
    const resized = decodeDirectorFrame(await preparePeakPreview('data:image/jpeg;base64,' + base64WithSize(512, 910)));
    assert.equal(resized.width, 288);
    assert.equal(resized.height, 512);
    assert.equal(closed, true);
  } finally {
    if (originalBitmap) globalThis.createImageBitmap = originalBitmap;
    else delete globalThis.createImageBitmap;
    if (originalDocument) globalThis.document = originalDocument;
    else delete globalThis.document;
  }
});

test('projects only the allowed request fields and checks every AI variant', async () => {
  const direct = createDirectorService({
    async invoke(name, body) {
      assert.equal(name, 'director/direct');
      assert.deepEqual(body, { ...input, frameJpegBase64: cleanJpeg.toString('base64') });
      return ready(body);
    },
  });
  const result = await direct.direct({
    ...input, rawClip: 'private',
    analysis: { ...analysis, rawClip: 'private' },
    basis: { ...basis, ownerId: 'owner', clip: { private: true } },
  });
  assert.equal(result.status, 'ready');

  const failures = [
    { ...output, aiScore: 101 },
    { ...output, aiScore: 45.5 },
    { ...output, recommendedSlot: 'RAW' },
    { ...output, winnerRationale: '' },
    { ...output, variants: { A: variant, B: variant } },
    { ...output, variants: { ...output.variants, F: variant } },
    { ...output, variants: { ...output.variants, A: { ...variant, stylePreset: 'unknown' } } },
    { ...output, variants: { ...output.variants, A: { ...variant, freezeOffsetSec: 0.05 } } },
    { ...output, variants: { ...output.variants, A: { ...variant, directorsNote: ' ' } } },
  ];
  for (const candidate of failures) {
    const invalid = createDirectorService({ invoke: async () => ready(input, candidate) });
    assert.equal((await invalid.direct(input)).error.code, 'unexpected');
  }
  const stale = createDirectorService({ invoke: async () => ready({ ...input, requestId: 'different' }) });
  assert.equal((await stale.direct(input)).error.code, 'stale_revision');
});

test('rejects invalid preview data before calling the function transport', async () => {
  const direct = createDirectorService({ invoke: () => assert.fail('invalid images must stay local') });
  assert.equal((await direct.direct({ ...input, frameJpegBase64: 'PNG' })).error.code, 'invalid_input');
  assert.equal((await direct.direct({ ...input, analysis: { ...analysis, impactX: 1.1 } })).error.code, 'invalid_input');
});

test('deduplicates pending and completed work for the same studio draft', async () => {
  let called = 0;
  const service = {
    async direct(request) {
      called++;
      return ready(request);
    },
  };
  const requests = createDirectorRequests(service, () => intent);
  const first = requests.request(intent);
  const duplicate = requests.request(intent);
  assert.equal(first, duplicate);
  assert.equal((await first).status, 'ready');
  assert.equal((await requests.request(intent)).status, 'ready');
  assert.equal(called, 1);
});

test('drops a pending recommendation after a draft edit, clip change, kit change, or cleanup', async () => {
  for (const next of [
    { ...intent, editVersion: 1 },
    { ...intent, basis: { ...basis, clipRevision: 2 } },
    { ...intent, targetKit: { ...targetKit, kitRevision: 1 } },
    null,
  ]) {
    let current = intent;
    let finish;
    const service = { direct: (request) => new Promise((resolve) => { finish = () => resolve(ready(request)); }) };
    const requests = createDirectorRequests(service, () => current);
    const pending = requests.request(intent);
    await Promise.resolve();
    if (next === null) requests.invalidate();
    current = next ?? intent;
    finish();
    assert.equal((await pending).error.code, 'stale_revision');
  }
});

test('bounds a hung request and respects throttling without automatic retries', async () => {
  let signal;
  const hung = { direct: (_, options) => { signal = options.signal; return new Promise(() => {}); } };
  const deadline = await createDirectorRequests(hung, () => intent, 5).request(intent);
  assert.match(deadline.error.message, /timed out/);
  assert.equal(signal.aborted, true);

  let called = 0;
  const throttled = createDirectorRequests({ direct: async () => {
    called++;
    return { status: 'failed', error: { code: 'rate_limited', message: 'Wait.', retryAfterMs: 1000 } };
  } }, () => intent);
  assert.equal((await throttled.request(intent)).error.code, 'rate_limited');
  assert.equal((await throttled.request(intent)).error.code, 'rate_limited');
  assert.equal(called, 1);
});

const look = { brandName: 'Kit', primaryHex: '#001122', accentHex: '#eeeeee', fontFamily: 'sans-serif', logoAssetId: null };
const kit = { ...look, ...targetKit, ownerId: 'creator', category: 'Sportsbook', tone: 'Bold',
  bannedWords: ['EASY MONEY'], fallbackSfx: ['CLUTCH!'] };
const project = { ...basis, ownerId: kit.ownerId, clip: { assetId: 'raw-asset' } };
const request = (body = input) => new Request('https://example.test/director/direct', { method: 'POST', body: JSON.stringify(body) });

test('uses the same guardrails for AI and manual drafts', () => {
  const result = buildDirectedCreative({ look, analysis, showSafeZones: true, showWatermark: false }, ready(input).value, kit);
  assert.equal(result.creative.variants.A.copy.wasBlocked, true);
  assert.equal(result.creative.variants.A.copy.finalSfx, 'CLUTCH!');
  assert.equal(result.edits.variants.A.draftSfx, variant.draftSfx);
  assert.equal(result.creative.variants.A.directorsNote, variant.directorsNote);
});

test('hosted adapter stages one private image and sends only narrow model context', async () => {
  const calls = [];
  let recommendation = output;
  const handler = createHostedDirectorHandler({
    getCreatorId: async () => kit.ownerId,
    getProject: async () => project,
    getBrandKit: async () => kit,
    core: {
      UploadPrivateFile: async ({ file }) => {
        calls.push('upload');
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), cleanJpeg);
        assert.equal(file.type, 'image/jpeg');
        return { file_uri: 'private/peak-preview.jpg' };
      },
      CreateFileSignedUrl: async (params) => {
        calls.push('sign');
        assert.deepEqual(params, { file_uri: 'private/peak-preview.jpg', expires_in: 60 });
        return { signed_url: 'https://example.test/signed-peak-preview' };
      },
      InvokeLLM: async (params) => {
        calls.push('model');
        assert.deepEqual(params.file_urls, ['https://example.test/signed-peak-preview']);
        assert.deepEqual(params.response_json_schema.properties.variants.required, ['A', 'B', 'C', 'D', 'E']);
        assert.deepEqual(params.response_json_schema.properties.variants.properties.A.properties.stylePreset.enum,
          ['black_ink', 'neon_pulse', 'halftone_comic']);
        assert.match(params.prompt, /"motionType":"drop"/);
        assert.doesNotMatch(params.prompt, /raw-asset|projectId|creator|kitId/);
        return recommendation;
      },
    },
  });
  const payload = { ...input, frameJpegBase64: commentedJpeg.toString('base64') };
  assert.deepEqual(await (await handler(request(payload))).json(), ready(input));
  assert.deepEqual(calls, ['upload', 'sign', 'model']);

  const concatenated = Buffer.concat([jpegBytes, jpegBytes]).toString('base64');
  assert.equal((await (await handler(request({ ...input, frameJpegBase64: concatenated }))).json()).error.code, 'invalid_input');
  assert.deepEqual(calls, ['upload', 'sign', 'model']);

  recommendation = { ...output, variants: { ...output.variants, A: { ...variant, stylePreset: 'oil_paint' } } };
  assert.equal((await (await handler(request(payload))).json()).error.code, 'unexpected');
});

test('hosted adapter rejects missing owner access and stale state before staging media', async () => {
  const noMedia = { UploadPrivateFile: () => assert.fail('unauthorized requests must never upload') };
  const dependencies = {
    getProject: async () => project,
    getBrandKit: async () => kit,
    core: noMedia,
  };
  const anonymous = createHostedDirectorHandler({ ...dependencies, getCreatorId: async () => null });
  assert.equal((await (await anonymous(request())).json()).error.code, 'unauthenticated');
  const otherCreator = createHostedDirectorHandler({ ...dependencies, getCreatorId: async () => 'different' });
  assert.equal((await (await otherCreator(request())).json()).error.code, 'stale_revision');
  const stale = createHostedDirectorHandler({
    ...dependencies, getCreatorId: async () => kit.ownerId,
    getProject: async () => ({ ...project, creativeRevision: 3 }),
  });
  assert.equal((await (await stale(request())).json()).error.code, 'stale_revision');
});

test('hosted adapter rejects results after a revision change and surfaces provider throttling', async () => {
  let revision = project.creativeRevision;
  const dependencies = {
    getCreatorId: async () => kit.ownerId,
    getProject: async () => ({ ...project, creativeRevision: revision }),
    getBrandKit: async () => kit,
  };
  const core = {
    UploadPrivateFile: async () => ({ file_uri: 'private/peak-preview.jpg' }),
    CreateFileSignedUrl: async () => ({ signed_url: 'https://example.test/signed-peak-preview' }),
  };
  const handler = createHostedDirectorHandler({
    ...dependencies,
    core: { ...core, InvokeLLM: async () => { revision++; return output; } },
  });
  assert.equal((await (await handler(request())).json()).error.code, 'stale_revision');
  revision = project.creativeRevision;
  const throttled = createHostedDirectorHandler({
    ...dependencies,
    core: { ...core, InvokeLLM: async () => { throw { response: { status: 429 } }; } },
  });
  assert.equal((await (await throttled(request())).json()).error.code, 'rate_limited');
});
