export const MAX_PRIVATE_VIDEO_BYTES = 50 * 1024 * 1024;

function hasBoundedBytes(blob: Blob): boolean {
  return blob.size > 0 && blob.size <= MAX_PRIVATE_VIDEO_BYTES;
}

export function isPrivateVideo(file: unknown): file is File {
  return file instanceof File && hasBoundedBytes(file)
    && (file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|ogv)$/i.test(file.name));
}

export function isPrivateWebm(blob: unknown): blob is Blob {
  return blob instanceof Blob && hasBoundedBytes(blob) && blob.type.split(';')[0] === 'video/webm';
}

async function digest(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function fingerprintPrivateUpload(file: File): Promise<string> {
  if (!hasBoundedBytes(file)) throw new RangeError('Video file is outside the private upload size limit.');
  const hash = await digest(await file.arrayBuffer());
  const metadata = [file.name.normalize('NFC').trim(), file.type.toLowerCase().trim(), file.size, hash];
  return digest(new TextEncoder().encode(JSON.stringify(metadata)));
}
