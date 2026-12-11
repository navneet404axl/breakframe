import { sameCreativeRevision, sameProjectClipRevision } from '../../../backend/base44/shared/contracts/project.ts';
import type { BrandKit, Project, StoredAsset } from '../../../backend/base44/shared/contracts/project.ts';
import { sameVoteSession } from '../../../backend/base44/shared/contracts/voting.ts';
import type { RoomVote, VoteSessionId } from '../../../backend/base44/shared/contracts/voting.ts';
import type { ServiceResult } from '../../../backend/base44/shared/contracts/result.ts';
import type { CaptureService, ProjectService, RequestOptions, UploadService, VotingService } from '../../contracts/services.ts';
import { brandGuardrails } from '../../features/brand/guardrails.ts';
import { createVotingHandlers } from '../../features/voting/server.ts';
import type { VotingProjectRecord, VotingRepository } from '../../features/voting/server.ts';
import { DEFAULT_BRAND_KITS } from '../base44/server/brandKits.ts';
import { createCaptureServer } from '../base44/server/capture.ts';
import type { CaptureAssetRepository, CaptureProjectRecord, CaptureProjectRepository } from '../base44/server/capture.ts';
import { createProjectServer } from '../base44/server/projects.ts';
import type { CreatorProjectRepository, ProjectServerRecord } from '../base44/server/projects.ts';
import { change, read, readAll } from './database.ts';

const OWNER = 'this-browser';

export const LOCAL_KITS: readonly BrandKit[] = DEFAULT_BRAND_KITS.map(({ seedKey, ...kit }) => ({
  ...kit, kitId: `local-${seedKey}`, kitRevision: 0, ownerId: OWNER,
}));

interface LocalProject extends ProjectServerRecord, VotingProjectRecord {
  readonly pairing: CaptureProjectRecord['pairing'];
}

interface LocalAsset {
  readonly asset: StoredAsset;
  readonly file: File;
}

const today = () => new Date().toISOString();
const readProject = (id: string) => read<LocalProject>('projects', id);

function captureProject({ project, pairing }: LocalProject): CaptureProjectRecord {
  const { ownerId, projectId, projectRevision, clipRevision, creativeRevision } = project;
  return { ownerId, projectId, projectRevision, clipRevision, creativeRevision, pairing };
}

const projects: CreatorProjectRepository = {
  async listOwnerKits(owner) { return owner === OWNER ? LOCAL_KITS : []; },
  async getBrandKit(kitId) { return LOCAL_KITS.find((kit) => kit.kitId === kitId) ?? null; },
  async getProject(id) { return await readProject(id) ?? null; },
  async ensureProject({ ownerId, requestId, title, kit }) {
    const projectId = `local-${requestId}`;
    return change<LocalProject, Project>('projects', projectId, (previous) => {
      if (previous) return { result: previous.project };
      const createdAt = today();
      const project: Project = {
        projectId, ownerId, title, projectRevision: 0, clipRevision: 0, creativeRevision: 0, ...kit,
        createdAt, updatedAt: createdAt, status: 'awaiting_clip', clip: null, creative: null,
        approval: null, oasisSyncedFingerprint: null,
      };
      return { value: { project, lastMutation: null, published: null, pairing: null }, result: project };
    });
  },
  async compareAndSet(expected, next, lastMutation, retireVote) {
    return change<LocalProject, boolean>('projects', expected.projectId, (current) => {
      if (!current || current.project.ownerId !== expected.ownerId
        || !sameCreativeRevision(current.project, expected)) return { result: false };
      return {
        value: { ...current, project: next, lastMutation, published: retireVote ? null : current.published },
        result: true,
      };
    });
  },
};

const captureProjects: CaptureProjectRepository = {
  async getProject(id) {
    const row = await readProject(id);
    return row ? captureProject(row) : null;
  },
  async findPairingsByTokenHash(hash) {
    return (await readAll<LocalProject>('projects')).filter((row) => row.pairing?.tokenHash === hash).map(captureProject);
  },
  async compareAndSet(expected, pairing, attachment) {
    return change<LocalProject, boolean>('projects', expected.projectId, (row) => {
      if (!row || row.project.ownerId !== expected.ownerId || !sameProjectClipRevision(row.project, expected)
        || row.project.creativeRevision !== expected.creativeRevision
        || row.pairing?.ref.pairingId !== expected.pairing?.ref.pairingId
        || row.pairing?.status !== expected.pairing?.status) return { result: false };
      if (!attachment) return { value: { ...row, pairing }, result: true };
      const project: Project = {
        ...row.project, ...attachment.current, creativeRevision: attachment.creativeRevision,
        updatedAt: today(), status: 'clip_ready', clip: attachment.clip, creative: null,
        approval: null, oasisSyncedFingerprint: null,
      };
      return { value: { project, pairing, lastMutation: null, published: null }, result: true };
    });
  },
};

const assets: CaptureAssetRepository = {
  async stageVideo(owner, file) {
    if (owner !== OWNER) throw new Error('This browser cannot read the clip.');
    const asset: StoredAsset = {
      assetId: crypto.randomUUID(), fileName: file.name, contentType: file.type || 'video/mp4', sizeBytes: file.size,
    };
    return change<LocalAsset, StoredAsset>('assets', asset.assetId, () => ({ value: { asset, file }, result: asset }));
  },
  async discardUnattached(asset) {
    await change<LocalAsset, void>('assets', asset.assetId, () => ({ remove: true, result: undefined }));
  },
};

const votes: VotingRepository = {
  async readProject(id) { return await readProject(id) ?? null; },
  async replacePublication(previous, published) {
    return change<LocalProject, boolean>('projects', previous.project.projectId, (row) => {
      if (!row || !sameCreativeRevision(previous.project, row.project)
        || row.published?.ballot.session.voteSessionId !== previous.published?.ballot.session.voteSessionId
        || row.published?.ballot.status !== previous.published?.ballot.status) return { result: false };
      return { value: { ...row, published }, result: true };
    });
  },
  async listVotes(session, voterId) {
    return (await readAll<RoomVote>('votes')).filter((vote) => (
      sameVoteSession(vote.session, session) && (!voterId || voterId === vote.voterSessionId)
    ));
  },
  async appendVote(input) {
    const key = JSON.stringify([input.session.voteSessionId, input.voterSessionId]);
    return change<RoomVote, RoomVote>('votes', key, (previous) => {
      if (previous) return { result: previous };
      const vote = { ...input, voteId: crypto.randomUUID(), createdAt: today() };
      return { value: vote, result: vote };
    });
  },
};

function ready<T>(value: T): ServiceResult<T> {
  return { status: 'ready', value };
}

function failed(code: 'cancelled' | 'unexpected' | 'stale_revision' | 'not_found', message: string): ServiceResult<never> {
  return { status: 'failed', error: { code, message } };
}

async function localRequest<T>(run: () => Promise<ServiceResult<T>>, options?: RequestOptions): Promise<ServiceResult<T>> {
  const cancelled = () => failed('cancelled', 'The local request was cancelled.');
  if (options?.signal?.aborted) return cancelled();
  try {
    const result = await run();
    return options?.signal?.aborted ? cancelled() : result;
  } catch {
    return failed('unexpected', 'Browser storage is unavailable or full.');
  }
}

const projectServer = createProjectServer(projects, brandGuardrails);
const captureServer = createCaptureServer(captureProjects, assets);
const voteServer = createVotingHandlers(votes);

const localProjects: ProjectService = {
  listBrandKits: (options) => localRequest(() => projectServer.listBrandKits(OWNER), options),
  createProject: (input, options) => localRequest(() => projectServer.createProject(OWNER, input), options),
  getProject: (projectId, options) => localRequest(() => projectServer.getProject(OWNER, { projectId }), options),
  selectBrandKit: (input, options) => localRequest(() => projectServer.selectBrandKit(OWNER, input), options),
  saveCreative: (input, options) => localRequest(async () => {
    const result = await projectServer.saveCreative(OWNER, input);
    if (result.status !== 'ready') return result;
    return result.value.status === 'creative_ready' ? ready(result.value) : failed('stale_revision', 'The local creative changed.');
  }, options),
  approveCreative: (input, options) => localRequest(async () => {
    const result = await projectServer.approveCreative(OWNER, input);
    if (result.status !== 'ready') return result;
    return result.value.status === 'creative_ready' ? ready(result.value) : failed('stale_revision', 'The local creative changed.');
  }, options),
};

const localUploads: UploadService = {
  uploadCapture: (input, options) => localRequest(() => captureServer.uploadCapture(OWNER, input), options),
  uploadLocalClip: ({ expected, file }, options) => localRequest(async () => {
    const clip = await assets.stageVideo(OWNER, file);
    const result = await change<LocalProject, boolean>('projects', expected.projectId, (row) => {
      if (!row || !sameProjectClipRevision(row.project, expected)) return { result: false };
      const project: Project = {
        ...row.project, status: 'clip_ready', clip, creative: null, approval: null, oasisSyncedFingerprint: null,
        projectRevision: expected.projectRevision + 1, clipRevision: expected.clipRevision + 1,
        creativeRevision: row.project.creativeRevision + 1, updatedAt: today(),
      };
      return { value: { project, lastMutation: null, pairing: null, published: null }, result: true };
    });
    if (result) return ready({
      previous: expected, clip,
      current: { ...expected, projectRevision: expected.projectRevision + 1, clipRevision: expected.clipRevision + 1 },
    });
    await assets.discardUnattached?.(clip);
    return failed('stale_revision', 'The local project changed before the clip was saved.');
  }, options),
  async uploadVariantExport() { return { status: 'unavailable', reason: 'Download rendered WebMs to keep them on this device.' }; },
  getAssetSource: (assetId, options) => localRequest(async () => {
    const row = await read<LocalAsset>('assets', assetId);
    return row ? ready({ assetId, url: URL.createObjectURL(row.file), expiresAt: null })
      : failed('not_found', 'This clip is no longer stored in this browser.');
  }, options),
};

const localCaptures: CaptureService = {
  createPairing: (input, options) => localRequest(() => captureServer.createPairing(OWNER, input), options),
  pollPairing: (input, options) => localRequest(() => captureServer.pollPairing(OWNER, input), options),
  cancelPairing: (input, options) => localRequest(() => captureServer.cancelPairing(OWNER, input), options),
};

const localVoting: VotingService & { readonly mode: 'demo' } = {
  mode: 'demo',
  openSession: (input, options) => localRequest(() => voteServer.openSession(input, OWNER), options),
  closeSession: (input, options) => localRequest(() => voteServer.closeSession(input, OWNER), options),
  getBallot: (input, options) => localRequest(() => voteServer.getBallot(input), options),
  submitVote: (input, options) => localRequest(() => voteServer.submitVote(input), options),
  getResults: (input, options) => localRequest(() => voteServer.getResults(input, OWNER), options),
};

export const localServices = {
  projects: localProjects,
  uploads: localUploads,
  captures: localCaptures,
  voting: localVoting,
  creator: { async getCreator() { return ready({ creatorId: OWNER }); } },
  async readFile(assetId: string) { return (await read<LocalAsset>('assets', assetId))?.file; },
  async currentBallot(projectId: string) {
    const ballot = (await readProject(projectId))?.published?.ballot;
    return ballot ? { session: ballot.session, status: ballot.status } : null;
  },
};

export function localBallotUrl(session: VoteSessionId): URL {
  const url = new URL(`/vote/${encodeURIComponent(session.projectId)}`, location.origin);
  url.searchParams.set('session', session.voteSessionId);
  url.searchParams.set('mode', 'demo');
  return url;
}
