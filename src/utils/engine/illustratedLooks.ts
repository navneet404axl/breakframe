import type { VariantRenderConfig } from './types';

type IllustratedLook = Extract<VariantRenderConfig['stylePreset'], 'manga_impact' | 'painted_cel' | 'oil_paint' | 'retro_comic'>;
type Pigment = readonly [number, number, number];

const LOOK_WIDTH = 720;
const LOOK_HEIGHT = 1280;
const SAMPLE_W = 360;
const SAMPLE_H = 640;
const SAMPLE_SIZE = SAMPLE_W * SAMPLE_H;
const PAPER: Pigment = [239, 221, 183];
const FADED_RED: Pigment = [184, 89, 72];
const MUSTARD: Pigment = [207, 163, 77];
const TEAL: Pigment = [64, 125, 124];
const PRINT_INK: Pigment = [42, 38, 35];
const CEL_INK: Pigment = [54, 40, 39];
const shadowLift = Uint8Array.from({ length: 256 }, (_, light) => Math.round(255 * (light / 255) ** 0.67));

interface IllustrationLayer {
  sample: CanvasRenderingContext2D;
  plate: CanvasRenderingContext2D;
  output: ImageData;
  luminance: Uint8Array;
  still?: { source: CanvasImageSource; style: IllustratedLook; x: number; y: number };
}

export function isIllustratedLook(style: VariantRenderConfig['stylePreset']): style is IllustratedLook {
  return style === 'manga_impact' || style === 'painted_cel' || style === 'oil_paint' || style === 'retro_comic';
}

function createLookSurface(width: number, height: number, readPixels = false): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: readPixels });
  if (!ctx) throw new Error('The browser could not prepare a look for rendering.');
  return ctx;
}

export function createIllustrationLayer(): IllustrationLayer {
  const sample = createLookSurface(SAMPLE_W, SAMPLE_H, true);
  return {
    sample, plate: createLookSurface(LOOK_WIDTH, LOOK_HEIGHT),
    output: sample.createImageData(SAMPLE_W, SAMPLE_H), luminance: new Uint8Array(SAMPLE_SIZE),
  };
}

function lookUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function lookSmooth(value: number): number {
  const t = lookUnit(value);
  return t * t * (3 - 2 * t);
}

function pigmentMix(first: number, second: number, amount: number): number {
  return first + (second - first) * amount;
}

function lookNoise(seed: number): number {
  seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296;
}

function drawIllustrationPlate(layer: IllustrationLayer, source: CanvasImageSource, style: IllustratedLook, x: number, y: number): void {
  const { sample, plate, output, luminance } = layer;
  sample.drawImage(source, 0, 0, SAMPLE_W, SAMPLE_H);
  const pixels = sample.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  for (let pixel = 0, p = 0; pixel < SAMPLE_SIZE; pixel++, p += 4) {
    luminance[pixel] = (54 * pixels[p] + 183 * pixels[p + 1] + 19 * pixels[p + 2]) >>> 8;
  }

  switch (style) {
    case 'manga_impact': shadeManga(luminance, output.data); break;
    case 'painted_cel': shadeCel(pixels, luminance, output.data, x / LOOK_WIDTH, y / LOOK_HEIGHT); break;
    case 'oil_paint': shadeOilGround(pixels, luminance, output.data); break;
    case 'retro_comic': shadePrint(pixels, luminance, output.data); break;
  }

  sample.putImageData(output, 0, 0);
  plate.imageSmoothingEnabled = true;
  plate.drawImage(sample.canvas, 0, 0, LOOK_WIDTH, LOOK_HEIGHT);
  if (style === 'oil_paint') {
    brushOilCoat(plate, output.data, luminance, 25, 0.93);
    brushOilCoat(plate, output.data, luminance, 12, 0.76);
  }
}

function shadeManga(luma: Uint8Array, output: Uint8ClampedArray): void {
  for (let y = 0, i = 0; y < SAMPLE_H; y++) {
    for (let x = 0; x < SAMPLE_W; x++, i++) {
      const left = luma[x > 0 ? i - 1 : i];
      const right = luma[x + 1 < SAMPLE_W ? i + 1 : i];
      const up = luma[y > 0 ? i - SAMPLE_W : i];
      const down = luma[y + 1 < SAMPLE_H ? i + SAMPLE_W : i];
      const lifted = shadowLift[luma[i]];
      const band = Math.round(lifted / 43) * 43;
      const shade = pigmentMix(lifted, band, 0.62);
      const edge = Math.max(Math.abs(left - right), Math.abs(up - down));
      const ink = lookSmooth((edge - 10) / 35) * 0.76;
      const grain = (lookNoise(i + 29) - 0.5) * 6;
      const value = pigmentMix(shade + grain, 9, ink);
      const p = i * 4;
      output[p] = output[p + 1] = output[p + 2] = value;
      output[p + 3] = 255;
    }
  }
}

function shadeCel(
  pixels: Uint8ClampedArray, luma: Uint8Array, output: Uint8ClampedArray, focusX: number, focusY: number,
): void {
  for (let y = 0, i = 0; y < SAMPLE_H; y++) {
    const py = (y / SAMPLE_H - focusY) ** 2 * 2;
    for (let x = 0; x < SAMPLE_W; x++, i++) {
      const p = i * 4;
      const left = x > 1 ? i - 2 : i;
      const right = x + 2 < SAMPLE_W ? i + 2 : i;
      const up = y > 1 ? i - SAMPLE_W * 2 : i;
      const down = y + 2 < SAMPLE_H ? i + SAMPLE_W * 2 : i;
      const light = luma[i];
      const detail = 1 - lookSmooth((((x / SAMPLE_W - focusX) ** 2 + py) - 0.055) / 0.23);
      const threshold = 24 + (1 - detail) * 26;
      const wLeft = lookUnit(1 - Math.abs(light - luma[left]) / threshold);
      const wRight = lookUnit(1 - Math.abs(light - luma[right]) / threshold);
      const wUp = lookUnit(1 - Math.abs(light - luma[up]) / threshold);
      const wDown = lookUnit(1 - Math.abs(light - luma[down]) / threshold);
      const total = 1 + wLeft + wRight + wUp + wDown;
      const softened = (light + luma[left] * wLeft + luma[right] * wRight + luma[up] * wUp + luma[down] * wDown) / total;
      const raised = shadowLift[Math.round(softened)];
      const step = 24;
      const fill = pigmentMix(raised, Math.round(raised / step) * step, 0.67);
      const relief = fill - softened;
      const edge = Math.max(Math.abs(luma[right] - luma[left]), Math.abs(luma[down] - luma[up]));
      const contour = lookSmooth((edge - 15) / 51) * (0.22 + detail * 0.43);
      const r = (pixels[p] + pixels[left * 4] * wLeft + pixels[right * 4] * wRight
        + pixels[up * 4] * wUp + pixels[down * 4] * wDown) / total;
      const g = (pixels[p + 1] + pixels[left * 4 + 1] * wLeft + pixels[right * 4 + 1] * wRight
        + pixels[up * 4 + 1] * wUp + pixels[down * 4 + 1] * wDown) / total;
      const b = (pixels[p + 2] + pixels[left * 4 + 2] * wLeft + pixels[right * 4 + 2] * wRight
        + pixels[up * 4 + 2] * wUp + pixels[down * 4 + 2] * wDown) / total;
      const brushGrain = (lookNoise(i + 301) - 0.5) * (3 + 4 * (1 - detail));
      const warmth = 18 + raised * 0.044;
      output[p] = pigmentMix(r + relief + warmth + brushGrain, CEL_INK[0], contour);
      output[p + 1] = pigmentMix(g + relief + warmth * 0.46 + brushGrain, CEL_INK[1], contour);
      output[p + 2] = pigmentMix(b + relief - warmth * 0.57 + brushGrain, CEL_INK[2], contour);
      output[p + 3] = 255;
    }
  }
}

function shadeOilGround(pixels: Uint8ClampedArray, luma: Uint8Array, output: Uint8ClampedArray): void {
  for (let i = 0; i < SAMPLE_SIZE; i++) {
    const p = i * 4;
    const light = luma[i];
    const lifted = shadowLift[light] * 0.82 + light * 0.18;
    const canvasTooth = (lookNoise(i + 68) - 0.5) * 8;
    output[p] = lifted + (pixels[p] - light) * 1.32 + 7 + canvasTooth;
    output[p + 1] = lifted + (pixels[p + 1] - light) * 1.27 + 3 + canvasTooth;
    output[p + 2] = lifted + (pixels[p + 2] - light) * 1.36 - 6 + canvasTooth;
    output[p + 3] = 255;
  }
}

function brushOilCoat(ctx: CanvasRenderingContext2D, colors: Uint8ClampedArray, luma: Uint8Array, step: number, opacity: number): void {
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.lineCap = 'round';
  ctx.lineWidth = step * 0.065;
  const detail = step < 20;
  const sampleRows = Math.ceil(LOOK_HEIGHT / step);
  const sampleCols = Math.ceil(LOOK_WIDTH / step);
  for (let row = 0; row < sampleRows; row++) {
    for (let col = 0; col < sampleCols; col++) {
      const seed = row * sampleCols + col + step * 401;
      const weight = lookNoise(seed);
      const x = (col + 0.18 + 0.64 * lookNoise(seed + 30317)) * step;
      const y = (row + 0.18 + 0.64 * lookNoise(seed + 64789)) * step;
      const sx = Math.max(2, Math.min(SAMPLE_W - 3, Math.floor(x / LOOK_WIDTH * SAMPLE_W)));
      const sy = Math.max(2, Math.min(SAMPLE_H - 3, Math.floor(y / LOOK_HEIGHT * SAMPLE_H)));
      const i = sy * SAMPLE_W + sx;
      const gx = luma[i + 2] - luma[i - 2];
      const gy = luma[i + SAMPLE_W * 2] - luma[i - SAMPLE_W * 2];
      const edge = Math.abs(gx) + Math.abs(gy);
      if (detail && edge < 22 && weight > 0.22) continue;
      const tangent = edge > 11 ? Math.atan2(gy, gx) + Math.PI / 2 : Math.sin(y * 0.013 + x * 0.009) * 0.76 - 0.48;
      const angle = tangent + (weight - 0.5) * 0.52;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const length = step * (0.65 + lookNoise(seed + 107) * 0.83);
      const wide = step * (0.18 + weight * 0.21) * (edge > 48 ? 0.62 : 1);
      const pigment = (lookNoise(seed + 65) - 0.5) * (detail ? 24 : 38);
      const p = i * 4;
      const red = colors[p] + pigment;
      const green = colors[p + 1] + pigment * 0.9;
      const blue = colors[p + 2] + pigment * 0.8;
      ctx.fillStyle = `rgb(${red} ${green} ${blue})`;
      ctx.beginPath();
      ctx.moveTo(x - dx * length - dy * wide * 0.5, y - dy * length + dx * wide * 0.5);
      ctx.quadraticCurveTo(x - dy * wide * 1.18, y + dx * wide * 1.18,
        x + dx * length - dy * wide * 0.63, y + dy * length + dx * wide * 0.63);
      ctx.lineTo(x + dx * length * 0.84 + dy * wide * 0.42, y + dy * length * 0.84 - dx * wide * 0.42);
      ctx.quadraticCurveTo(x + dy * wide * 0.89, y - dx * wide * 0.89,
        x - dx * length * 0.93 + dy * wide * 0.57, y - dy * length * 0.93 - dx * wide * 0.57);
      ctx.closePath();
      ctx.fill();

      const ridge = 12 + weight * 26;
      ctx.strokeStyle = `rgb(${red + ridge} ${green + ridge} ${blue + ridge * 0.9})`;
      ctx.beginPath();
      ctx.moveTo(x - dx * length * 0.72 - dy * wide * 0.41, y - dy * length * 0.72 + dx * wide * 0.41);
      ctx.quadraticCurveTo(x - dy * wide * 0.76, y + dx * wide * 0.76,
        x + dx * length * 0.74 - dy * wide * 0.38, y + dy * length * 0.74 + dx * wide * 0.38);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function shadePrint(pixels: Uint8ClampedArray, luma: Uint8Array, output: Uint8ClampedArray): void {
  for (let y = 0, i = 0; y < SAMPLE_H; y++) {
    for (let x = 0; x < SAMPLE_W; x++, i++) {
      const p = i * 4;
      const light = shadowLift[luma[i]];
      const warm = pixels[p] - pixels[p + 2];
      const hue = warm > 4 || pixels[p] - pixels[p + 1] > 11
        ? (light < 139 ? FADED_RED : MUSTARD) : TEAL;
      const stock = lookUnit((light - 86) / 169);
      const shadow = lookSmooth((106 - light) / 109) * 0.77;
      const left = luma[x > 1 ? i - 2 : i];
      const right = luma[x + 2 < SAMPLE_W ? i + 2 : i];
      const up = luma[y > 1 ? i - SAMPLE_W * 2 : i];
      const down = luma[y + 2 < SAMPLE_H ? i + SAMPLE_W * 2 : i];
      const contour = lookSmooth((Math.max(Math.abs(left - right), Math.abs(up - down)) - 18) / 51) * 0.81;

      // A rotated dot screen puts colored ink in the middle tones and leaves the paper visible in highlights.
      const screenX = (x * 0.966 + y * 0.259) / 4.8;
      const screenY = (y * 0.966 - x * 0.259) / 4.8;
      const dotX = screenX - Math.floor(screenX) - 0.5;
      const dotY = screenY - Math.floor(screenY) - 0.5;
      const dotRadius = 0.19 + lookUnit((179 - light) / 150) * 0.23;
      const dot = lookSmooth((dotRadius ** 2 - dotX ** 2 - dotY ** 2) / 0.061) * (1 - stock * 0.88);
      const paperGrain = (lookNoise(i + 640583) - 0.5) * 10;
      const age = 3 * Math.sin(x * 0.036) * Math.sin(y * 0.014) + paperGrain;
      for (let c = 0; c < 3; c++) {
        const printed = pigmentMix(hue[c], PAPER[c], stock * 0.84 + 0.16);
        const halfTone = pigmentMix(printed, pigmentMix(hue[c], PRINT_INK[c], 0.58), dot * 0.64);
        output[p + c] = pigmentMix(halfTone, PRINT_INK[c], Math.max(shadow, contour)) + age;
      }
      output[p + 3] = 255;
    }
  }
}

function drawMangaRays(ctx: CanvasRenderingContext2D, x: number, y: number, elapsed: number, strength: number, accent: boolean): void {
  const count = accent ? 46 : 88;
  const pulse = Math.exp(-elapsed * 4.2);
  ctx.save();
  ctx.globalAlpha = strength * (0.47 + pulse * 0.44);
  ctx.strokeStyle = '#fff';
  ctx.fillStyle = '#131313';
  ctx.lineWidth = 1.45;
  ctx.beginPath();
  for (let index = 0; index < count; index++) {
    const skew = lookNoise(index + 3029);
    const angle = (index + skew * 0.78) * Math.PI * 2 / count;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const edgeX = ((dx >= 0 ? LOOK_WIDTH : 0) - x) / dx;
    const edgeY = ((dy >= 0 ? LOOK_HEIGHT : 0) - y) / dy;
    const edge = Math.min(Math.abs(edgeX), Math.abs(edgeY));
    const tip = Math.max(156 + skew * 74, edge * (0.24 + lookNoise(index + 6243) * 0.47));
    if (edge <= tip) continue;
    const length = edge + 13;
    const weight = (0.46 + lookNoise(index + 143) ** 2 * 5.8) * (accent ? 0.72 : 1);
    ctx.moveTo(x + dx * tip, y + dy * tip);
    ctx.lineTo(x + dx * length - dy * weight, y + dy * length + dx * weight);
    ctx.lineTo(x + dx * length + dy * weight * 0.3, y + dy * length - dx * weight * 0.3);
    ctx.closePath();
  }
  ctx.stroke();
  ctx.fill();

  const spikes = accent ? 9 : 13;
  const inner = (accent ? 23 : 35) + 26 * (1 - pulse);
  const outer = inner + (accent ? 35 : 71);
  ctx.globalAlpha = strength * (0.19 + pulse * 0.79);
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  for (let index = 0; index < spikes * 2; index++) {
    const angle = -0.39 + (index + lookNoise(index + 781) * 0.44) * Math.PI / spikes;
    const radius = index % 2 ? inner : pigmentMix(inner, outer, 0.58 + 0.42 * lookNoise(index + 129));
    ctx.lineTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius * 0.88);
  }
  ctx.closePath();
  ctx.strokeStyle = '#101010';
  ctx.lineWidth = accent ? 4 : 7;
  ctx.stroke();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = accent ? 1.8 : 3.6;
  ctx.stroke();
  ctx.restore();
}

export function drawIllustratedLook(
  ctx: CanvasRenderingContext2D, layer: IllustrationLayer, style: IllustratedLook,
  source: CanvasImageSource, frozen: boolean, x: number, y: number, elapsed: number, strength: number, accent: boolean,
): void {
  const cached = layer.still;
  if (!frozen || cached?.source !== source || cached.style !== style || cached.x !== x || cached.y !== y) {
    drawIllustrationPlate(layer, source, style, x, y);
    layer.still = frozen ? { source, style, x, y } : undefined;
  }
  ctx.save();
  ctx.globalAlpha = strength;
  ctx.drawImage(layer.plate.canvas, 0, 0, LOOK_WIDTH, LOOK_HEIGHT);
  ctx.restore();
  if (style === 'manga_impact') drawMangaRays(ctx, x, y, elapsed, strength, accent);
}

export function drawIllustratedCaption(
  ctx: CanvasRenderingContext2D, config: VariantRenderConfig, top: boolean, elapsed: number, strength: number,
): void {
  const copy = config.sfxText.trim();
  if (!copy || elapsed <= 0.04) return;
  ctx.save();
  ctx.font = `800 54px ${config.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 6;
  ctx.globalAlpha = lookSmooth((elapsed - 0.04) / 0.24) * strength;
  ctx.strokeStyle = config.stylePreset === 'manga_impact' ? '#131313' : '#342822';
  ctx.fillStyle = config.stylePreset === 'manga_impact' ? '#ffffff' : '#fff1d3';
  const y = top ? LOOK_HEIGHT * 0.186 : LOOK_HEIGHT * 0.722;
  ctx.strokeText(copy, LOOK_WIDTH * 0.45, y, LOOK_WIDTH * 0.69);
  ctx.fillText(copy, LOOK_WIDTH * 0.45, y, LOOK_WIDTH * 0.69);
  ctx.restore();
}
