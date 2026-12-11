import { DIRECTOR_FRAME_LIMIT } from '../../../backend/base44/shared/contracts/director.ts';

const JPEG_START_OF_FRAME = [0xc0, 0xc1, 0xc2];
const JPEG_TABLES = [0xc4, 0xdb, 0xdd];

interface JpegFrame {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

function endOfScan(bytes: Uint8Array, offset: number): number | null {
  let hasImageData = false;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      hasImageData = true;
      offset++;
      continue;
    }

    const markerStart = offset++;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0x00) {
      if (markerStart + 2 !== offset) return null;
      hasImageData = true;
      continue;
    }
    if (marker >= 0xd0 && marker <= 0xd7) continue;
    return hasImageData && marker !== undefined ? markerStart : null;
  }
  return null;
}

function omitMetadata(bytes: Uint8Array<ArrayBuffer>, ranges: ReadonlyArray<readonly [number, number]>) {
  if (ranges.length === 0) return bytes;

  const keptBytes = bytes.length - ranges.reduce((removed, [start, end]) => removed + end - start, 0);
  const clean = new Uint8Array(keptBytes);
  let startOfKept = 0;
  let offset = 0;
  for (const [start, end] of ranges) {
    const kept = bytes.subarray(startOfKept, start);
    clean.set(kept, offset);
    offset += kept.length;
    startOfKept = end;
  }
  clean.set(bytes.subarray(startOfKept), offset);
  return clean;
}

export function decodeJpeg(base64: unknown, maxBytes: number): JpegFrame | null {
  if (typeof base64 !== 'string' || base64.length === 0
    || base64.length > Math.ceil(maxBytes / 3) * 4 || base64.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;

  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  if (bytes.length > maxBytes || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  const metadata: Array<readonly [number, number]> = [];
  let offset = 2;
  let dimensions: { width: number; height: number } | null = null;
  let frameComponents = 0;
  let sawScan = false;
  while (offset < bytes.length) {
    const markerStart = offset;
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      return dimensions && sawScan && offset === bytes.length
        ? { ...dimensions, bytes: omitMetadata(bytes, metadata) }
        : null;
    }

    const length = bytes[offset] * 256 + bytes[offset + 1];
    const end = offset + length;
    if (!Number.isFinite(length) || length < 2 || end > bytes.length) return null;

    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      metadata.push([markerStart, end]);
    } else if (JPEG_START_OF_FRAME.includes(marker)) {
      if (length < 8 || dimensions || bytes[offset + 2] !== 8) return null;
      const height = bytes[offset + 3] * 256 + bytes[offset + 4];
      const width = bytes[offset + 5] * 256 + bytes[offset + 6];
      frameComponents = bytes[offset + 7];
      if (!width || !height || frameComponents < 1 || frameComponents > 4
        || length !== 8 + 3 * frameComponents) return null;
      dimensions = { width, height };
    } else if (marker === 0xda) {
      const scanComponents = bytes[offset + 2];
      if (!dimensions || scanComponents < 1 || scanComponents > frameComponents
        || length !== 6 + 2 * scanComponents) return null;
      const next = endOfScan(bytes, end);
      if (next === null) return null;
      sawScan = true;
      offset = next;
      continue;
    } else if (!JPEG_TABLES.includes(marker)) {
      return null;
    }
    offset = end;
  }
  return null;
}

export function decodeDirectorFrame(base64: unknown): JpegFrame | null {
  const frame = decodeJpeg(base64, DIRECTOR_FRAME_LIMIT.maxBytes);
  return frame && Math.max(frame.width, frame.height) <= DIRECTOR_FRAME_LIMIT.maxDimensionPx ? frame : null;
}

export function encodeJpegBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 8192;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
