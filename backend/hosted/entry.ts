import { brandGuardrails } from '../../src/features/brand/guardrails';
import { DIRECTOR_FUNCTION } from '../../src/features/director/service';
import { createHostedDirectorHandler } from '../../src/features/director/hosted';
import { OASIS_REVIEW_FUNCTION } from '../../src/features/oasis/service';
import { VOTING_ENDPOINTS } from '../../src/features/voting/service';
import { createVotingHandlers } from '../../src/features/voting/server';
import { isId, isRecord } from '../../src/integrations/base44/decode';
import { MAX_PRIVATE_VIDEO_BYTES } from '../../src/integrations/base44/privateUpload';
import { seedOwnerBrandKits } from '../../src/integrations/base44/server/brandKits';
import { createCaptureServer } from '../../src/integrations/base44/server/capture';
import { createProjectServer } from '../../src/integrations/base44/server/projects';
import { BASE44_ROUTES } from '../../src/integrations/base44/wire';
import type { ServiceError, ServiceResult } from '../base44/shared/contracts/result';
import { createOasisReview, type OasisSettings } from './oasis';
import { createHostedRepositories, type HostedClient } from './repository';

export const hostedEndpoints = [...Object.values(BASE44_ROUTES), DIRECTOR_FUNCTION, ...Object.values(VOTING_ENDPOINTS), OASIS_REVIEW_FUNCTION];
export { OASIS_REVIEW_FUNCTION };
type Endpoint = (typeof hostedEndpoints)[number];

function failure(code: ServiceError['code'], message: string): ServiceResult<never> {
  return { status: 'failed', error: { code, message } };
}

function response(result: ServiceResult<unknown>): Response {
  return Response.json(result.status === 'ready' && result.value === undefined ? { ...result, value: null } : result);
}

async function creatorId(client: HostedClient): Promise<string | null> {
  try {
    const user = await client.auth.me();
    return isRecord(user) && isId(user.id) && user.disabled !== true && user.is_service !== true ? user.id : null;
  } catch (error) {
    if (isRecord(error) && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

async function readInput(request: Request, media: boolean): Promise<{ body: unknown; file?: File } | null> {
  const limit = media ? MAX_PRIVATE_VIDEO_BYTES + 128 * 1024 : 1024 * 1024;
  if (Number(request.headers.get('content-length')) > limit || !request.body) return null;
  let size = 0;
  try {
    const stream = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) controller.error(new Error('Request is too large.'));
        else controller.enqueue(chunk);
      },
    }));
    const bounded = new Response(stream, { headers: request.headers });
    if (!media) return { body: await bounded.json() };
    const form = await bounded.formData();
    const file = form.get('file');
    const input = form.get('input');
    if (!(file instanceof File) || file.size > MAX_PRIVATE_VIDEO_BYTES || typeof input !== 'string') return null;
    return { file, body: JSON.parse(input) };
  } catch {
    return null;
  }
}

export async function handleHostedRequest(
  endpoint: Endpoint,
  request: Request,
  connect: (request: Request) => HostedClient,
  oasisSettings?: OasisSettings,
): Promise<Response> {
  if (request.method !== 'POST') return response(failure('invalid_input', 'Use POST for this operation.'));
  try {
    const client = connect(request);
    const anonymous = endpoint === VOTING_ENDPOINTS.getBallot || endpoint === VOTING_ENDPOINTS.submitVote;
    const creator = anonymous ? null : await creatorId(client);
    if (!anonymous && !creator) return response(failure('unauthenticated', 'Sign in with your creator account.'));

    const repos = createHostedRepositories(client);
    if (endpoint === DIRECTOR_FUNCTION) {
      return createHostedDirectorHandler({
        getCreatorId: async () => creator,
        getProject: async (id) => (await repos.projects.getProject(id))?.project ?? null,
        getBrandKit: repos.projects.getBrandKit,
        core: repos.core,
      })(request);
    }

    const input = await readInput(request,
      endpoint === BASE44_ROUTES.uploadCapture || endpoint === BASE44_ROUTES.uploadLocalClip || endpoint === BASE44_ROUTES.uploadVariantExport);
    if (!input) return response(failure('invalid_input', 'Send a valid request within the upload size limit.'));
    const { body, file } = input;

    if (endpoint === BASE44_ROUTES.seedBrandKits) return response(await seedOwnerBrandKits(creator, repos.seeds));
    if (endpoint.startsWith('project/')) {
      const project = createProjectServer(repos.projects, brandGuardrails, Date.now, repos.media);
      switch (endpoint) {
        case BASE44_ROUTES.listBrandKits: return response(await project.listBrandKits(creator));
        case BASE44_ROUTES.createProject: return response(await project.createProject(creator, body));
        case BASE44_ROUTES.getProject: return response(await project.getProject(creator, body));
        case BASE44_ROUTES.selectBrandKit: return response(await project.selectBrandKit(creator, body));
        case BASE44_ROUTES.saveCreative: return response(await project.saveCreative(creator, body));
        case BASE44_ROUTES.approveCreative: return response(await project.approveCreative(creator, body));
        case OASIS_REVIEW_FUNCTION: {
          if (!isRecord(body) || (body.operation !== 'status' && body.operation !== 'send')) {
            return response(failure('invalid_input', 'Choose a valid Oasis operation.'));
          }
          const oasis = creator && createOasisReview(creator, oasisSettings);
          if (!creator || !oasis) return response({ status: 'unavailable', reason: 'Oasis is unavailable for this Base44 creator.' });
          return response(body.operation === 'status'
            ? await oasis.status()
            : await project.reviewInOasis(creator, body, oasis.send));
        }
        case BASE44_ROUTES.uploadLocalClip: return response(await project.uploadLocalClip(creator, body, file!));
        case BASE44_ROUTES.uploadVariantExport: return response(await project.uploadVariantExport(creator, body, file!));
        case BASE44_ROUTES.getAssetSource: return response(await project.getAssetSource(creator, body));
      }
    }
    if (endpoint.startsWith('capture/')) {
      const capture = createCaptureServer(repos.captures, { stageVideo: repos.media.stagePrivate });
      switch (endpoint) {
        case BASE44_ROUTES.createPairing: return response(await capture.createPairing(creator, body));
        case BASE44_ROUTES.pollPairing: return response(await capture.pollPairing(creator, body));
        case BASE44_ROUTES.cancelPairing: return response(await capture.cancelPairing(creator, body));
        case BASE44_ROUTES.uploadCapture: return response(await capture.uploadCapture(creator, isRecord(body) ? { ...body, file } : null));
      }
    }
    const voting = createVotingHandlers(repos.voting);
    switch (endpoint) {
      case VOTING_ENDPOINTS.openSession: return response(await voting.openSession(body, creator));
      case VOTING_ENDPOINTS.closeSession: return response(await voting.closeSession(body, creator));
      case VOTING_ENDPOINTS.getBallot: return response(await voting.getBallot(body));
      case VOTING_ENDPOINTS.submitVote: return response(await voting.submitVote(body));
      case VOTING_ENDPOINTS.getResults: return response(await voting.getResults(body, creator));
      default: return response(failure('not_found', 'This operation is unavailable.'));
    }
  } catch (error) {
    if (isRecord(error) && error.status === 429) return response(failure('rate_limited', 'Base44 is busy. Try again shortly.'));
    return response(failure('unexpected', 'Base44 could not complete this operation. Try again.'));
  }
}
