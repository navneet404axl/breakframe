import { DIRECTOR_FRAME_LIMIT } from '../../../backend/base44/shared/contracts/director.ts';
import { decodeDirectorFrame, decodeJpeg, encodeJpegBase64 } from './jpeg.ts';

const JPEG_PREFIX = 'data:image/jpeg;base64,';
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 16 * 1024 * 1024;

export async function preparePeakPreview(previewDataUrl: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!previewDataUrl.startsWith(JPEG_PREFIX)) throw new Error('The peak preview needs to be a JPEG.');
  const base64 = previewDataUrl.slice(JPEG_PREFIX.length);
  const frame = decodeDirectorFrame(base64);
  if (frame) return encodeJpegBase64(frame.bytes);

  const source = decodeJpeg(base64, MAX_SOURCE_BYTES);
  if (!source || source.width * source.height > MAX_SOURCE_PIXELS) {
    throw new Error('The peak preview could not be read within the image limits.');
  }

  const bitmap = await createImageBitmap(new Blob([source.bytes], { type: 'image/jpeg' }));
  try {
    signal?.throwIfAborted();
    const scale = Math.min(1, DIRECTOR_FRAME_LIMIT.maxDimensionPx / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The peak preview could not be resized.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const resized = decodeDirectorFrame(canvas.toDataURL('image/jpeg', 0.7).slice(JPEG_PREFIX.length));
    if (!resized) throw new Error('The peak preview exceeds the AI image limits.');
    return encodeJpegBase64(resized.bytes);
  } finally {
    bitmap.close();
  }
}
