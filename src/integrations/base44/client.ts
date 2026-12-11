import { createClient, getAccessToken, removeAccessToken } from '@base44/sdk';
import { isCapturePairingToken } from '../../../backend/base44/shared/contracts/capture.ts';
import { sameBrandKitRevision, sameCreativeRevision, sameProjectClipRevision } from '../../../backend/base44/shared/contracts/project.ts';
import type { BrandKit, CreativeMutation, Project, ProjectClipRevision } from '../../../backend/base44/shared/contracts/project.ts';
import type {
  CaptureService, CreatorSessionService, ProjectService, RequestOptions, ServiceResult, UploadService,
} from '../../contracts/services.ts';
import {
  isBrandKit, isCapturePoll, isCaptureReceipt, isClipCommit, isCreativeProject, isId, isPairing, isProject, isRecord,
} from './decode.ts';
import { createFunctionTransport, failed, httpStatus, unavailable, type Base44BrowserClient } from './transport.ts';
import { BASE44_ROUTES } from './wire.ts';
import { isPrivateVideo, isPrivateWebm } from './privateUpload.ts';
import { creatorLoginReturn } from './loginReturn.ts';

type Guard<T> = (value: unknown) => value is T;

function validate<T>(result: ServiceResult<unknown>, guard: Guard<T>, matches?: (value: T) => boolean): ServiceResult<T> {
  if (result.status !== 'ready') return result;
  if (!guard(result.value)) return failed('unexpected', 'Base44 returned an invalid response.');
  if (matches && !matches(result.value)) return failed('stale_revision', 'The response was for a different project or revision.');
  return { status: 'ready', value: result.value };
}

function isOwnedKitList(value: unknown): value is readonly BrandKit[] {
  return Array.isArray(value) && value.every(isBrandKit);
}

function clipVersion(revision: ProjectClipRevision): ProjectClipRevision {
  const { projectId, projectRevision, clipRevision } = revision;
  return { projectId, projectRevision, clipRevision };
}

function matchesProjectMutation(project: Project, input: CreativeMutation): boolean {
  return project.projectId === input.expected.projectId && project.projectRevision === input.expected.projectRevision + 1
    && project.clipRevision === input.expected.clipRevision;
}

interface AssetSource {
  readonly assetId: string;
  readonly url: string;
  readonly expiresAt: string | null;
}

function isAssetSource(value: unknown): value is AssetSource {
  if (!isRecord(value) || !isId(value.assetId) || typeof value.url !== 'string') return false;
  try {
    const url = new URL(value.url);
    return url.protocol === 'https:' && !url.username && !url.password
      && (value.expiresAt === null || (typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt))));
  } catch {
    return false;
  }
}

export function createBase44Adapters(client: Base44BrowserClient | null) {
  const transport = createFunctionTransport(client);
  const creator: CreatorSessionService = {
    async getCreator({ signal }: RequestOptions = {}) {
      if (!client) return unavailable();
      if (signal?.aborted) return failed('cancelled', 'The sign-in check was cancelled.');
      try {
        const user = await client.auth.me({ signal });
        if (signal?.aborted) return failed('cancelled', 'The sign-in check was cancelled.');
        if (user === null) return { status: 'ready', value: null };
        if (!isRecord(user) || !isId(user.id)) return failed('unexpected', 'Base44 returned an invalid creator account.');
        if (user.disabled === true || user.is_service === true) return failed('forbidden', 'Use an active creator account to continue.');
        return { status: 'ready', value: { creatorId: user.id } };
      } catch (error) {
        if (signal?.aborted) return failed('cancelled', 'The sign-in check was cancelled.');
        if (httpStatus(error) === 401) return { status: 'ready', value: null };
        if (httpStatus(error) === 403) return failed('forbidden', 'This account does not have creator access.');
        return failed('unexpected', 'The creator session could not be checked. Try again.');
      }
    },
  };

  const projects: ProjectService = {
    async listBrandKits(options) {
      return validate(await transport.invoke(BASE44_ROUTES.listBrandKits, {}, options), isOwnedKitList);
    },
    async createProject(input, options) {
      return validate(await transport.invoke(BASE44_ROUTES.createProject, input, options), isProject,
        (project) => sameBrandKitRevision(project, input.kit));
    },
    async getProject(projectId, options) {
      return validate(await transport.invoke(BASE44_ROUTES.getProject, { projectId }, options), isProject,
        (project) => project.projectId === projectId);
    },
    async selectBrandKit(input, options) {
      return validate(await transport.invoke(BASE44_ROUTES.selectBrandKit, input, options), isProject,
        (project) => sameBrandKitRevision(project, input.kit)
          && (sameCreativeRevision(project, input.expected) || (matchesProjectMutation(project, input)
            && project.creativeRevision === input.expected.creativeRevision + 1 && project.creative === null)));
    },
    async saveCreative(input, options) {
      return validate(await transport.invoke(BASE44_ROUTES.saveCreative, input, options), isCreativeProject,
        (project) => matchesProjectMutation(project, input) && sameBrandKitRevision(project, input.expected)
          && project.creativeRevision === input.expected.creativeRevision + 1 && project.approval === null);
    },
    async approveCreative(input, options) {
      return validate(await transport.invoke(BASE44_ROUTES.approveCreative, input, options), isCreativeProject,
        (project) => matchesProjectMutation(project, input) && sameBrandKitRevision(project, input.expected)
          && project.creativeRevision === input.expected.creativeRevision && project.approval?.fingerprint === input.fingerprint);
    },
  };

  const captures: CaptureService = {
    async createPairing(input, options) {
      const { requestId, studioSessionId, target } = input;
      return validate(await transport.invoke(BASE44_ROUTES.createPairing, { requestId, studioSessionId, target: clipVersion(target) }, options), isPairing,
        (pairing) => pairing.ref.studioSessionId === input.studioSessionId && sameProjectClipRevision(pairing.ref.target, input.target));
    },
    async pollPairing(pairing, options) {
      const { pairingId, studioSessionId, target } = pairing;
      return validate(await transport.invoke(BASE44_ROUTES.pollPairing, { pairingId, studioSessionId, target: clipVersion(target) }, options), isCapturePoll,
        (poll) => poll.status !== 'received' || (poll.receipt.pairingId === pairingId
          && poll.receipt.studioSessionId === studioSessionId && sameProjectClipRevision(poll.receipt.previous, target)));
    },
    async cancelPairing(pairing, options) {
      const { pairingId, studioSessionId, target } = pairing;
      const result = await transport.invoke(BASE44_ROUTES.cancelPairing, { pairingId, studioSessionId, target: clipVersion(target) }, options);
      if (result.status !== 'ready') return result;
      return { status: 'ready', value: undefined };
    },
  };

  const uploads: UploadService = {
    async uploadLocalClip({ file, ...input }, options) {
      if (!isPrivateVideo(file)) return failed('invalid_input', 'Choose a non-empty video up to 50 MiB.');
      return validate(await transport.upload(BASE44_ROUTES.uploadLocalClip, input, file, file.name, options), isClipCommit,
        (commit) => sameProjectClipRevision(commit.previous, input.expected));
    },
    async uploadCapture({ file, ...input }, options) {
      if (!isPrivateVideo(file)) return failed('invalid_input', 'Choose or record a non-empty video up to 50 MiB.');
      if (!isCapturePairingToken(input.pairingToken)) return failed('invalid_input', 'Scan a valid studio pairing link.');
      return validate(await transport.upload(BASE44_ROUTES.uploadCapture, input, file, file.name, options), isCaptureReceipt,
        (receipt) => receipt.uploadRequestId === input.requestId);
    },
    async uploadVariantExport({ webm, ...input }, options) {
      if (!isPrivateWebm(webm)) return failed('invalid_input', 'Choose a non-empty WebM export up to 50 MiB.');
      return validate(await transport.upload(BASE44_ROUTES.uploadVariantExport, input, webm, `variant-${input.slot}.webm`, options),
        isCreativeProject, (project) => matchesProjectMutation(project, input)
          && sameBrandKitRevision(project, input.expected) && project.creativeRevision === input.expected.creativeRevision
          && !!project.creative.variants[input.slot].exportedVideoAssetId);
    },
    async getAssetSource(assetId, options) {
      return validate(await transport.invoke(BASE44_ROUTES.getAssetSource, { assetId }, options), isAssetSource,
        (asset) => asset.assetId === assetId);
    },
  };

  return {
    functions: { invoke: transport.invoke },
    creator,
    projects,
    captures,
    uploads,
    async seedBrandKits(options?: RequestOptions) {
      return validate(await transport.invoke(BASE44_ROUTES.seedBrandKits, {}, options), isOwnedKitList);
    },
  };
}

export interface Base44ServiceConfig {
  readonly appId?: string;
  readonly apiOrigin?: string;
  readonly loginOrigin?: string;
}

function appOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || ['base44.app', 'base44.com', 'app.base44.com'].includes(url.hostname)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function creatorLookup(client: ReturnType<typeof createClient>, appId: string, serverUrl: string) {
  return async ({ signal }: RequestOptions = {}) => {
    let sentAuthorization: string | null = null;
    // Match auth.me()'s installed User endpoint. The SDK supplies the session
    // headers and a separate fetch keeps each attempted read independently cancellable.
    const response = await client.fetchWithAuth(`/api/apps/${encodeURIComponent(appId)}/entities/User/me`, {
      method: 'GET',
      signal,
      headers: { 'X-App-Id': appId },
      fetch(path, init) {
        sentAuthorization = new Headers(init?.headers).get('Authorization');
        return fetch(new URL(path, serverUrl).href, { ...init, redirect: 'error' });
      },
    });
    signal?.throwIfAborted();
    if (response.status === 401) {
      const currentToken = getAccessToken({ saveToStorage: false, removeFromUrl: false });
      if (currentToken && sentAuthorization === `Bearer ${currentToken}`) {
        removeAccessToken({});
        removeAccessToken({ storageKey: 'token' });
      }
      return null;
    }
    if (!response.ok) throw Object.assign(new Error('Creator session request failed.'), { status: response.status });
    return response.json();
  };
}

export function createBase44Services({ appId, apiOrigin, loginOrigin }: Base44ServiceConfig = {}) {
  const configuredAppId = appId?.trim();
  const serverUrl = appOrigin(apiOrigin);
  const appBaseUrl = appOrigin(loginOrigin);
  const client = configuredAppId && serverUrl
    ? createClient({ appId: configuredAppId, serverUrl, appBaseUrl, requiresAuth: false, analytics: { enabled: false } })
    : null;
  const api = client && configuredAppId && serverUrl ? {
    functions: client.functions,
    auth: { me: creatorLookup(client, configuredAppId, serverUrl) },
  } : null;

  function startSignIn(returnTo: URL, method: 'login-page' | 'google'): ServiceResult<void> {
    if (!client || !appBaseUrl) return { status: 'unavailable', reason: 'A Base44 sign-in origin has not been configured.' };
    const destination = typeof window === 'undefined' ? null : creatorLoginReturn(window.location.origin, returnTo);
    if (!destination) return failed('invalid_input', 'This sign-in return URL is invalid.');
    try {
      if (method === 'google') client.auth.loginWithProvider('google', destination.href);
      else client.auth.redirectToLogin(destination.href);
      return { status: 'ready', value: undefined };
    } catch {
      return failed('unexpected', 'Could not open Base44 sign-in. Try again.');
    }
  }

  return {
    ...createBase44Adapters(api),
    signIn(returnTo: URL): ServiceResult<void> {
      return startSignIn(returnTo, 'login-page');
    },
    login: {
      withGoogle(returnTo: URL): ServiceResult<void> {
        return startSignIn(returnTo, 'google');
      },
      async withEmail(email: string, password: string): Promise<ServiceResult<void>> {
        if (!client || !appBaseUrl) return unavailable();
        try {
          const { access_token, user } = await client.auth.loginViaEmailPassword(email.trim(), password);
          if (!isId(access_token) || !isRecord(user) || !isId(user.id)) {
            return failed('unexpected', 'Base44 did not return a creator session.');
          }
          if (user.disabled === true || user.is_service === true) {
            return failed('forbidden', 'Use an active creator account to continue.');
          }
          return { status: 'ready', value: undefined };
        } catch (error) {
          const status = httpStatus(error);
          if (status === 400 || status === 401) return failed('unauthenticated', 'Check your email and password and try again.');
          if (status === 403) return failed('forbidden', 'This account could not sign in.');
          if (status === 429) return failed('rate_limited', 'Too many sign-in attempts. Try again shortly.');
          return failed('unexpected', 'Base44 sign-in could not finish. Try again.');
        }
      },
    },
  };
}
