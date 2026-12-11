import { matchesDirectorContext } from '../../../backend/base44/shared/contracts/director.ts';
import type { DirectorService, FunctionTransport } from '../../contracts/services.ts';
import { decodeDirectorRequest, decodeDirectorResponse } from './protocol.ts';

export const DIRECTOR_FUNCTION = 'director/direct';

export function createDirectorService(transport: FunctionTransport): DirectorService {
  return {
    async direct(input, options) {
      if (options?.signal?.aborted) {
        return { status: 'failed', error: { code: 'cancelled', message: 'Creative direction was cancelled.' } };
      }

      const decoded = decodeDirectorRequest(input);
      if (!decoded) {
        return { status: 'failed', error: { code: 'invalid_input', message: 'A valid peak preview and clip analysis are required.' } };
      }

      try {
        const result = await transport.invoke(DIRECTOR_FUNCTION, decoded.request, options);
        if (options?.signal?.aborted) {
          return { status: 'failed', error: { code: 'cancelled', message: 'Creative direction was cancelled.' } };
        }
        if (result.status === 'failed' || result.status === 'unavailable') return result;

        const response = decodeDirectorResponse(result.value);
        if (!response) {
          return { status: 'failed', error: { code: 'unexpected', message: 'The director returned an invalid recommendation.' } };
        }
        if (!matchesDirectorContext(response, decoded.request)) {
          return { status: 'failed', error: { code: 'stale_revision', message: 'The recommendation belongs to an earlier creative.' } };
        }
        return { status: 'ready', value: response };
      } catch {
        return options?.signal?.aborted
          ? { status: 'failed', error: { code: 'cancelled', message: 'Creative direction was cancelled.' } }
          : { status: 'failed', error: { code: 'unexpected', message: 'The director could not be reached. Try again.' } };
      }
    },
  };
}
