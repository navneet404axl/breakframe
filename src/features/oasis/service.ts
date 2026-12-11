import { sameBrandKitRevision, type ApproveCreativeRequest, type CreativeProject } from '../../../backend/base44/shared/contracts/project.ts';
import type { FunctionTransport, RequestOptions, ServiceResult } from '../../contracts/services.ts';
import { isCreativeProject } from '../../integrations/base44/decode.ts';
import { failed } from '../../integrations/base44/transport.ts';

export const OASIS_REVIEW_FUNCTION = 'project/reviewInOasis';

export function createOasisReviewService(transport: FunctionTransport) {
  return {
    async status(options?: RequestOptions): Promise<ServiceResult<true>> {
      const result = await transport.invoke(OASIS_REVIEW_FUNCTION, { operation: 'status' }, options);
      if (result.status !== 'ready') return result;
      return result.value === true ? { status: 'ready', value: true } : failed('unexpected', 'Oasis returned an invalid status.');
    },

    async send(input: ApproveCreativeRequest, options?: RequestOptions): Promise<ServiceResult<CreativeProject>> {
      const { projectId, projectRevision, clipRevision, kitId, kitRevision, creativeRevision } = input.expected;
      const result = await transport.invoke(OASIS_REVIEW_FUNCTION, {
        operation: 'send', requestId: input.requestId, fingerprint: input.fingerprint,
        expected: { projectId, projectRevision, clipRevision, kitId, kitRevision, creativeRevision },
      }, options);
      if (result.status !== 'ready') return result;
      const project = result.value;
      if (!isCreativeProject(project)) return failed('unexpected', 'Oasis returned an invalid project.');
      if (project.projectId !== projectId || project.clipRevision !== clipRevision
        || project.creativeRevision !== creativeRevision || !sameBrandKitRevision(project, input.expected)
        || project.projectRevision < projectRevision || project.projectRevision > projectRevision + 1
        || project.approval?.fingerprint !== input.fingerprint || project.oasisSyncedFingerprint !== input.fingerprint) {
        return failed('stale_revision', 'This Oasis response belongs to a different creative.');
      }
      return { status: 'ready', value: project };
    },
  };
}
