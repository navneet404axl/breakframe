import {
  validateDirectorOutput,
  type DirectorContext,
  type DirectorRequest,
  type DirectorResponse,
} from '../../../backend/base44/shared/contracts/director.ts';
import type {
  BrandKitRevision,
  ClipAnalysis,
  CreativeRevision,
} from '../../../backend/base44/shared/contracts/project.ts';
import { decodeDirectorFrame, encodeJpegBase64 } from './jpeg.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isShortText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && value.trim().length > 0;
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readKitRevision(value: unknown): BrandKitRevision | null {
  if (!isRecord(value)) return null;
  const { kitId, kitRevision } = value;
  return isShortText(kitId, 128) && isRevision(kitRevision) ? { kitId, kitRevision } : null;
}

function readCreativeRevision(value: unknown): CreativeRevision | null {
  if (!isRecord(value)) return null;
  const { projectId, projectRevision, clipRevision, creativeRevision } = value;
  const kit = readKitRevision(value);
  if (!kit || !isShortText(projectId, 128) || !isRevision(projectRevision)
    || !isRevision(clipRevision) || !isRevision(creativeRevision)) return null;
  return { projectId, projectRevision, clipRevision, creativeRevision, ...kit };
}

function readContext(value: Record<string, unknown>): DirectorContext | null {
  const basis = readCreativeRevision(value.basis);
  const targetKit = readKitRevision(value.targetKit);
  return basis && targetKit && isShortText(value.requestId, 128)
    ? { requestId: value.requestId, basis, targetKit }
    : null;
}

function isCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function readAnalysis(value: unknown): ClipAnalysis | null {
  if (!isRecord(value)) return null;
  const { peakTimeSec, impactX, impactY, motionType, dominantColorName } = value;
  if (typeof peakTimeSec !== 'number' || !Number.isFinite(peakTimeSec) || peakTimeSec < 0
    || !isCoordinate(impactX) || !isCoordinate(impactY)
    || !isShortText(motionType, 64) || !isShortText(dominantColorName, 64)) return null;
  return { peakTimeSec, impactX, impactY, motionType, dominantColorName };
}

export function decodeDirectorRequest(value: unknown): {
  readonly request: DirectorRequest;
  readonly jpeg: Uint8Array<ArrayBuffer>;
} | null {
  if (!isRecord(value)) return null;
  const context = readContext(value);
  const analysis = readAnalysis(value.analysis);
  const { frameJpegBase64 } = value;
  if (!context || !analysis || typeof frameJpegBase64 !== 'string') return null;
  const frame = decodeDirectorFrame(frameJpegBase64);
  return frame ? {
    request: { ...context, analysis, frameJpegBase64: encodeJpegBase64(frame.bytes) },
    jpeg: frame.bytes,
  } : null;
}

export function decodeDirectorResponse(value: unknown): DirectorResponse | null {
  if (!isRecord(value)) return null;
  const context = readContext(value);
  const output = validateDirectorOutput(value.output);
  return context && output ? { ...context, output } : null;
}
