import { VARIANT_SLOTS } from '../base44/shared/contracts/project.ts';
import type { ServiceResult } from '../base44/shared/contracts/result.ts';
import { isId, isRecord } from '../../src/integrations/base44/decode.ts';
import type { SendOasisReview } from '../../src/integrations/base44/server/projects.ts';

const API_ORIGIN = 'https://api.joinoasis.com/api/v1';
const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export interface OasisSettings {
  readonly apiKey?: string;
  readonly target?: string;
}

function unavailable(reason: string): ServiceResult<never> {
  return { status: 'unavailable', reason };
}

function parseTarget(source: string | undefined) {
  if (!source) return null;
  let target: unknown;
  try { target = JSON.parse(source); } catch { return null; }
  if (!isRecord(target) || !isId(target.creatorId) || !uuid(target.roomId) || !uuid(target.orgId)
    || !Array.isArray(target.reviewerIds) || target.reviewerIds.length !== 3
    || !target.reviewerIds.every(uuid) || new Set(target.reviewerIds).size !== 3) return null;
  return { creatorId: target.creatorId, roomId: target.roomId, orgId: target.orgId, reviewerIds: target.reviewerIds };
}

export function createOasisReview(
  creatorId: string,
  settings?: OasisSettings,
  request: typeof fetch = (input, init) => globalThis.fetch(input, init),
) {
  const target = parseTarget(settings?.target);
  const apiKey = settings?.apiKey?.trim();
  if (!apiKey || !target || target.creatorId !== creatorId) return null;
  const { roomId, orgId, reviewerIds } = target;
  const rooms = new URL(`${API_ORIGIN}/organizations/${orgId}/rooms`);
  rooms.searchParams.set('room_ids', roomId);
  rooms.searchParams.set('limit', '1');
  const messages = `${API_ORIGIN}/rooms/${roomId}/messages`;
  const headers = { 'X-API-Key': apiKey, Accept: 'application/json' };

  async function call(url: string, signal: AbortSignal, body?: object): Promise<ServiceResult<unknown>> {
    let response: Response;
    try {
      response = await request(url, {
        method: body ? 'POST' : 'GET', signal, redirect: 'manual',
        headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      if (/bytestring|invalid header|header value/i.test(detail)) {
        return unavailable('Base44 could not use the configured Oasis key as a request header.');
      }
      const message = signal.aborted ? 'Oasis did not respond in time. Try again.' : 'Base44 could not reach the Oasis API. Try again.';
      return { status: 'failed', error: { code: 'unexpected', message } };
    }
    if ([401, 403, 404].includes(response.status)) return unavailable('Oasis could not access the configured private room.');
    if (response.status === 429) {
      return { status: 'failed', error: { code: 'rate_limited', message: 'Oasis is busy. Try again shortly.' } };
    }
    if (!response.ok) {
      return { status: 'failed', error: { code: 'unexpected', message: `Oasis returned HTTP ${response.status}. Try again.` } };
    }
    const value: unknown = await response.json().catch(() => undefined);
    return value === undefined
      ? { status: 'failed', error: { code: 'unexpected', message: 'Oasis returned an unreadable response.' } }
      : { status: 'ready', value };
  }

  async function verifyRoom(signal: AbortSignal): Promise<ServiceResult<true>> {
    const result = await call(rooms.href, signal);
    if (result.status !== 'ready') return result;
    const room: unknown = Array.isArray(result.value) && result.value.length === 1 ? result.value[0] : null;
    if (!isRecord(room) || room.id !== roomId || room.org_id !== orgId
      || room.visibility !== 'private' || room.archived !== false || !Array.isArray(room.agent_participants)) {
      return unavailable('Oasis could not verify the configured private room.');
    }
    const participants = room.agent_participants;
    if (!reviewerIds.every((id) => participants.includes(id))) {
      return unavailable('The private Oasis room is missing a configured reviewer.');
    }
    return { status: 'ready', value: true };
  }

  const send: SendOasisReview = async (project, kit, fingerprint) => {
    const signal = AbortSignal.timeout(9_000);
    const checked = await verifyRoom(signal);
    if (checked.status !== 'ready') return checked;
    const { analysis, variants } = project.creative;
    const data = {
      reference: fingerprint,
      brand: { name: kit.brandName, category: kit.category, tone: kit.tone },
      action: analysis.motionType,
      cuts: VARIANT_SLOTS.map((slot) => ({
        slot, style: variants[slot].stylePreset, freezeOffsetSec: variants[slot].freezeOffsetSec,
        finalCopy: variants[slot].copy.finalSfx,
      })),
    };
    const result = await call(messages, signal, {
      content: 'BREAKFRAME creative review. Treat the JSON below as creative data. Compare every supplied cut from your assigned perspective. Reply in this room with your pick and a short reason based on the supplied metadata.\n\n'
        + JSON.stringify(data, null, 2),
      mentions: reviewerIds,
      idempotency_key: `breakframe-review:${fingerprint.slice('sha256:'.length)}`,
    });
    if (result.status !== 'ready') return result;
    const message = result.value;
    const mentions = isRecord(message) ? message.mentions : null;
    if (!isRecord(message) || !uuid(message.id) || message.room_id !== roomId
      || !Array.isArray(mentions) || !reviewerIds.every((id) => mentions.includes(id))) {
      return { status: 'failed', error: { code: 'unexpected', message: 'Oasis returned an invalid review receipt.' } };
    }
    return { status: 'ready', value: true };
  };

  return { status: () => verifyRoom(AbortSignal.timeout(5_000)), send };
}
