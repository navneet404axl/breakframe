import type {
  CapturePairing,
  CapturePairingRef,
  CapturePoll,
  CaptureReceipt,
  CaptureTarget,
  ClipCommit,
} from '../../backend/base44/shared/contracts/capture.ts';
import type { DirectorRequest, DirectorResponse } from '../../backend/base44/shared/contracts/director.ts';
import type {
  ApproveCreativeRequest,
  BrandKit,
  BrandKitRevision,
  CreativeMutation,
  CreativeProject,
  Project,
  ProjectClipRevision,
  SaveCreativeRequest,
  VariantSlot,
} from '../../backend/base44/shared/contracts/project.ts';
import type { ServiceResult } from '../../backend/base44/shared/contracts/result.ts';
import type {
  OpenVoteSessionRequest,
  PublicBallot,
  VoteReceipt,
  VoteResults,
  VoteSessionId,
  VoteSessionRef,
  VoteSubmission,
} from '../../backend/base44/shared/contracts/voting.ts';

export type AppMode = 'local' | 'demo' | 'live';

export type { BrandGuardrails } from '../../backend/base44/shared/contracts/project.ts';
export type { ServiceError, ServiceResult } from '../../backend/base44/shared/contracts/result.ts';

export type ServiceState<T> = { readonly mode: AppMode } & (
  | { readonly status: 'idle' | 'loading' }
  | ServiceResult<T>
);

export interface RequestOptions {
  readonly signal?: AbortSignal;
}

export interface FunctionTransport {
  invoke(name: string, body: object, options?: RequestOptions): Promise<ServiceResult<unknown>>;
}

export interface CreatorSessionService {
  getCreator(options?: RequestOptions): Promise<ServiceResult<{ readonly creatorId: string } | null>>;
}

interface Mutation {
  readonly requestId: string;
}

interface ClipUpload extends Mutation {
  readonly file: File;
}

export interface UploadService {
  uploadLocalClip(
    input: ClipUpload & { readonly expected: ProjectClipRevision },
    options?: RequestOptions,
  ): Promise<ServiceResult<ClipCommit>>;
  uploadCapture(
    input: ClipUpload & { readonly pairingToken: string },
    options?: RequestOptions,
  ): Promise<ServiceResult<CaptureReceipt>>;
  uploadVariantExport(
    input: CreativeMutation & { readonly slot: VariantSlot; readonly webm: Blob },
    options?: RequestOptions,
  ): Promise<ServiceResult<CreativeProject>>;
  getAssetSource(assetId: string, options?: RequestOptions): Promise<ServiceResult<{
    readonly assetId: string;
    readonly url: string;
    readonly expiresAt: string | null;
  }>>;
}

export interface CaptureService {
  createPairing(input: CaptureTarget & Mutation, options?: RequestOptions): Promise<ServiceResult<CapturePairing>>;
  pollPairing(pairing: CapturePairingRef, options?: RequestOptions): Promise<ServiceResult<CapturePoll>>;
  cancelPairing(pairing: CapturePairingRef, options?: RequestOptions): Promise<ServiceResult<void>>;
}

export interface ProjectService {
  listBrandKits(options?: RequestOptions): Promise<ServiceResult<readonly BrandKit[]>>;
  createProject(
    input: Mutation & { readonly title: string; readonly kit: BrandKitRevision },
    options?: RequestOptions,
  ): Promise<ServiceResult<Project>>;
  getProject(projectId: string, options?: RequestOptions): Promise<ServiceResult<Project>>;
  selectBrandKit(
    input: CreativeMutation & { readonly kit: BrandKitRevision },
    options?: RequestOptions,
  ): Promise<ServiceResult<Project>>;
  saveCreative(input: SaveCreativeRequest, options?: RequestOptions): Promise<ServiceResult<CreativeProject>>;
  approveCreative(input: ApproveCreativeRequest, options?: RequestOptions): Promise<ServiceResult<CreativeProject>>;
}

export interface DirectorService {
  direct(input: DirectorRequest, options?: RequestOptions): Promise<ServiceResult<DirectorResponse>>;
}

export interface VotingService {
  openSession(input: OpenVoteSessionRequest, options?: RequestOptions): Promise<ServiceResult<PublicBallot>>;
  closeSession(session: VoteSessionRef, options?: RequestOptions): Promise<ServiceResult<PublicBallot>>;
  getBallot(session: VoteSessionId, options?: RequestOptions): Promise<ServiceResult<PublicBallot>>;
  submitVote(input: VoteSubmission, options?: RequestOptions): Promise<ServiceResult<VoteReceipt>>;
  getResults(session: VoteSessionRef, options?: RequestOptions): Promise<ServiceResult<VoteResults>>;
}
