import type { VariantRenderConfig } from './types';
import { CINEMA_BUILD_SEC, CINEMA_HOLD_SEC, CINEMA_RELEASE_SEC, sampleCinemaTiming, type CinemaImpact, type CinemaTiming } from './cinemaTiming';
import { createIllustrationLayer, drawIllustratedCaption, drawIllustratedLook, isIllustratedLook } from './illustratedLooks';

const WIDTH = 720;
const HEIGHT = 1280;
const RECOIL_DURATION = 0.32;
const SAFE = {
  left: WIDTH * 0.08,
  right: WIDTH * 0.82,
  top: HEIGHT * 0.14,
  bottom: HEIGHT * 0.76,
};

interface FrameState {
  video: HTMLVideoElement;
  videoSource: string;
  previousTime: number;
  impactTime: number;
  freeze?: CanvasRenderingContext2D;
  frozen: boolean;
  effect?: CanvasRenderingContext2D;
  channel?: CanvasRenderingContext2D;
  depth?: CanvasRenderingContext2D;
  illustration?: ReturnType<typeof createIllustrationLayer>;
  particles: CinemaParticle[];
}

interface CinemaParticle {
  vx: number;
  vy: number;
  depth: number;
  spin: number;
  seed: number;
}

const frames = new WeakMap<CanvasRenderingContext2D, FrameState>();
const logos = new Map<string, HTMLImageElement>();

export function resetCinemaFreeze(ctx: CanvasRenderingContext2D): void {
  const state = frames.get(ctx);
  if (state) state.frozen = false;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function makeSurface(width: number, height: number, readPixels = false): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: readPixels });
  if (!context) throw new Error('Could not create a frame rendering canvas.');
  return context;
}

function drawCroppedFrame(ctx: CanvasRenderingContext2D, video: HTMLVideoElement): void {
  const cropWidth = Math.min(video.videoWidth, video.videoHeight * WIDTH / HEIGHT);
  const cropHeight = cropWidth * HEIGHT / WIDTH;
  ctx.drawImage(
    video,
    (video.videoWidth - cropWidth) / 2,
    (video.videoHeight - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    WIDTH,
    HEIGHT,
  );
}

export function snapshotCinemaFrame(video: HTMLVideoElement): HTMLCanvasElement {
  const surface = makeSurface(WIDTH, HEIGHT);
  drawCroppedFrame(surface, video);
  return surface.canvas;
}

function variation(index: number): number {
  const value = Math.sin(index * 73.571 + 1.29) * 43758.5453;
  return value - Math.floor(value);
}

function makeCinemaParticles(): CinemaParticle[] {
  return Array.from({ length: 45 }, (_, index) => {
    const angle = (index + variation(index + 19)) / 45 * Math.PI * 2;
    const speed = 150 + variation(index + 54) * 790;
    return {
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      depth: 0.28 + variation(index + 206) * 1.45,
      spin: (variation(index + 36) - 0.5) * 7,
      seed: variation(index + 738),
    };
  });
}

function drawCinemaParticles(
  ctx: CanvasRenderingContext2D, state: FrameState, config: VariantRenderConfig,
  x: number, y: number, elapsed: number, strength: number,
): void {
  const t = Math.max(0, elapsed);
  const distance = elapsed < 0 ? -elapsed * 0.09 : (1 - Math.exp(-t * 5.5)) / 5.5 + t * 0.052;
  const fade = elapsed < 0 ? strength * 0.27 : strength * (1 - clamp(t / 1.55, 0, 0.8));
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (const particle of state.particles) {
    const px = x + particle.vx * distance * particle.depth;
    const py = y + particle.vy * distance * particle.depth + Math.sin(t * 3 + particle.seed * 18) * t * 10;
    const size = (1.4 + particle.seed * 4.3) * particle.depth;
    const ink = particle.seed > 0.48 ? config.primaryHex : config.accentHex;
    ctx.globalAlpha = fade * (0.35 + particle.seed * 0.65);
    if (config.stylePreset === 'neon_pulse') {
      const radius = size * 2.3;
      const bokeh = ctx.createRadialGradient(px, py, 0, px, py, radius);
      bokeh.addColorStop(0, '#ffffff');
      bokeh.addColorStop(0.27, ink);
      bokeh.addColorStop(1, 'transparent');
      ctx.fillStyle = bokeh;
      ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
    } else {
      const angle = particle.seed * Math.PI + particle.spin * t;
      const dx = Math.cos(angle) * size;
      const dy = Math.sin(angle) * size;
      ctx.fillStyle = particle.seed > 0.78 ? '#fff8ed' : ink;
      ctx.beginPath();
      ctx.moveTo(px - dx * 1.8, py - dy * 1.8);
      ctx.lineTo(px - dy * 0.48, py + dx * 0.48);
      ctx.lineTo(px + dx, py + dy);
      ctx.lineTo(px + dy * 0.3, py - dx * 0.3);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawCinemaDepth(ctx: CanvasRenderingContext2D, state: FrameState, x: number, y: number, strength: number): void {
  const surface = state.depth ??= makeSurface(WIDTH / 4, HEIGHT / 4);
  const { width, height } = surface.canvas;
  surface.globalCompositeOperation = 'copy';
  surface.filter = 'blur(1.8px)';
  surface.drawImage(ctx.canvas, 0, 0, width, height);
  surface.filter = 'none';
  surface.globalCompositeOperation = 'destination-in';
  const edge = surface.createRadialGradient(x / 4, y / 4, 35, x / 4, y / 4, 162);
  edge.addColorStop(0, 'transparent');
  edge.addColorStop(1, '#000');
  surface.fillStyle = edge;
  surface.fillRect(0, 0, width, height);
  ctx.globalAlpha = strength * 0.75;
  ctx.drawImage(surface.canvas, 0, 0, WIDTH, HEIGHT);
  const shade = ctx.createRadialGradient(x, y, 95, x, y, 840);
  shade.addColorStop(0, '#fffaf221');
  shade.addColorStop(0.28, 'transparent');
  shade.addColorStop(1, '#05050bd4');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.globalAlpha = 1;
}

function drawSpeedLines(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  count: number,
  color: string,
  strength: number,
): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let index = 0; index < count; index++) {
    const angle = (index + variation(index + 9) * 0.7) / count * 2 * Math.PI;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const edgeX = dx === 0 ? Infinity : ((dx > 0 ? WIDTH : 0) - x) / dx;
    const edgeY = dy === 0 ? Infinity : ((dy > 0 ? HEIGHT : 0) - y) / dy;
    const edge = Math.min(edgeX, edgeY);
    const start = Math.max(68, edge * (0.22 + 0.62 * variation(index + 30)));
    const end = edge + 16;
    if (start >= end) continue;

    const weight = 0.7 + variation(index + 100) ** 2 * 7;
    ctx.moveTo(x + dx * start, y + dy * start);
    ctx.lineTo(x + dx * end - dy * weight, y + dy * end + dx * weight);
    ctx.lineTo(x + dx * end + dy * weight, y + dy * end - dx * weight);
    ctx.closePath();
  }
  ctx.globalAlpha = strength;
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawTones(
  ctx: CanvasRenderingContext2D, luma: Uint8Array, width: number, height: number,
  color: string, strength: number, shadows: boolean,
): void {
  const spacing = shadows ? 13 : 15;
  ctx.fillStyle = color;
  ctx.globalAlpha = strength;
  ctx.beginPath();
  for (let row = 0; row * spacing < HEIGHT; row++) {
    const y = row * spacing + 1;
    const sy = Math.min(height - 1, Math.floor(y / HEIGHT * height));
    for (let x = (row * 5) % spacing; x < WIDTH; x += spacing) {
      const sx = Math.floor(x / WIDTH * width);
      const index = sy * width + sx;
      const light = luma[index];
      const contrast = Math.abs(light - luma[sy * width + Math.min(width - 1, sx + 3)]) +
        Math.abs(light - luma[Math.min(height - 1, sy + 3) * width + sx]);
      const radius = shadows
        ? (light > 18 && light < 110 ? (110 - light) / 36 : 0)
        : clamp((contrast - 23) / 19, 0, 5.2);
      if (radius < 0.75) continue;
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, Math.PI * 2);
    }
  }
  ctx.fill();
  ctx.globalAlpha = 1;
}

const filmCurve = Uint8Array.from({ length: 256 }, (_, index) => {
  const x = index / 255;
  return Math.round(255 * (0.08 * x + 0.92 * x * x * (3 - 2 * x)));
});

function drawComic(
  ctx: CanvasRenderingContext2D, state: FrameState, config: VariantRenderConfig,
  x: number, y: number, strength: number,
): void {
  const effect = state.effect ??= makeSurface(WIDTH / 3, Math.round(HEIGHT / 3), true);
  const { width, height } = effect.canvas;
  effect.drawImage(ctx.canvas, 0, 0, width, height);
  const frame = effect.getImageData(0, 0, width, height);
  const luma = new Uint8Array(width * height);
  for (let i = 0; i < luma.length; i++) {
    const p = i * 4;
    const light = (frame.data[p] * 54 + frame.data[p + 1] * 183 + frame.data[p + 2] * 19) >>> 8;
    luma[i] = light;
    const warm = Math.max(0, (light - 102) / 153);
    frame.data[p] = filmCurve[frame.data[p]] + 19 * warm;
    frame.data[p + 1] = filmCurve[frame.data[p + 1]] + 5 * warm;
    frame.data[p + 2] = filmCurve[frame.data[p + 2]] - 17 * warm + 9 * (1 - light / 255);
  }
  effect.putImageData(frame, 0, 0);
  ctx.globalAlpha = 0.83 * strength;
  ctx.drawImage(effect.canvas, 0, 0, WIDTH, HEIGHT);
  drawTones(ctx, luma, width, height, config.accentHex, strength * 0.52, false);

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.translate(x, y);
  ctx.rotate(-0.49);
  const slash = ctx.createLinearGradient(-530, 0, 530, 0);
  slash.addColorStop(0, 'transparent');
  slash.addColorStop(0.42, config.accentHex);
  slash.addColorStop(0.8, config.primaryHex);
  slash.addColorStop(1, 'transparent');
  ctx.fillStyle = slash;
  ctx.globalAlpha = strength * 0.58;
  for (const [offset, length, width] of [[-170, 535, 5], [110, 415, 3], [139, 300, 8]]) {
    ctx.beginPath();
    ctx.moveTo(-length, offset);
    ctx.lineTo(length, offset + width / 2);
    ctx.lineTo(-length / 2, offset + width);
    ctx.fill();
  }
  ctx.restore();
}

function drawEnergyArcs(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  accent: string,
  strength: number,
  elapsed: number,
): void {
  const pulse = Math.max(0, elapsed);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = strength * clamp(1 - pulse * 0.7, 0, 1);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();

  for (let bolt = 0; bolt < 8; bolt++) {
    const angle = (bolt + variation(bolt + 235) * 0.5) / 8 * Math.PI * 2 + 0.12;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const length = 105 + variation(bolt + 59) * 128 + pulse * 150;
    const start = 24 + variation(bolt + 85) * 27;
    ctx.moveTo(x + dx * start, y + dy * start);
    let branchX = x;
    let branchY = y;
    for (let point = 1; point <= 6; point++) {
      const away = start + length * point / 6;
      const jitter = (variation(point + bolt * 9) - 0.5) * (18 + point * 5);
      const bx = x + dx * away - dy * jitter;
      const by = y + dy * away + dx * jitter;
      ctx.lineTo(bx, by);
      if (point === 3) { branchX = bx; branchY = by; }
    }
    const branch = bolt % 2 ? -1 : 1;
    ctx.moveTo(branchX, branchY);
    ctx.lineTo(branchX + dx * 24 - dy * branch * 21, branchY + dy * 24 + dx * branch * 21);
    ctx.lineTo(branchX + dx * 51 - dy * branch * 27, branchY + dy * 51 + dx * branch * 27);
    ctx.moveTo(branchX + dx * 24 - dy * branch * 21, branchY + dy * 24 + dx * branch * 21);
    ctx.lineTo(branchX + dx * 33 - dy * branch * 39, branchY + dy * 33 + dx * branch * 39);
    ctx.lineTo(branchX + dx * 55 - dy * branch * 53, branchY + dy * 55 + dx * branch * 53);
  }

  ctx.strokeStyle = accent;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 24;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = '#fffdf5';
  ctx.lineWidth = 1.7;
  ctx.stroke();
  ctx.restore();
}

function drawInk(
  ctx: CanvasRenderingContext2D,
  state: FrameState,
  config: VariantRenderConfig,
  x: number,
  y: number,
  strength: number,
  elapsed: number,
): void {
  const effect = state.effect ??= makeSurface(WIDTH / 3, Math.round(HEIGHT / 3), true);
  const { width, height } = effect.canvas;
  const flash = elapsed >= 0 && elapsed < 0.08;
  effect.drawImage(ctx.canvas, 0, 0, width, height);
  const image = effect.getImageData(0, 0, width, height);
  const luminance = new Uint8Array(width * height);
  for (let pixel = 0; pixel < luminance.length; pixel++) {
    const i = pixel * 4;
    luminance[pixel] = (image.data[i] * 54 + image.data[i + 1] * 183 + image.data[i + 2] * 19) >>> 8;
  }
  const hex = /^#[\da-f]{6}$/i.test(config.accentHex) ? Number.parseInt(config.accentHex.slice(1), 16) : 0xffffff;
  for (let pixel = 0; pixel < luminance.length; pixel++) {
    const light = luminance[pixel];
    const edge = pixel >= width && Math.abs(light - luminance[pixel - width]) > 41;
    const i = pixel * 4;
    if (flash && edge) {
      image.data[i] = hex >>> 16;
      image.data[i + 1] = hex >>> 8 & 255;
      image.data[i + 2] = hex & 255;
      continue;
    }
    const ink = flash ? (light > 123 ? 5 : 255) : light < 56 ? 13 : light < 114 ? 54 : light < 173 ? 135 : 246;
    image.data[i] = ink;
    image.data[i + 1] = ink;
    image.data[i + 2] = flash ? ink : Math.min(255, ink + 9);
  }
  effect.putImageData(image, 0, 0);

  ctx.globalAlpha = flash ? 1 : strength * 0.94;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(effect.canvas, 0, 0, WIDTH, HEIGHT);
  ctx.imageSmoothingEnabled = true;
  drawTones(ctx, luminance, width, height, flash ? config.accentHex : '#c3c7dd', strength * 0.26, true);
  const lines = flash ? strength : strength * (0.32 + 0.58 * Math.exp(-Math.max(0, elapsed) * 3));
  drawSpeedLines(ctx, x, y, 64, flash ? '#080910' : '#fffdfa', lines);
  drawEnergyArcs(ctx, x, y, config.accentHex, strength, elapsed);

  ctx.globalAlpha = flash ? 1 : strength * 0.15;
  ctx.strokeStyle = config.accentHex;
  ctx.shadowColor = config.accentHex;
  ctx.shadowBlur = flash ? 30 : 10;
  ctx.lineWidth = flash ? 12 : 2;
  ctx.strokeRect(8, 8, WIDTH - 16, HEIGHT - 16);
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
}

function drawNeon(
  ctx: CanvasRenderingContext2D, state: FrameState, config: VariantRenderConfig,
  x: number, y: number, strength: number, elapsed: number, recoil: number,
): void {
  const effect = state.effect ??= makeSurface(WIDTH / 3, Math.round(HEIGHT / 3));
  const channel = state.channel ??= makeSurface(effect.canvas.width, effect.canvas.height);
  const { width, height } = effect.canvas;
  effect.drawImage(ctx.canvas, 0, 0, width, height);
  const split = 1 + recoil * 2.1;
  ctx.globalAlpha = strength * 0.84;
  ctx.fillStyle = '#080713';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.globalCompositeOperation = 'lighter';
  for (const [color, shiftX] of [['#ff0000', -split], ['#00ffff', split]] as const) {
    channel.globalCompositeOperation = 'copy';
    channel.drawImage(effect.canvas, 0, 0);
    channel.globalCompositeOperation = 'multiply';
    channel.fillStyle = color;
    channel.fillRect(0, 0, width, height);
    ctx.drawImage(channel.canvas, shiftX, 0, WIDTH, HEIGHT);
  }

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, 0.047);
  const bloom = ctx.createRadialGradient(0, 0, 5, 0, 0, 485);
  bloom.addColorStop(0, '#fafbff');
  bloom.addColorStop(0.16, config.accentHex);
  bloom.addColorStop(0.44, config.primaryHex);
  bloom.addColorStop(1, 'transparent');
  ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = strength * (0.4 + 0.48 * Math.exp(-Math.max(0, elapsed) * 2));
  ctx.fillStyle = bloom;
  ctx.fillRect(-485, -485, 970, 970);
  ctx.restore();

  ctx.globalCompositeOperation = 'screen';
  const expansion = 1 - Math.exp(-Math.max(0, elapsed) * 3.1);
  for (let ring = 0; ring < 2; ring++) {
    const color = ring === 0 ? config.primaryHex : config.accentHex;
    const rx = 30 + expansion * 470 + ring * 41;
    const ry = 25 + expansion * 375 + ring * 34;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx + 7, ry + 8, -0.17, 0, 2 * Math.PI);
    ctx.ellipse(x, y, rx - 3, ry - 3, -0.17, 0, 2 * Math.PI);
    ctx.clip('evenodd');
    ctx.globalAlpha = strength * 0.28;
    ctx.drawImage(effect.canvas, (ring ? 1 : -1) * 9, 2, WIDTH, HEIGHT);
    ctx.restore();

    ctx.globalAlpha = strength * (1 - expansion * 0.57 - ring * 0.16);
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, -0.17, 0, 2 * Math.PI);
    ctx.shadowColor = color;
    ctx.shadowBlur = 19;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.3, 5 - expansion * 2.8 - ring);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = '#f9fcff';
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function drawEditorialType(
  ctx: CanvasRenderingContext2D, config: VariantRenderConfig, headlineAtTop: boolean, strength: number, elapsed: number,
): void {
  const text = config.sfxText.trim();
  if (!text || elapsed < 0.025) return;

  const words = text.split(/\s+/);
  const font = config.fontFamily.trim() || 'system-ui';
  const available = SAFE.right - SAFE.left - 44;
  ctx.save();
  ctx.beginPath();
  ctx.rect(SAFE.left, SAFE.top, SAFE.right - SAFE.left, SAFE.bottom - SAFE.top);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `780 96px ${font}, sans-serif`;

  let lines = [text];
  if (words.length > 1 && ctx.measureText(text).width > available * 1.2) {
    let split = 1;
    let narrowest = Infinity;
    for (let index = 1; index < words.length; index++) {
      const longest = Math.max(ctx.measureText(words.slice(0, index).join(' ')).width,
        ctx.measureText(words.slice(index).join(' ')).width);
      if (longest < narrowest) { narrowest = longest; split = index; }
    }
    lines = [words.slice(0, split).join(' '), words.slice(split).join(' ')];
  }
  const widest = Math.max(...lines.map((line) => ctx.measureText(line).width));
  const size = Math.max(1, Math.min(96, Math.floor(96 * available / widest)));
  const lineHeight = size * 1.04;
  ctx.font = `780 ${size}px ${font}, sans-serif`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${-size * 0.035}px`;
  const t = clamp((elapsed - 0.025) / 0.29, 0, 1);
  const ease = 1 - (1 - t) ** 3;
  const settle = 0.94 + ease * 0.06 + Math.sin(t * Math.PI) * 0.025;
  const halfHeight = lineHeight * lines.length / 2;
  const center = headlineAtTop ? SAFE.top + halfHeight + 28 : SAFE.bottom - halfHeight - 30;
  ctx.translate((SAFE.left + SAFE.right) / 2, center + (1 - ease) * 37);
  ctx.scale(settle, settle);
  ctx.globalAlpha = ease * Math.min(1, strength * 1.4);
  ctx.shadowColor = '#09090bdb';
  ctx.shadowBlur = 27;
  ctx.shadowOffsetY = 9;
  for (const [index, line] of lines.entries()) {
    ctx.fillStyle = index === 0 ? '#fffdf8' : config.accentHex;
    ctx.fillText(line, 0, (index - (lines.length - 1) / 2) * lineHeight, available);
  }
  ctx.restore();
}

function getLogo(url: string): HTMLImageElement {
  const existing = logos.get(url);
  if (existing) return existing;
  const logo = new Image();
  logo.crossOrigin = 'anonymous';
  logo.src = url;
  logos.set(url, logo);
  return logo;
}

export async function preloadCinemaLogo(url: string): Promise<void> {
  await getLogo(url).decode();
}

function drawBrand(ctx: CanvasRenderingContext2D, config: VariantRenderConfig, impactX: number, badgeAtBottom: boolean): void {
  const name = config.brandName.trim();
  const logo = config.logoUrl ? getLogo(config.logoUrl) : undefined;
  const readyLogo = logo?.complete && logo.naturalWidth > 0 ? logo : undefined;
  if (!name && !readyLogo) return;

  ctx.font = `800 29px ${config.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const margin = 24;
  const height = 62;
  const logoRatio = readyLogo ? readyLogo.naturalWidth / readyLogo.naturalHeight : 0;
  const width = clamp((readyLogo ? logoRatio * (height - 18) : ctx.measureText(name).width) + 30, 64, 286);
  const y = badgeAtBottom ? SAFE.bottom - margin - height : SAFE.top + margin;
  const x = impactX >= (SAFE.left + SAFE.right) / 2 ? SAFE.left + margin : SAFE.right - margin - width;

  ctx.beginPath();
  ctx.roundRect(x, y, width, height, height / 2);
  ctx.fillStyle = 'rgba(17, 15, 25, 0.92)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = config.primaryHex;
  ctx.stroke();

  if (readyLogo) {
    const logoWidth = Math.min(width - 24, logoRatio * (height - 18));
    const logoHeight = logoWidth / logoRatio;
    ctx.drawImage(readyLogo, x + (width - logoWidth) / 2, y + (height - logoHeight) / 2, logoWidth, logoHeight);
  } else {
    ctx.fillStyle = '#ffffff';
    ctx.fillText(name, x + width / 2, y + height / 2, width - 26);
  }
}

function drawSafeZones(ctx: CanvasRenderingContext2D): void {
  const top = HEIGHT * 0.12;
  const right = WIDTH * 0.16;
  const bottom = HEIGHT * 0.22;
  ctx.fillStyle = 'rgba(239, 41, 67, 0.32)';
  ctx.fillRect(0, 0, WIDTH, top);
  ctx.fillRect(WIDTH - right, top, right, HEIGHT - top - bottom);
  ctx.fillRect(0, HEIGHT - bottom, WIDTH, bottom);

  ctx.strokeStyle = 'rgba(255, 132, 148, 0.85)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, WIDTH, top);
  ctx.strokeRect(WIDTH - right, top, right, HEIGHT - top - bottom);
  ctx.strokeRect(0, HEIGHT - bottom, WIDTH, bottom);

  ctx.font = '700 20px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#270812';
  ctx.shadowBlur = 6;
  ctx.fillText('TOP UI · 12%', WIDTH / 2, top / 2);
  ctx.fillText('CAPTIONS · 22%', WIDTH / 2, HEIGHT - bottom / 2);
  ctx.translate(WIDTH - right / 2, top + (HEIGHT - top - bottom) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('ICONS · 16%', 0, 0);
}

export function renderCinemaFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  config: VariantRenderConfig,
  elapsed: number,
  heroFrame?: HTMLCanvasElement,
  impact?: CinemaImpact,
): void {
  const impactTime = impact?.sourceImpactSec ?? Math.max(0, config.peakTimeSec + config.freezeOffsetSec);
  const holdSec = impact?.holdSec ?? CINEMA_HOLD_SEC;
  const releaseSec = impact?.releaseDurationSec ?? CINEMA_RELEASE_SEC;
  const accent = impact?.primary === false;
  const intensity = accent ? 0.65 : 1;
  const style = config.stylePreset;
  const illustrated = isIllustratedLook(style);
  let state = frames.get(ctx);
  if (!state || state.video !== video || state.videoSource !== video.currentSrc) {
    state = { video, videoSource: video.currentSrc, impactTime, previousTime: elapsed,
      frozen: false, particles: makeCinemaParticles() };
    frames.set(ctx, state);
  }
  if (state.impactTime !== impactTime || elapsed < state.previousTime) {
    state.impactTime = impactTime;
    state.frozen = false;
  }
  state.previousTime = elapsed;

  const holding = elapsed >= 0 && elapsed < holdSec;
  const hasFrame = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0;
  if (holding && !heroFrame && !state.frozen && hasFrame) {
    state.freeze ??= makeSurface(WIDTH, HEIGHT);
    drawCroppedFrame(state.freeze, video);
    state.frozen = true;
    if (state.illustration) state.illustration.still = undefined;
  } else if (!holding) {
    state.frozen = false;
  }

  const x = clamp(impact?.impactX ?? config.impactX, 0, 1) * WIDTH;
  const y = clamp(impact?.impactY ?? config.impactY, 0, 1) * HEIGHT;
  const headlineAtTop = y >= HEIGHT * 0.47;
  const buildSec = accent ? Math.max(0.001, impact.impactSec - impact.buildStartSec) : CINEMA_BUILD_SEC;
  const build = clamp(1 + elapsed / buildSec, 0, 1);
  const release = clamp((elapsed - holdSec) / releaseSec, 0, 1);
  const envelope = 1 - release * release * (3 - 2 * release);
  const amount = intensity * (elapsed < 0 ? 0.28 * build ** 2 : envelope);
  const zoom = illustrated || elapsed < 0 ? 1 : 1 + 0.14 * intensity * (1 - (1 - clamp(elapsed / 0.22, 0, 1)) ** 3) * envelope;
  const recoil = illustrated || elapsed < 0 ? 0 : 8 * intensity * (1 - clamp(elapsed / RECOIL_DURATION, 0, 1)) ** 2;
  const anchorX = WIDTH / 2 + (x - WIDTH / 2) * 0.65;
  const anchorY = HEIGHT / 2 + (y - HEIGHT / 2) * 0.65;
  const marginX = Math.min(anchorX, WIDTH - anchorX) * (zoom - 1);
  const marginY = Math.min(anchorY, HEIGHT - anchorY) * (zoom - 1);
  const driftX = Math.sin(elapsed * 3) * 2.6 * envelope;
  const driftY = (Math.cos(elapsed * 2.7) - 1) * 2.1 * envelope;
  const offsetX = anchorX * (1 - zoom) + clamp(driftX + recoil * Math.sin(elapsed * 104), -marginX, marginX);
  const offsetY = anchorY * (1 - zoom) + clamp(driftY + recoil * Math.sin(elapsed * 143), -marginY, marginY);
  const focusX = clamp(x * zoom + offsetX, 0, WIDTH);
  const focusY = clamp(y * zoom + offsetY, 0, HEIGHT);
  const still = holding ? heroFrame ?? (state.frozen ? state.freeze?.canvas : undefined) : undefined;

  ctx.save();
  try {
    ctx.setTransform(ctx.canvas.width / WIDTH, 0, 0, ctx.canvas.height / HEIGHT, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = '#050509';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    if (still || hasFrame) {
      ctx.save();
      ctx.translate(offsetX, offsetY);
      ctx.scale(zoom, zoom);
      if (still) ctx.drawImage(still, 0, 0, WIDTH, HEIGHT);
      else drawCroppedFrame(ctx, video);
      ctx.restore();

      if (illustrated && elapsed >= 0 && amount > 0) {
        const layer = state.illustration ??= createIllustrationLayer();
        drawIllustratedLook(ctx, layer, style, still ?? ctx.canvas, !!still, x, y, elapsed, amount, accent);
        if (!accent) drawIllustratedCaption(ctx, config, headlineAtTop, elapsed, amount);
      } else if (!illustrated && amount > 0) {
        drawCinemaDepth(ctx, state, focusX, focusY, amount);
        if (elapsed >= 0) {
          switch (style) {
            case 'black_ink': drawInk(ctx, state, config, focusX, focusY, amount, elapsed); break;
            case 'neon_pulse': drawNeon(ctx, state, config, focusX, focusY, amount, elapsed, recoil); break;
            case 'halftone_comic': drawComic(ctx, state, config, focusX, focusY, amount); break;
          }
        }
        drawCinemaParticles(ctx, state, config, focusX, focusY, elapsed, amount);
        if (!accent) drawEditorialType(ctx, config, headlineAtTop, amount, elapsed);
      }
    }

    if (config.showWatermark === true) drawBrand(ctx, config, x, headlineAtTop && !!config.sfxText.trim());
    if (config.showSafeZones) drawSafeZones(ctx);
  } finally {
    ctx.restore();
  }
}

export function renderCinemaTimelineFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  config: VariantRenderConfig,
  timing: CinemaTiming,
  positionSec: number,
  stills?: ReadonlyMap<number, HTMLCanvasElement>,
): void {
  const { impact } = sampleCinemaTiming(timing, positionSec);
  renderCinemaFrame(ctx, video, config, impact ? positionSec - impact.impactSec : -CINEMA_BUILD_SEC,
    impact ? stills?.get(impact.sourceImpactSec) : undefined, impact ?? undefined);
}

export function renderVariantFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  config: VariantRenderConfig,
  currentTimeSec: number,
): void {
  renderCinemaFrame(ctx, video, config, currentTimeSec - Math.max(0, config.peakTimeSec + config.freezeOffsetSec));
}
