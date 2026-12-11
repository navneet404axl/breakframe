import type { createClientFromRequest } from '@base44/sdk';
import type { CaptureProjectRecord, CaptureProjectRepository } from '../../src/integrations/base44/server/capture';
import type { BrandKitSeedStore } from '../../src/integrations/base44/server/brandKits';
import type { CreatorProjectRepository, PrivateProjectMedia, ProjectServerRecord } from '../../src/integrations/base44/server/projects';
import type { PublishedVoteSession, VotingRepository } from '../../src/features/voting/server';
import { isBrandKit, isId, isProject } from '../../src/integrations/base44/decode.ts';
import type { BrandKit, Project } from '../base44/shared/contracts/project';
import { isVoteChoice, type RoomVote } from '../base44/shared/contracts/voting.ts';

export type HostedClient = ReturnType<typeof createClientFromRequest>;
type Row = Record<string, unknown>;
type Table = HostedClient['asServiceRole']['entities'][string];

async function rows(table: Table, query: Row): Promise<Row[]> {
  const result: Row[] = [];
  let cursor: string | undefined;
  do {
    const page = await table.filter(query, { limit: 100, sort: 'created_date', cursor });
    result.push(...page.items);
    if (!page.has_more) return result;
    if (!page.next_cursor || page.next_cursor === cursor) throw new Error('Invalid Base44 pagination.');
    cursor = page.next_cursor;
  } while (cursor);
  return result;
}

async function rowById(table: Table, id: string): Promise<Row | null> {
  // Hosted entity filters reject an ID outside Base44's ObjectId format with HTTP 400.
  if (!/^[a-f0-9]{24}$/i.test(id)) return null;
  const page = await table.filter({ id }, { limit: 1 });
  return page.items[0] ?? null;
}

async function canonicalCreate(table: Table, key: Row, value: Row): Promise<Row> {
  async function find() {
    const matches = await rows(table, key);
    matches.sort((left, right) => String(left.created_date).localeCompare(String(right.created_date))
      || String(left.id).localeCompare(String(right.id)));
    return matches[0];
  }
  const existing = await find();
  if (existing) return existing;
  // Recover a committed create whose response was lost. The provider does not lock new rows by this key.
  try {
    const created = await table.create({ ...value, ...key });
    return await find() ?? created;
  } catch (error) {
    const committed = await find();
    if (committed) return committed;
    throw error;
  }
}

function readKit(row: Row): BrandKit {
  const look = row.look as Row | undefined;
  const kit: unknown = {
    kitId: row.id, kitRevision: row.kit_revision, ownerId: row.owner_id,
    category: row.category, tone: row.tone, bannedWords: row.banned_words, fallbackSfx: row.fallback_sfx,
    brandName: look?.brandName, primaryHex: look?.primaryHex, accentHex: look?.accentHex,
    fontFamily: look?.fontFamily, logoAssetId: look?.logoAssetId ?? null,
  };
  if (!isBrandKit(kit)) throw new Error('Invalid saved brand kit.');
  return kit;
}

function readProject(row: Row): Project {
  const project: unknown = {
    projectId: row.id, ownerId: row.owner_id, title: row.title, createdAt: row.created_date, updatedAt: row.updated_date,
    projectRevision: row.project_revision, clipRevision: row.clip_revision,
    kitId: row.kit_id, kitRevision: row.kit_revision, creativeRevision: row.creative_revision,
    status: row.status, clip: row.clip ?? null, creative: row.creative ?? null,
    approval: row.approval ?? null, oasisSyncedFingerprint: row.oasis_synced_fingerprint ?? null,
  };
  if (!isProject(project)) throw new Error('Invalid saved project.');
  return project;
}

function expectedProject(project: Pick<Project, 'projectId' | 'ownerId' | 'projectRevision' | 'clipRevision' | 'creativeRevision'>): Row {
  return {
    id: project.projectId, owner_id: project.ownerId, project_revision: project.projectRevision,
    clip_revision: project.clipRevision, creative_revision: project.creativeRevision,
  };
}

function projectFields(project: Project): Row {
  return {
    project_revision: project.projectRevision, clip_revision: project.clipRevision, kit_id: project.kitId,
    kit_revision: project.kitRevision, creative_revision: project.creativeRevision, status: project.status,
    clip: project.clip, creative: project.creative, approval: project.approval, oasis_synced_fingerprint: project.oasisSyncedFingerprint,
  };
}

const retiredPublication = { vote_session_id: null, vote_status: null, vote_session: null };

async function updateRow(table: Table, filter: Row, fields: Row): Promise<boolean> {
  const set: Row = {};
  const unset: Record<string, ''> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) unset[key] = '';
    else set[key] = value;
  }
  const result = await table.updateMany(filter, {
    $set: set,
    ...(Object.keys(unset).length ? { $unset: unset } : {}),
  });
  return result.updated === 1;
}

export function createHostedRepositories(client: HostedClient) {
  const { BrandKit, Project, RoomVote } = client.asServiceRole.entities;
  const core = client.asServiceRole.integrations.Core;
  const projectRow = (id: string) => rowById(Project, id);
  const kitRows = (owner: string) => rows(BrandKit, { owner_id: owner });

  const projects: CreatorProjectRepository = {
    async listOwnerKits(owner) {
      const seen = new Set<unknown>();
      return (await kitRows(owner))
        .sort((a, b) => String(a.created_date).localeCompare(String(b.created_date)) || String(a.id).localeCompare(String(b.id)))
        .filter((row) => {
          if (!row.seed_key) return true;
          if (seen.has(row.seed_key)) return false;
          seen.add(row.seed_key);
          return true;
        }).map(readKit);
    },
    async getBrandKit(id) {
      const row = await rowById(BrandKit, id);
      return row ? readKit(row) : null;
    },
    async getProject(id) {
      const row = await projectRow(id);
      return row ? { project: readProject(row), lastMutation: (row.last_mutation ?? null) as ProjectServerRecord['lastMutation'] } : null;
    },
    async ensureProject({ ownerId, requestId, title, kit }) {
      return readProject(await canonicalCreate(Project, { owner_id: ownerId, creation_request_id: requestId }, {
        title, project_revision: 0, clip_revision: 0, creative_revision: 0, kit_id: kit.kitId,
        kit_revision: kit.kitRevision, status: 'awaiting_clip',
      }));
    },
    async compareAndSet(expected, next, marker, retireVote) {
      return updateRow(Project, {
        ...expectedProject(expected), kit_id: expected.kitId, kit_revision: expected.kitRevision,
      }, {
        ...projectFields(next), last_mutation: marker,
        ...(retireVote ? retiredPublication : {}),
      });
    },
  };

  const seeds: BrandKitSeedStore = {
    async ensureOwnerKit(owner, { seedKey, category, tone, bannedWords, fallbackSfx, ...look }) {
      const row = await canonicalCreate(BrandKit, { owner_id: owner, seed_key: seedKey }, {
        kit_revision: 0, category, tone, look, banned_words: bannedWords, fallback_sfx: fallbackSfx,
      });
      return readKit(row);
    },
  };

  function readCapture(row: Row): CaptureProjectRecord {
    const { projectId, projectRevision, clipRevision, creativeRevision, ownerId } = readProject(row);
    return {
      projectId, projectRevision, clipRevision, creativeRevision, ownerId,
      pairing: (row.capture_pairing ?? null) as CaptureProjectRecord['pairing'],
    };
  }

  const captures: CaptureProjectRepository = {
    async getProject(id) { const row = await projectRow(id); return row ? readCapture(row) : null; },
    async findPairingsByTokenHash(hash) { return (await rows(Project, { capture_token_hash: hash })).map(readCapture); },
    async compareAndSet(expected, pairing, attachment) {
      return updateRow(Project, {
        ...expectedProject(expected),
        capture_pairing_id: expected.pairing?.ref.pairingId ?? null, capture_status: expected.pairing?.status ?? null,
      }, {
        capture_pairing_id: pairing.ref.pairingId, capture_status: pairing.status,
        capture_token_hash: pairing.tokenHash, capture_pairing: pairing,
        ...(attachment ? {
          project_revision: attachment.current.projectRevision, clip_revision: attachment.current.clipRevision,
          creative_revision: attachment.creativeRevision, status: 'clip_ready', clip: attachment.clip,
          creative: null, approval: null, last_mutation: null, oasis_synced_fingerprint: null, ...retiredPublication,
        } : {}),
      });
    },
  };

  const media: PrivateProjectMedia = {
    async stagePrivate(_owner, file) {
      const { file_uri } = await core.UploadPrivateFile({ file });
      if (!isId(file_uri)) throw new Error('Private storage did not return an asset.');
      return { assetId: file_uri, fileName: file.name, contentType: file.type || 'video/mp4', sizeBytes: file.size };
    },
    async findOwnedAsset(owner, assetId) {
      for (const row of await rows(Project, { owner_id: owner })) {
        const project = readProject(row);
        const storedId = project.clip?.assetId === assetId ? project.clip.assetId : project.creative
          && Object.values(project.creative.variants).find((variant) => variant.exportedVideoAssetId === assetId)?.exportedVideoAssetId;
        if (storedId) return { ownerId: owner, assetId, storageKey: storedId };
      }
      const logo = (await kitRows(owner)).map(readKit).find((kit) => kit.logoAssetId === assetId)?.logoAssetId;
      return logo ? { ownerId: owner, assetId, storageKey: logo } : null;
    },
    async signPrivate(asset, expires_in) {
      const signed = await core.CreateFileSignedUrl({ file_uri: asset.storageKey, expires_in });
      return signed.signed_url;
    },
  };

  function readVote(row: Row): RoomVote {
    if (!isVoteChoice(row.choice) || !isId(row.id) || !isId(row.created_date)
      || !isId(row.project_id) || !isId(row.vote_session_id) || !isId(row.voter_session_id)
      || typeof row.creative_revision !== 'number' || typeof row.creative_fingerprint !== 'string'
      || !/^sha256:[0-9a-f]{64}$/.test(row.creative_fingerprint)) throw new Error('Invalid stored vote.');
    return {
      voteId: row.id, createdAt: row.created_date, voterSessionId: row.voter_session_id, choice: row.choice,
      session: {
        projectId: row.project_id, voteSessionId: row.vote_session_id, creativeRevision: row.creative_revision,
        fingerprint: row.creative_fingerprint as RoomVote['session']['fingerprint'],
      },
    };
  }

  const voting: VotingRepository = {
    async readProject(id) {
      const row = await projectRow(id);
      return row ? { project: readProject(row), published: (row.vote_session ?? null) as PublishedVoteSession | null } : null;
    },
    async replacePublication(previous, next) {
      return updateRow(Project, {
        ...expectedProject(previous.project),
        vote_session_id: previous.published?.ballot.session.voteSessionId ?? null,
        vote_status: previous.published?.ballot.status ?? null,
      }, {
        vote_session_id: next.ballot.session.voteSessionId, vote_status: next.ballot.status, vote_session: next,
      });
    },
    async listVotes(session, voterSession) {
      return (await rows(RoomVote, {
        project_id: session.projectId, vote_session_id: session.voteSessionId, creative_revision: session.creativeRevision,
        creative_fingerprint: session.fingerprint, ...(voterSession ? { voter_session_id: voterSession } : {}),
      })).map(readVote);
    },
    async appendVote({ session, choice, voterSessionId }) {
      return readVote(await RoomVote.create({
        project_id: session.projectId, vote_session_id: session.voteSessionId, creative_revision: session.creativeRevision,
        creative_fingerprint: session.fingerprint, voter_session_id: voterSessionId, choice,
      }));
    },
  };

  return { projects, seeds, captures, media, voting, core };
}
