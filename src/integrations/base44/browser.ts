import { createDirectorService } from '../../features/director/service';
import { createOasisReviewService } from '../../features/oasis/service';
import { createVotingService } from '../../features/voting/service';
import { createBase44Services } from './client';

const appId = import.meta.env.VITE_BASE44_APP_ID;
const apiOrigin = import.meta.env.VITE_BASE44_API_ORIGIN;
const loginOrigin = import.meta.env.VITE_BASE44_LOGIN_ORIGIN ?? apiOrigin;

const base44 = createBase44Services({ appId, apiOrigin, loginOrigin });

export const liveConfigured = Boolean(appId && apiOrigin);
export const publicStudioOrigin = import.meta.env.VITE_BREAKFRAME_PUBLIC_ORIGIN ?? location.origin;
export const liveServices = {
  ...base44,
  director: createDirectorService(base44.functions),
  oasis: createOasisReviewService(base44.functions),
  voting: createVotingService(base44.functions),
};
