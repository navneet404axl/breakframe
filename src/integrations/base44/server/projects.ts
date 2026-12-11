import {
  fingerprintCreative, isVariantSlot, sameBrandKitRevision, sameCreativeRevision, sameProjectClipRevision, VARIANT_SLOTS,
  type BrandGuardrails, type BrandKit, type BrandKitRevision, type CreativeEdits, type CreativeMutation,
  type CreativeFingerprint, type CreativeProject, type CreativeSnapshot, type HookVariant, type Project,
  type ProjectClipRevision, type StoredAsset, type VariantSlot,
} from '../../../../backend/base44/shared/contracts/project.ts';
import type { ClipCommit } from '../../../../backend/base44/shared/contracts/capture.ts';
import type { ServiceError, ServiceResult } from '../../../../backend/base44/shared/contracts/result.ts';
import { isId, isProjectClipRevision, isRecord } from '../decode.ts';
import { fingerprintPrivateUpload, isPrivateVideo, isPrivateWebm } from '../privateUpload.ts';
import { isApprovalInput, isCreateProjectInput, isCreativeEdits, isKitVersion, isProjectMutation } from './projectInput.ts';

export interface ProjectMutationMarker {
  readonly requestId: string;
  readonly digest: string;
  readonly uploadProof?: string;
}

export interface ProjectServerRecord {
  readonly project: Project;
  readonly lastMutation: ProjectMutationMarker | null;
}

export interface CreatorProjectRepository {
  listOwnerKits(ownerId: string): Promise<readonly BrandKit[]>;
  getBrandKit(kitId: string): Promise<BrandKit | null>;
  getProject(projectId: string): Promise<ProjectServerRecord | null>;
  /** Resolve the same (ownerId, requestId) to the same original creation, including concurrent retries. */
  ensureProject(input: {
    readonly ownerId: string;
    readonly requestId: string;
    readonly title: string;
    readonly kit: BrandKitRevision;
  }): Promise<Project>;
  /** Exact-id compare-and-set, including owner and expected revisions. Stamp the mutation and retirement in the same row. */
  compareAndSet(expected: Project, next: Project, marker: ProjectMutationMarker, retireVote: boolean): Promise<boolean>;
}

interface OwnedPrivateAsset {
  readonly ownerId: string;
  readonly assetId: string;
  readonly storageKey: string;
}

export interface PrivateProjectMedia {
  /** Stage a fresh immutable asset so a failed CAS can discard only its own unreferenced object. */
  stagePrivate(ownerId: string, file: File): Promise<StoredAsset>;
  /** Resolve through owned project/kit references. Never treat an incoming asset ID as a storage key. */
  findOwnedAsset(ownerId: string, assetId: string): Promise<OwnedPrivateAsset | null>;
  signPrivate(asset: OwnedPrivateAsset, expiresInSeconds: number): Promise<string>;
  discardUnattached?(asset: StoredAsset): Promise<void>;
}

export type SendOasisReview = (
  project: CreativeProject, kit: BrandKit, fingerprint: CreativeFingerprint,
) => Promise<ServiceResult<true>>;

interface ProjectWriteRequest {
  readonly requestId: string;
  readonly expected: ProjectClipRevision;
}

interface ProjectWrite {
  readonly project: Project;
  readonly retireVote: boolean;
  readonly stagedAsset?: StoredAsset;
}

const ASSET_LINK_TTL_SECONDS = 300;

function ready<T>(value: T): ServiceResult<T> {
  return { status: 'ready', value };
}

function fail(code: ServiceError['code'], message: string): ServiceResult<never> {
  return { status: 'failed', error: { code, message } };
}

function signIn(): ServiceResult<never> {
  return fail('unauthenticated', 'Sign in with the creator account to continue.');
}

function missingProject(): ServiceResult<never> {
  return fail('not_found', 'This project is unavailable.');
}

function stale(): ServiceResult<never> {
  return fail('stale_revision', 'The project or brand kit changed. Reload the project and try again.');
}

function conflictingRequest(): ServiceResult<never> {
  return fail('conflict', 'That request ID was already used for different project changes.');
}

function clipRevision(source: ProjectClipRevision): ProjectClipRevision {
  const { projectId, projectRevision, clipRevision } = source;
  return { projectId, projectRevision, clipRevision };
}

function expectedVersion(request: ProjectWriteRequest): ProjectClipRevision | CreativeMutation['expected'] {
  const clip = clipRevision(request.expected);
  if (!isProjectMutation(request)) return clip;
  const { kitId, kitRevision, creativeRevision } = request.expected;
  return { ...clip, kitId, kitRevision, creativeRevision };
}

async function mutationMarker(
  request: ProjectWriteRequest,
  operation: string,
  payload: unknown,
  uploadProof?: string,
): Promise<ProjectMutationMarker> {
  const text = JSON.stringify([operation, expectedVersion(request), payload, uploadProof ?? null], (_key, value: unknown) => {
    return isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value;
  });
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { requestId: request.requestId, digest, ...(uploadProof ? { uploadProof } : {}) };
}

function replay(record: ProjectServerRecord, marker: ProjectMutationMarker): ServiceResult<Project> | null {
  if (record.lastMutation?.requestId !== marker.requestId) return null;
  return record.lastMutation.digest === marker.digest ? ready(record.project) : conflictingRequest();
}

export function createProjectServer(
  repository: CreatorProjectRepository,
  guardrails: BrandGuardrails,
  now = Date.now,
  media?: PrivateProjectMedia,
) {
  const timestamp = () => new Date(now()).toISOString();

  async function ownedKit(ownerId: string, wanted: BrandKitRevision): Promise<BrandKit | null> {
    const kit = await repository.getBrandKit(wanted.kitId);
    return kit && kit.ownerId === ownerId && sameBrandKitRevision(kit, wanted) ? kit : null;
  }

  async function write(
    creatorId: string,
    input: ProjectWriteRequest,
    operation: string,
    payload: unknown,
    compute: (project: Project) => Promise<ServiceResult<ProjectWrite>>,
    file?: File,
  ): Promise<ServiceResult<Project>> {
    const stored = await repository.getProject(input.expected.projectId);
    if (!stored || stored.project.ownerId !== creatorId) return missingProject();
    const uploadProof = file ? await fingerprintPrivateUpload(file).catch(() => undefined) : undefined;
    if (file && !uploadProof) return fail('unexpected', 'The video file could not be read. Choose it again.');
    const marker = await mutationMarker(input, operation, payload, uploadProof);
    const repeated = replay(stored, marker);
    if (repeated) return repeated;
    if (isProjectMutation(input)
      ? !sameCreativeRevision(stored.project, input.expected)
      : !sameProjectClipRevision(stored.project, input.expected)) return stale();

    const mutation = await compute(stored.project);
    if (mutation.status !== 'ready') return mutation;
    const { project, retireVote, stagedAsset } = mutation.value;
    if (project === stored.project) return ready(project);
    let written = false;
    try {
      written = await repository.compareAndSet(stored.project, project, marker, retireVote);
    } catch {
      // The store may have committed before its response was lost.
      const latest = await repository.getProject(input.expected.projectId).catch(() => null);
      if (latest?.project.ownerId === creatorId) {
        const repeated = replay(latest, marker);
        if (repeated) return repeated;
      }
      return fail('unexpected', 'The save could not be confirmed. Retry the same request.');
    }
    if (written) return ready(project);

    if (stagedAsset) await media?.discardUnattached?.(stagedAsset).catch(() => undefined);
    const latest = await repository.getProject(input.expected.projectId);
    return latest?.project.ownerId === creatorId ? replay(latest, marker) ?? stale() : missingProject();
  }

  function reviewVariant<Slot extends VariantSlot>(draft: CreativeEdits['variants'][Slot], kit: BrandKit): HookVariant<Slot> {
    return {
      slot: draft.slot,
      stylePreset: draft.stylePreset,
      freezeOffsetSec: draft.freezeOffsetSec,
      directorsNote: draft.directorsNote,
      copy: guardrails.reviewCopy(draft.draftSfx, kit),
      exportedVideoAssetId: null,
    };
  }

  function hasCurrentGuardedCopy(project: CreativeProject, kit: BrandKit): boolean {
    return VARIANT_SLOTS.every((slot) => {
      const { copy } = project.creative.variants[slot];
      const reviewed = guardrails.reviewCopy(copy.draftSfx, kit);
      return reviewed.finalSfx !== null && reviewed.finalSfx.trim().length > 0
        && reviewed.finalSfx === copy.finalSfx && reviewed.wasBlocked === copy.wasBlocked
        && reviewed.blockedReason === copy.blockedReason && reviewed.draftSfx === copy.draftSfx;
    });
  }

  return {
    async listBrandKits(creatorId: string | null): Promise<ServiceResult<readonly BrandKit[]>> {
      if (!creatorId) return signIn();
      return ready((await repository.listOwnerKits(creatorId)).filter((kit) => kit.ownerId === creatorId));
    },

    async getProject(creatorId: string | null, input: unknown): Promise<ServiceResult<Project>> {
      if (!creatorId) return signIn();
      if (!isRecord(input) || !isId(input.projectId)) return fail('invalid_input', 'Select a project.');
      const stored = await repository.getProject(input.projectId);
      return stored?.project.ownerId === creatorId ? ready(stored.project) : missingProject();
    },

    async createProject(creatorId: string | null, input: unknown): Promise<ServiceResult<Project>> {
      if (!creatorId) return signIn();
      if (!isCreateProjectInput(input)) return fail('invalid_input', 'Enter a project title and select a brand kit.');
      if (!(await ownedKit(creatorId, input.kit))) return stale();
      const title = input.title.trim();
      const value = await repository.ensureProject({ ownerId: creatorId, requestId: input.requestId, title, kit: input.kit });
      if (value.ownerId !== creatorId) return missingProject();
      if (value.title !== title || !sameBrandKitRevision(value, input.kit)) return conflictingRequest();
      return ready(value);
    },

    async selectBrandKit(creatorId: string | null, input: unknown): Promise<ServiceResult<Project>> {
      if (!creatorId) return signIn();
      if (!isRecord(input) || !isKitVersion(input.kit) || !isProjectMutation(input)) {
        return fail('invalid_input', 'Select a valid brand kit.');
      }
      const kitVersion = input.kit;
      return write(creatorId, input, 'selectBrandKit', kitVersion, async (project) => {
        const kit = await ownedKit(creatorId, kitVersion);
        if (!kit) return stale();
        if (sameBrandKitRevision(project, kit)) return ready({ project, retireVote: false });
        const next: Project = {
          ...project,
          kitId: kit.kitId,
          kitRevision: kit.kitRevision,
          projectRevision: project.projectRevision + 1,
          creativeRevision: project.creativeRevision + 1,
          updatedAt: timestamp(),
          creative: null,
          approval: null,
          oasisSyncedFingerprint: null,
          ...(project.clip ? { status: 'clip_ready', clip: project.clip } : { status: 'awaiting_clip', clip: null }),
        };
        return ready({ project: next, retireVote: true });
      });
    },

    async saveCreative(creatorId: string | null, input: unknown): Promise<ServiceResult<Project>> {
      if (!creatorId) return signIn();
      if (!isRecord(input) || !isCreativeEdits(input.creative) || !isProjectMutation(input)) {
        return fail('invalid_input', 'Creative edits must contain valid drafts and settings for A, B, and C.');
      }
      const edits = input.creative;
      return write(creatorId, input, 'saveCreative', edits, async (project) => {
        if (!project.clip) return fail('invalid_input', 'Attach a clip before saving variants.');
        if (project.creative?.analysis.impactPeaks !== undefined && edits.analysis.impactPeaks === undefined) {
          return fail('conflict', 'Refresh Studio before saving this project’s peak edits.');
        }
        const kit = await ownedKit(creatorId, project);
        if (!kit) return stale();
        if (edits.look.brandName !== kit.brandName
          || (edits.look.logoAssetId !== null && edits.look.logoAssetId !== kit.logoAssetId)) {
          return fail('invalid_input', 'The creative look must use the selected kit and its logo.');
        }

        const { peakTimeSec, impactX, impactY, motionType, dominantColorName } = edits.analysis;
        const impactPeaks = edits.analysis.impactPeaks?.map((peak) => ({
          peakTimeSec: peak.peakTimeSec, impactX: peak.impactX, impactY: peak.impactY,
          ...(peak.motionScore !== undefined && { motionScore: peak.motionScore }),
        }));
        const { brandName, primaryHex, accentHex, fontFamily, logoAssetId } = edits.look;
        const director = edits.director;
        const creative: CreativeSnapshot = {
          analysis: { peakTimeSec, impactX, impactY, motionType, dominantColorName,
            ...(impactPeaks !== undefined && { impactPeaks }) },
          look: { brandName, primaryHex, accentHex, fontFamily, logoAssetId },
          showSafeZones: edits.showSafeZones,
          showWatermark: edits.showWatermark,
          director: director && {
            detectedAction: director.detectedAction,
            recommendedSlot: director.recommendedSlot,
            aiScore: director.aiScore,
            winnerRationale: director.winnerRationale,
          },
          variants: {
            A: reviewVariant(edits.variants.A, kit),
            B: reviewVariant(edits.variants.B, kit),
            C: reviewVariant(edits.variants.C, kit),
            D: reviewVariant(edits.variants.D, kit),
            E: reviewVariant(edits.variants.E, kit),
          },
        };
        const next: Project = {
          ...project,
          clip: project.clip,
          status: 'creative_ready',
          projectRevision: project.projectRevision + 1,
          creativeRevision: project.creativeRevision + 1,
          updatedAt: timestamp(),
          creative,
          approval: null,
          oasisSyncedFingerprint: null,
        };
        return ready({ project: next, retireVote: true });
      });
    },

    async approveCreative(creatorId: string | null, input: unknown): Promise<ServiceResult<Project>> {
      if (!creatorId) return signIn();
      if (!isApprovalInput(input)) return fail('invalid_input', 'A valid creative fingerprint is required.');
      return write(creatorId, input, 'approveCreative', input.fingerprint, async (project) => {
        if (project.status !== 'creative_ready') return fail('invalid_input', 'Save a complete creative before approving it.');
        const kit = await ownedKit(creatorId, project);
        if (!kit) return stale();
        if (!hasCurrentGuardedCopy(project, kit)) {
          return fail('invalid_input', 'Resolve the brand copy issues before approving this creative.');
        }

        const fingerprint = await fingerprintCreative(project);
        if (fingerprint !== input.fingerprint) return stale();
        const next: Project = {
          ...project,
          projectRevision: project.projectRevision + 1,
          updatedAt: timestamp(),
          approval: {
            creativeRevision: project.creativeRevision,
            fingerprint,
            approvedBy: creatorId,
            approvedAt: timestamp(),
          },
        };
        return ready({ project: next, retireVote: false });
      });
    },

    async reviewInOasis(creatorId: string, input: unknown, send: SendOasisReview): Promise<ServiceResult<Project>> {
      if (!isApprovalInput(input)) return fail('invalid_input', 'An approved creative fingerprint is required.');
      return write(creatorId, input, 'reviewInOasis', input.fingerprint, async (project) => {
        if (project.status !== 'creative_ready' || !project.approval) {
          return fail('invalid_input', 'Approve the creative before sending it to Oasis.');
        }
        const fingerprint = await fingerprintCreative(project);
        if (fingerprint !== input.fingerprint || project.approval.fingerprint !== fingerprint
          || project.approval.creativeRevision !== project.creativeRevision || project.approval.approvedBy !== creatorId) return stale();
        const kit = await ownedKit(creatorId, project);
        if (!kit) return stale();
        if (!hasCurrentGuardedCopy(project, kit)) {
          return fail('invalid_input', 'Resolve the brand copy issues before sending this creative to Oasis.');
        }
        if (project.oasisSyncedFingerprint === fingerprint) return ready({ project, retireVote: false });

        const result = await send(project, kit, fingerprint);
        if (result.status !== 'ready') return result;
        return ready({
          project: { ...project, projectRevision: project.projectRevision + 1, updatedAt: timestamp(), oasisSyncedFingerprint: fingerprint },
          retireVote: false,
        });
      });
    },

    async uploadLocalClip(creatorId: string | null, input: unknown, file: File): Promise<ServiceResult<ClipCommit>> {
      if (!creatorId) return signIn();
      if (!media) return { status: 'unavailable', reason: 'Private project storage has not been configured.' };
      if (!isRecord(input) || !isId(input.requestId) || input.requestId.length > 128 || !isProjectClipRevision(input.expected)
        || !isPrivateVideo(file)) {
        return fail('invalid_input', 'Choose a non-empty video up to 50 MiB for the current project.');
      }
      const previous = clipRevision(input.expected);
      const result = await write(creatorId, { requestId: input.requestId, expected: previous }, 'uploadLocalClip',
        null, async (project) => {
          const clip = await media.stagePrivate(creatorId, file).catch(() => null);
          if (!clip) return fail('unexpected', 'Private upload failed. Retry or continue with the local clip.');
          const next: Project = {
            ...project,
            status: 'clip_ready',
            projectRevision: project.projectRevision + 1,
            clipRevision: project.clipRevision + 1,
            creativeRevision: project.creativeRevision + 1,
            updatedAt: timestamp(),
            clip,
            creative: null,
            approval: null,
            oasisSyncedFingerprint: null,
          };
          return ready({ project: next, retireVote: true, stagedAsset: clip });
        }, file);
      if (result.status !== 'ready') return result;
      if (!result.value.clip) return fail('unexpected', 'The stored clip could not be confirmed.');
      return ready({ previous, current: clipRevision(result.value), clip: result.value.clip });
    },

    async uploadVariantExport(creatorId: string | null, input: unknown, file: File): Promise<ServiceResult<Project>> {
      if (!creatorId) return signIn();
      if (!media) return { status: 'unavailable', reason: 'Private project storage has not been configured.' };
      if (!isRecord(input) || !isVariantSlot(input.slot) || !isProjectMutation(input)
        || !(file instanceof File) || !isPrivateWebm(file)) {
        return fail('invalid_input', 'Choose a non-empty WebM up to 50 MiB for a valid variant.');
      }
      const slot = input.slot;
      return write(creatorId, input, 'uploadVariantExport', slot, async (project) => {
        if (project.status !== 'creative_ready') return stale();
        const kit = await ownedKit(creatorId, project);
        if (!kit) return stale();
        const variant = project.creative.variants[slot];
        const reviewed = guardrails.reviewCopy(variant.copy.draftSfx, kit);
        if (!reviewed.finalSfx || reviewed.finalSfx !== variant.copy.finalSfx) {
          return fail('invalid_input', 'Resolve the brand copy issues before attaching this export.');
        }

        const asset = await media.stagePrivate(creatorId, file).catch(() => null);
        if (!asset) return fail('unexpected', 'The export could not be stored. Your local WebM is still available.');
        const next: Project = {
          ...project,
          projectRevision: project.projectRevision + 1,
          updatedAt: timestamp(),
          creative: {
            ...project.creative,
            variants: {
              ...project.creative.variants,
              [slot]: { ...variant, exportedVideoAssetId: asset.assetId },
            },
          },
        };
        return ready({ project: next, retireVote: false, stagedAsset: asset });
      }, file);
    },

    async getAssetSource(
      creatorId: string | null,
      input: unknown,
    ): Promise<ServiceResult<{ assetId: string; url: string; expiresAt: string }>> {
      if (!creatorId) return signIn();
      if (!media) return { status: 'unavailable', reason: 'Private project storage has not been configured.' };
      if (!isRecord(input) || !isId(input.assetId)) return fail('invalid_input', 'An asset ID is required.');
      const asset = await media.findOwnedAsset(creatorId, input.assetId);
      if (!asset || asset.ownerId !== creatorId || asset.assetId !== input.assetId) {
        return fail('not_found', 'This project asset is unavailable.');
      }
      const expiresAt = new Date(now() + ASSET_LINK_TTL_SECONDS * 1000).toISOString();
      try {
        const url = new URL(await media.signPrivate(asset, ASSET_LINK_TTL_SECONDS));
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid signed asset URL');
        return ready({ assetId: asset.assetId, url: url.href, expiresAt });
      } catch {
        return fail('unexpected', 'A private link could not be created. Try again.');
      }
    },
  };
}
