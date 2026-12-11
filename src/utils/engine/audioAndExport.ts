import { renderCinemaTimelineFrame, snapshotCinemaFrame } from './canvasShaders';
import { createCinemaTiming, sampleCinemaTiming, type CinemaTiming } from './cinemaTiming';
import type { VariantRenderConfig } from './types';

const FRAME_RATE = 30;
const AUDIO_WARMUP_MS = 200;
const CAPTURE_PREROLL_SEC = 0.18;
const CAPTURE_PRESENTATION_PAD_SEC = 0.115;
const WHOOSH_SEC = 0.55;
const SUB_TAIL_SEC = 0.5;
const WEBM = 'video/webm';
const VP9_WEBM = 'video/webm;codecs=vp9,opus';

function whiteNoise(audio: BaseAudioContext, duration: number): AudioBufferSourceNode {
  const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * duration), audio.sampleRate);
  const samples = buffer.getChannelData(0);

  for (let index = 0; index < samples.length; index++) {
    samples[index] = Math.random() * 2 - 1;
  }

  const source = audio.createBufferSource();
  source.buffer = buffer;
  return source;
}

export function cinemaFoleyLead(primary: boolean): number {
  return primary ? WHOOSH_SEC : 0.16;
}

export function scheduleCinemaFoley(
  audio: BaseAudioContext,
  output: AudioNode,
  impactSec: number,
  mediaTime: number,
  primary = true,
): void {
  const gain = primary ? 1 : 0.48;
  const tail = primary ? SUB_TAIL_SEC : 0.18;
  const now = audio.currentTime;
  const mediaStart = now - mediaTime;
  const hit = Math.max(now, mediaStart + impactSec);
  const whooshStart = Math.max(now, mediaStart + Math.max(0, impactSec - cinemaFoleyLead(primary)));

  if (whooshStart < hit) {
    const duration = hit - whooshStart;
    const noise = whiteNoise(audio, duration);
    const filter = audio.createBiquadFilter();
    const envelope = audio.createGain();

    filter.type = 'lowpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(180, whooshStart);
    filter.frequency.exponentialRampToValueAtTime(4800, hit);
    envelope.gain.setValueAtTime(0.001, whooshStart);
    envelope.gain.exponentialRampToValueAtTime(0.4 * gain, whooshStart + duration * 0.92);
    envelope.gain.exponentialRampToValueAtTime(0.001, hit);

    noise.connect(filter).connect(envelope).connect(output);
    noise.start(whooshStart);
    noise.stop(hit);
  }

  const sub = audio.createOscillator();
  const subEnvelope = audio.createGain();
  sub.type = 'sine';
  sub.frequency.setValueAtTime(110, hit);
  sub.frequency.exponentialRampToValueAtTime(38, hit + tail);
  subEnvelope.gain.setValueAtTime(0.001, hit);
  subEnvelope.gain.linearRampToValueAtTime(0.72 * gain, hit + 0.008);
  subEnvelope.gain.exponentialRampToValueAtTime(0.001, hit + tail);
  sub.connect(subEnvelope).connect(output);
  sub.start(hit);
  sub.stop(hit + tail);

  const click = whiteNoise(audio, 0.026);
  const clickFilter = audio.createBiquadFilter();
  const clickEnvelope = audio.createGain();
  clickFilter.type = 'highpass';
  clickFilter.frequency.value = 2200;
  clickEnvelope.gain.setValueAtTime(0.37 * gain, hit);
  clickEnvelope.gain.exponentialRampToValueAtTime(0.001, hit + 0.026);
  click.connect(clickFilter).connect(clickEnvelope).connect(output);
  click.start(hit);
}

type CapturableMedia = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

interface FoleyTrack {
  stream: MediaStream;
  prepare?: () => Promise<void>;
  start: (mediaTime: number) => void | Promise<void>;
  dispose: () => void;
}

interface ExportSurface {
  config: VariantRenderConfig;
  context: CanvasRenderingContext2D;
  videoTrack: CanvasCaptureMediaStreamTrack;
  foley: FoleyTrack;
  recorder: MediaRecorder;
  source: HTMLVideoElement;
  timing: CinemaTiming;
  stills: ReadonlyMap<number, HTMLCanvasElement>;
  moving: boolean;
  holding: boolean;
  complete: boolean;
}

function releaseMedia(media: HTMLMediaElement): void {
  media.pause();
  media.removeAttribute('src');
  media.load();
}

function loadExportMedia(video: HTMLVideoElement, url: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const events = new AbortController();
    const watchdog = window.setTimeout(() => finish(new Error('Timed out loading a track for export.')), 10000);

    function finish(error?: unknown) {
      window.clearTimeout(watchdog);
      events.abort();
      signal.removeEventListener('abort', abort);
      if (error === undefined) resolve();
      else reject(error);
    }

    function abort() { finish(signal.reason); }

    const options = { once: true, signal: events.signal };
    signal.addEventListener('abort', abort, { once: true });
    video.addEventListener('loadeddata', () => finish(), options);
    video.addEventListener('error', () => finish(new Error('Could not load a track for export.')), options);
    video.src = url;
  });
}

function seekCinemaFrame(video: HTMLVideoElement, timeSec: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - timeSec) < 0.00001) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    let seeked = false;
    const timeout = window.setTimeout(() => finish(new Error('Could not decode the impact frame.')), 1800);
    function finish(error?: unknown) {
      window.clearTimeout(timeout);
      listeners.abort();
      if (error === undefined) resolve();
      else reject(error);
    }
    function decoded() {
      if (seeked && !video.seeking && video.readyState >= 2) finish();
    }
    const options = { signal: listeners.signal };
    signal?.addEventListener('abort', () => finish(signal.reason), { ...options, once: true });
    video.addEventListener('seeked', () => { seeked = true; decoded(); }, options);
    video.addEventListener('loadeddata', decoded, options);
    video.addEventListener('canplay', decoded, options);
    video.addEventListener('error', () => finish(new Error('Could not decode the impact frame.')), options);
    try {
      video.currentTime = timeSec;
    } catch (error) {
      finish(error);
    }
  });
}

export async function captureCinemaImpact(
  video: HTMLVideoElement, config: VariantRenderConfig, signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  const { sourceImpactSec } = createCinemaTiming(video.duration, config);
  return captureCinemaSourceFrame(video, sourceImpactSec, signal);
}

async function captureCinemaSourceFrame(
  video: HTMLVideoElement, sourceTimeSec: number, signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  const frameBoundary = Math.min(video.duration - 0.000001, sourceTimeSec + 0.00005);
  await seekCinemaFrame(video, Math.max(0, frameBoundary), signal);
  return snapshotCinemaFrame(video);
}

async function synthesizeFoley(timing: CinemaTiming): Promise<Blob> {
  const sampleRate = 32000;
  const first = timing.impacts[0];
  const startSec = first ? Math.max(0, first.impactSec - cinemaFoleyLead(first.primary)) : 0;
  const last = timing.impacts.at(-1);
  let sound: Float32Array | undefined;
  if (last) {
    const length = Math.ceil((last.impactSec - startSec + SUB_TAIL_SEC + 0.02) * sampleRate);
    const offline = new OfflineAudioContext(1, length, sampleRate);
    for (const impact of timing.impacts) {
      scheduleCinemaFoley(offline, offline.destination, impact.impactSec - startSec, 0, impact.primary);
    }
    sound = (await offline.startRendering()).getChannelData(0);
  }

  // The padded silent tail keeps the captured audio track alive through the last video frame.
  const leadingSilence = CAPTURE_PREROLL_SEC + CAPTURE_PRESENTATION_PAD_SEC;
  const length = Math.ceil((timing.duration + leadingSilence + 0.25) * sampleRate);
  const data = new DataView(new ArrayBuffer(44 + length * 2));
  const fourCC = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) data.setUint8(at + i, text.charCodeAt(i));
  };
  fourCC(0, 'RIFF');
  data.setUint32(4, data.byteLength - 8, true);
  fourCC(8, 'WAVE');
  fourCC(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  fourCC(36, 'data');
  data.setUint32(40, length * 2, true);
  // The primed media capture path buffers audio ahead of the first canvas frame.
  const startSample = Math.round((leadingSilence + startSec) * sampleRate);
  if (sound) {
    for (let i = 0; i < sound.length && startSample + i < length; i++) {
      const sample = Math.min(1, Math.max(-1, sound[i]));
      data.setInt16(44 + (startSample + i) * 2, Math.round(sample * 32767), true);
    }
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}

function primeCapturedAudio(player: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = window.setInterval(() => {
      if (player.currentTime >= CAPTURE_PREROLL_SEC) finish();
    }, 6);
    const watchdog = window.setTimeout(() => finish(new Error('Could not start the foley track.')), 3000);

    function finish(error?: unknown) {
      window.clearInterval(timer);
      window.clearTimeout(watchdog);
      signal.removeEventListener('abort', abort);
      if (error === undefined) resolve();
      else reject(error);
    }

    function abort() { finish(signal.reason); }

    signal.addEventListener('abort', abort, { once: true });
    void player.play().catch(finish);
  });
}

function resumeExportAudio(audio: AudioContext, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const watchdog = window.setTimeout(() => finish(new Error('Activate the studio to enable audio export.')), 3000);

    function finish(error?: unknown) {
      window.clearTimeout(watchdog);
      signal.removeEventListener('abort', abort);
      if (error === undefined) resolve();
      else reject(error);
    }

    function abort() { finish(signal.reason); }

    signal.addEventListener('abort', abort, { once: true });
    void audio.resume().then(() => finish(), finish);
  });
}

async function createFoleyTrack(timing: CinemaTiming, signal: AbortSignal): Promise<FoleyTrack> {
  const player: CapturableMedia = document.createElement('video');
  const capture = player.captureStream ?? player.mozCaptureStream;
  if (capture && typeof OfflineAudioContext !== 'undefined') {
    const wave = await synthesizeFoley(timing);
    signal.throwIfAborted();
    const url = URL.createObjectURL(wave);
    player.muted = true;
    player.playsInline = true;
    player.preload = 'auto';
    try {
      await loadExportMedia(player, url, signal);
      const stream = capture.call(player);
      if (stream.getAudioTracks().length) {
        return {
          stream,
          prepare: () => primeCapturedAudio(player, signal),
          start: () => undefined,
          dispose() {
            stream.getTracks().forEach((track) => track.stop());
            releaseMedia(player);
            URL.revokeObjectURL(url);
          },
        };
      }
      stream.getTracks().forEach((track) => track.stop());
    } catch (error) {
      releaseMedia(player);
      URL.revokeObjectURL(url);
      throw error;
    }
    releaseMedia(player);
    URL.revokeObjectURL(url);
  }

  if (typeof AudioContext === 'undefined') throw new Error('This browser does not support audio export.');
  const audio = new AudioContext();
  const destination = audio.createMediaStreamDestination();
  const silence = audio.createConstantSource();
  silence.offset.value = 0;
  silence.connect(destination);
  silence.start();

  const dispose = () => {
    destination.stream.getTracks().forEach((track) => track.stop());
    void audio.close().catch(() => undefined);
  };
  try {
    await Promise.all([
      resumeExportAudio(audio, signal),
      new Promise<void>((resolve) => window.setTimeout(resolve, AUDIO_WARMUP_MS)),
    ]);
    signal.throwIfAborted();
    return {
      stream: destination.stream,
      start(mediaTime) {
        for (const impact of timing.impacts) scheduleCinemaFoley(audio, destination, impact.impactSec, mediaTime, impact.primary);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

function createRecorder(stream: MediaStream): MediaRecorder {
  const options: MediaRecorderOptions = { videoBitsPerSecond: 4_500_000, audioBitsPerSecond: 96_000 };
  if (MediaRecorder.isTypeSupported(VP9_WEBM)) {
    try {
      return new MediaRecorder(stream, { ...options, mimeType: VP9_WEBM });
    } catch (error) {
      if (!MediaRecorder.isTypeSupported(WEBM)) throw error;
    }
  }
  if (!MediaRecorder.isTypeSupported(WEBM)) throw new Error('This browser does not support WebM recording.');
  return new MediaRecorder(stream, { ...options, mimeType: WEBM });
}

async function prepareExportSurface(
  video: HTMLVideoElement,
  sourceUrl: string,
  config: VariantRenderConfig,
  signal: AbortSignal,
  cleanups: Array<() => void>,
): Promise<ExportSurface> {
  const source = document.createElement('video');
  source.muted = true;
  source.playsInline = true;
  source.preload = 'auto';
  source.crossOrigin = video.crossOrigin;
  cleanups.push(() => releaseMedia(source));
  await loadExportMedia(source, sourceUrl, signal);
  if (!Number.isFinite(source.duration) || source.duration <= 0) {
    throw new Error('WebM export needs a video with a finite duration.');
  }

  const settings = { ...config, showSafeZones: false };
  const timing = createCinemaTiming(source.duration, settings);
  const stills = new Map<number, HTMLCanvasElement>();
  for (const impact of timing.impacts) {
    stills.set(impact.sourceImpactSec, await captureCinemaSourceFrame(source, impact.sourceImpactSec, signal));
  }
  await seekCinemaFrame(source, 0, signal);

  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || !canvas.captureStream) throw new Error('This browser does not support canvas recording.');
  const foley = await createFoleyTrack(timing, signal);
  cleanups.push(() => foley.dispose());
  signal.throwIfAborted();
  const [videoTrack] = canvas.captureStream(FRAME_RATE).getVideoTracks() as CanvasCaptureMediaStreamTrack[];
  if (!videoTrack) throw new Error('Could not capture the variant canvas.');
  cleanups.push(() => videoTrack.stop());
  const recorder = createRecorder(new MediaStream([videoTrack, ...foley.stream.getAudioTracks()]));
  cleanups.push(() => { if (recorder.state !== 'inactive') recorder.stop(); });
  renderCinemaTimelineFrame(context, source, settings, timing, 0, stills);
  return { context, videoTrack, foley, recorder, config: settings, source, timing, stills,
    holding: false, moving: false, complete: false };
}

function moveCinemaDecoder(surface: ExportSurface, time: number, reject: (error: unknown) => void): void {
  const { source, timing } = surface;
  const { sourceTime, rate } = sampleCinemaTiming(timing, time);
  if (rate === 0) {
    if (!surface.holding) {
      source.pause();
      source.currentTime = sourceTime;
      surface.holding = true;
      surface.moving = false;
    }
    return;
  }
  if (sourceTime >= timing.sourceDuration || source.ended) {
    source.pause();
    return;
  }
  surface.holding = false;

  const drift = sourceTime - source.currentTime;
  if (!source.seeking && Math.abs(drift) > 0.13) source.currentTime = sourceTime;
  const correction = Math.max(-0.035, Math.min(0.035, drift * 0.37));
  const actualRate = Math.max(0.35, Math.min(1.035, rate + correction));
  if (Math.abs(source.playbackRate - actualRate) > 0.008) source.playbackRate = actualRate;
  if (!surface.moving) {
    surface.moving = true;
    void source.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) reject(error);
    });
  }
}

async function recordSurfaces(
  surfaces: ExportSurface[],
  signal: AbortSignal,
  onProgress?: (pct: number) => void,
): Promise<Blob[]> {
  signal.throwIfAborted();
  const events = new AbortController();
  const timers: number[] = [];
  let animation = 0;
  const duration = Math.max(...surfaces.map((surface) => surface.timing.duration));

  try {
    const result = await new Promise<Blob[]>((resolve, reject) => {
      const options = { signal: events.signal };
      const chunks = surfaces.map((): Blob[] => []);
      const results: Blob[] = [];
      let completed = 0;
      let progress = 0;
      let lastFrame = -Infinity;
      let start = 0;
      signal.addEventListener('abort', () => reject(signal.reason), { ...options, once: true });
      timers.push(window.setTimeout(() => reject(new Error('Video playback stalled during export.')), duration * 1000 + 12000));

      function tick(now: number) {
        try {
          const time = Math.max(0, (now - start) / 1000);
          const draw = now - lastFrame >= 1000 / FRAME_RATE - 3;
          for (const surface of surfaces) {
            if (surface.complete) continue;
            const { context, source, timing, config, stills, recorder, videoTrack } = surface;
            const position = Math.min(time, timing.duration);
            moveCinemaDecoder(surface, position, reject);
            if ((draw || time >= timing.duration) && (surface.holding || (!source.seeking && source.readyState >= 2))) {
              renderCinemaTimelineFrame(context, source, config, timing, position, stills);
            }
            if (time >= timing.duration) {
              surface.complete = true;
              source.pause();
              videoTrack.requestFrame?.();
              timers.push(window.setTimeout(() => { if (recorder.state !== 'inactive') recorder.stop(); }, 1000 / FRAME_RATE));
            }
          }
          if (draw) lastFrame = now;
          const pct = Math.min(99, Math.floor(time / duration * 100));
          if (pct > progress) {
            progress = pct;
            onProgress?.(pct);
          }
          if (surfaces.some((surface) => !surface.complete)) animation = requestAnimationFrame(tick);
        } catch (error) {
          reject(error);
        }
      }

      for (const [i, surface] of surfaces.entries()) {
        const { recorder, source } = surface;
        source.addEventListener('error', () => reject(new Error('Video playback failed during export.')), options);
        recorder.addEventListener('dataavailable', ({ data }) => { if (data.size) chunks[i].push(data); }, options);
        recorder.addEventListener('error', (event) => reject(event.error ?? new Error('WebM recording failed.')), options);
        recorder.addEventListener('stop', () => {
          if (!surface.complete || !chunks[i].length) {
            reject(new Error('WebM recording ended before the variant was complete.'));
            return;
          }
          results[i] = new Blob(chunks[i], { type: recorder.mimeType || WEBM });
          if (++completed === surfaces.length) resolve(results);
        }, options);
      }

      onProgress?.(0);
      surfaces.forEach(({ recorder }) => recorder.start(1000));
      start = performance.now();
      for (const surface of surfaces) {
        surface.videoTrack.requestFrame?.();
        moveCinemaDecoder(surface, 0, reject);
      }
      void Promise.all(surfaces.map(({ foley }) => foley.start(0))).catch(reject);
      animation = requestAnimationFrame(tick);
    });

    onProgress?.(100);
    return result;
  } finally {
    events.abort();
    cancelAnimationFrame(animation);
    timers.forEach((timer) => window.clearTimeout(timer));
  }
}

export async function exportVariantBatchWebm(
  video: HTMLVideoElement,
  configs: readonly VariantRenderConfig[],
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<Blob[]> {
  if (configs.length === 0) return [];
  signal?.throwIfAborted();
  const sourceUrl = video.currentSrc || video.src;
  if (!sourceUrl) throw new Error('Load a video before exporting.');
  if (typeof MediaRecorder === 'undefined') throw new Error('This browser does not support WebM recording.');

  const job = new AbortController();
  const abort = () => job.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const cleanups: Array<() => void> = [];
  try {
    const preparations = configs.map((config) =>
      prepareExportSurface(video, sourceUrl, config, job.signal, cleanups).catch((error) => {
        job.abort(error);
        throw error;
      }),
    );
    const results = await Promise.allSettled(preparations);
    job.signal.throwIfAborted();
    const surfaces = results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    await Promise.all(surfaces.map(({ foley }) => foley.prepare?.()));
    return await recordSurfaces(surfaces, job.signal, onProgress);
  } finally {
    job.abort();
    signal?.removeEventListener('abort', abort);
    cleanups.reverse().forEach((cleanup) => cleanup());
  }
}

export async function exportVariantWebm(
  video: HTMLVideoElement,
  config: VariantRenderConfig,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const [result] = await exportVariantBatchWebm(video, [config], onProgress, signal);
  return result;
}
