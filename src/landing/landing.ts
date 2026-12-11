import './landing.css';
import { CARDS, cardSVG } from './cardArt';

/* ---------- math ---------- */

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const range = (v: number, a: number, b: number) => clamp((v - a) / (b - a));
const eOut = (t: number) => 1 - (1 - t) ** 3;
const eInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const backOut = (t: number, s = 1.15) => {
  const u = t - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
};
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = (t: number) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bx(mid) < x) lo = mid;
      else hi = mid;
    }
    return by((lo + hi) / 2);
  };
}
const eGlide = cubicBezier(0.25, 0.75, 0.2, 1);
/** Frame-rate independent chase factor. */
const chase = (w: number, dt: number) => 1 - (1 - w) ** (dt / 16.67);
const D2R = Math.PI / 180;

/* ---------- pixel icons ---------- */

const PIX: Record<string, string> = {
  k: '#121316', p: '#EFA27A', b: '#BAE0F5', w: '#FFFFFF', r: '#F5C2C7', m: '#B8EBD0', g: '#F2C46D', l: '#E2D4F8',
};
const ICONS: string[][] = [
  // ball
  ['..kkkkk..', '.kppkppk.', 'kpppkpppk', 'kkppkppkk', 'kpkkkkkpk', 'kkppkppkk', 'kpppkpppk', '.kppkppk.', '..kkkkk..'],
  // bolt
  ['.....kkk.', '....kggk.', '...kggk..', '..kggkkk.', '.kgggggk.', '.kkkggk..', '...kgk...', '..kgk....', '..kk.....'],
  // sneaker
  ['.........', '.kkk.....', '.kwwk....', '.kwbbk...', '.kwwwbkk.', 'kwwwwwwwk', 'kbbbbbbbk', '.kkkkkkk.', '.........'],
  // skateboard
  ['.........', '.........', 'k.......k', 'kmmmmmmmk', '.kkkkkkk.', '..k...k..', '.kwk.kwk.', '..k...k..', '.........'],
  // film frame
  ['kkkkkkkkk', 'kwkwkwkwk', 'kkkkkkkkk', 'klllllllk', 'kllwwlllk', 'klllllllk', 'kkkkkkkkk', 'kwkwkwkwk', 'kkkkkkkkk'],
  // reticle
  ['....k....', '..kkkkk..', '.k..k..k.', '.k.....k.', 'kkk.r.kkk', '.k.....k.', '.k..k..k.', '..kkkkk..', '....k....'],
  // impact burst
  ['k...k...k', '.k.kgk.k.', '..kgggk..', '.kgggggk.', 'kgggwgggk', '.kgggggk.', '..kgggk..', '.k.kgk.k.', 'k...k...k'],
];
function pixelSVG(rows: string[]) {
  let body = '';
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== '.') body += `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${PIX[c]}"/>`;
  }));
  return `<svg viewBox="0 0 9 9" shape-rendering="crispEdges" aria-hidden="true">${body}</svg>`;
}

const ARROW = '<svg class="ln-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>';
const LOGO = '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M29 7H13a6 6 0 0 0-6 6v22a6 6 0 0 0 6 6h22a6 6 0 0 0 6-6V20" stroke="currentColor" stroke-width="4.2" stroke-linecap="round"/><path d="M16 32l9-9" stroke="currentColor" stroke-width="4.2" stroke-linecap="round"/><circle cx="37.5" cy="10.5" r="6.5" fill="currentColor"/></svg>';
const BALL = '<svg viewBox="-52 -52 104 104" aria-hidden="true"><g stroke="#121316" stroke-width="5" stroke-linecap="round"><circle r="48" fill="#EFA27A"/><path fill="none" d="M-48 0H48M0-48V48M-34.6-33Q-5.8 0-34.6 33M34.6-33Q5.8 0 34.6 33"/></g></svg>';

/* ---------- manifesto objects ---------- */

const OBJ: Record<string, string> = {
  ball: BALL,
  bolt: '<svg viewBox="0 0 64 96" aria-hidden="true"><path d="M40 4 8 54h22l-8 38 36-54H34z" fill="#F2C46D" stroke="#F5F5F7" stroke-width="4" stroke-linejoin="round"/></svg>',
  film: '<svg viewBox="0 0 120 84" aria-hidden="true"><rect x="2" y="2" width="116" height="80" rx="8" fill="#E2D4F8"/><g fill="#121316">' +
    [0, 1, 2, 3, 4, 5].map((i) => `<rect x="${10 + i * 18}" y="8" width="10" height="8" rx="2"/><rect x="${10 + i * 18}" y="68" width="10" height="8" rx="2"/>`).join('') +
    '</g><rect x="14" y="22" width="92" height="40" rx="4" fill="#121316"/><circle cx="60" cy="42" r="11" fill="#EFA27A"/><path d="M30 42h12M78 42h12" stroke="#F5F5F7" stroke-width="3" stroke-linecap="round"/></svg>',
  burst: '<svg viewBox="-50 -50 100 100" aria-hidden="true"><polygon fill="#F5C2C7" points="0,-48 10,-18 40,-30 22,-4 46,14 16,16 18,46 0,24 -18,46 -16,16 -46,14 -22,-4 -40,-30 -10,-18"/></svg>',
  reticle: '<svg viewBox="-50 -50 100 100" fill="none" stroke="#BAE0F5" stroke-width="6" stroke-linecap="round" aria-hidden="true"><circle r="30"/><path d="M0-46v24M0 22v24M-46 0h24M22 0h24"/><circle r="7" fill="#BAE0F5" stroke="none"/></svg>',
  sparkle: '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="#F4E3D3" d="M10 0c.8 5.6 3.6 8.6 10 10-6.4 1.4-9.2 4.4-10 10-.8-5.6-3.6-8.6-10-10 6.4-1.4 9.2-4.4 10-10z"/></svg>',
};

type Item =
  | { t: 'w'; s: string; grey?: boolean }
  | { t: 'label'; s: string; c: string; rot: number; small?: boolean; dot?: boolean }
  | { t: 'obj'; k: string; size: number; rot: number }
  | { t: 'stack'; a: { s: string; c: string; rot: number }; b: { s: string; c: string; rot: number } }
  | { t: 'intro' }
  | { t: 'cta' }
  | { t: 'gap' };

const words = (s: string, grey = false): Item[] => s.split(' ').map((w) => ({ t: 'w', s: w, grey }));
const MANIFESTO: Item[] = [
  { t: 'intro' },
  { t: 'obj', k: 'ball', size: 1.25, rot: -12 },
  ...words('Finding'),
  { t: 'stack', a: { s: 'impact', c: '#F6D5B0', rot: -8 }, b: { s: 'peak at 00:02.4', c: '#E2D4F8', rot: 6 } },
  ...words('the', true), ...words('one frame'), ...words('that', true), ...words('hits.'),
  { t: 'obj', k: 'sparkle', size: 0.34, rot: 0 },
  { t: 'obj', k: 'burst', size: 0.8, rot: 8 },
  ...words('Every clip'), ...words('– has', true), ...words('one.'),
  { t: 'label', s: 'freeze', c: '#F5C2C7', rot: -8 },
  { t: 'obj', k: 'bolt', size: 1.05, rot: 10 },
  { t: 'obj', k: 'ball', size: 0.5, rot: 20 },
  { t: 'obj', k: 'sparkle', size: 0.34, rot: 0 },
  { t: 'label', s: '0.8s hold', c: '#E2D4F8', rot: 3 },
  ...words('We hold it,'), ...words('ink', true), ...words('it'),
  { t: 'label', s: '5 looks', c: '#B8EBD0', rot: -5 },
  { t: 'obj', k: 'film', size: 1.15, rot: -8 },
  ...words('and hand', true), ...words('you five cuts'),
  { t: 'label', s: 'A – E', c: '#BAE0F5', rot: -10 },
  { t: 'obj', k: 'reticle', size: 0.9, rot: 0 },
  ...words('for the', true), ...words('room'), ...words('to', true), ...words('vote on.'),
  { t: 'cta' },
  { t: 'gap' },
];

/* ---------- build ---------- */

const TITLE = 'Break the Frame';
const PROCESS_1: [string, boolean][] = [['From', true], ['raw', false], ['clip', false], ['§chip', false], ['to', true], ['the', false], ['hit', false]];
const PROCESS_2: [string, boolean][] = [['frozen', false], ['at', true], ['the', false], ['impact', false], ['peak', false]];

function wordSpans(list: [string, boolean][], chip: string) {
  return list.map(([w, grey]) => w === '§chip'
    ? `<span class="ln-w ln-chip" aria-hidden="true">${chip}</span>`
    : `<span class="ln-w${grey ? ' is-grey' : ''}">${w}</span>`).join(' ');
}

function skyWords(list: [string, boolean][]) {
  return list.map(([w, grey]) => `<span class="ln-sw${grey ? ' is-grey' : ''}">${w}</span>`).join(' ');
}

function charSpans(s: string) {
  return [...s].map((c) => `<span class="ln-mc">${c}</span>`).join('');
}

function labelHTML(s: string, c: string, rot: number, small = false, dot = false, extra = '') {
  return `<span class="ln-label${small ? ' is-small' : ''}" style="--bg:${c};--rot:${rot}deg${extra}">${s}${dot ? '<i class="ln-dot"></i>' : ''}</span>`;
}

function manifestoHTML() {
  return MANIFESTO.map((it) => {
    switch (it.t) {
      case 'w':
        return `<span class="ln-mi ln-mw${it.grey ? ' is-grey' : ''}" data-k="w">${charSpans(it.s)}</span>`;
      case 'label':
        return `<span class="ln-mi ln-pop" data-k="p" data-rot="${it.rot}">${labelHTML(it.s, it.c, 0, it.small, it.dot)}</span>`;
      case 'obj':
        return `<span class="ln-mi ln-pop ln-obj" data-k="p" data-rot="${it.rot}" style="width:${it.size}em">${OBJ[it.k]}</span>`;
      case 'stack':
        return `<span class="ln-mi ln-pop ln-stack" data-k="p" data-rot="0">${labelHTML(it.a.s, it.a.c, it.a.rot, false, true)}${labelHTML(it.b.s, it.b.c, it.b.rot, true)}</span>`;
      case 'intro':
        return `<span class="ln-mi ln-intro" data-k="w">` +
          `<span class="ln-intro-row"><span class="ln-mw is-grey">${charSpans('Built for')}</span> <span class="ln-mw">${charSpans('motion')}</span></span>` +
          `<span class="ln-intro-row"><span class="ln-mw">${charSpans('that lands')}</span> <span class="ln-mw is-grey">${charSpans('hard.')}</span></span>` +
          `<span class="ln-intro-tag" style="top:-.95em;left:0">${labelHTML('made for creators', '#F6D5B0', -6, true)}</span>` +
          `<span class="ln-intro-tag" style="top:-1.1em;left:3.4em">${labelHTML('phone to laptop', '#F5C2C7', -4, true)}</span>` +
          `<span class="ln-intro-tag" style="bottom:-1em;left:.6em">${labelHTML('foley on', '#BAE0F5', 4, true)}</span>` +
          '</span>';
      case 'cta':
        return `<a class="ln-mi ln-pop ln-cta" data-k="p" data-rot="-3" href="/studio">Open the Studio ${ARROW}</a>`;
      case 'gap':
        return '<span class="ln-mi ln-gap" aria-hidden="true"></span>';
    }
  }).join('');
}

function buildDOM(root: HTMLElement) {
  root.innerHTML = `
<nav class="ln-nav" aria-label="Main">
  <a class="ln-logo" href="#top" data-go="home" aria-label="BREAKFRAME home">${LOGO}</a>
  <div class="ln-links">
    <a href="#top" data-go="home" class="is-current">Home</a>
    <a href="#looks" data-go="looks">Looks</a>
    <a href="#how" data-go="how">How it works</a>
    <a href="#capture" data-go="capture">Capture</a>
    <a href="#vote" data-go="vote">Vote</a>
  </div>
  <a class="ln-btn ln-nav-btn" href="/studio"><span>Open Studio</span>${ARROW}</a>
</nav>
<section id="story" class="ln-story">
  <header class="ln-hero">
    <h1 class="ln-title" aria-label="${TITLE}"><span class="ln-row" aria-hidden="true"></span></h1>
    <div class="ln-ball" aria-hidden="true">${BALL}</div>
  </header>
  <div class="ln-stage">
    <div class="ln-stage-a">
      <div class="ln-process">
        <h2 class="ln-ph"><span class="ln-pl">${wordSpans(PROCESS_1, cardSVG(6))}</span><span class="ln-pl">${wordSpans(PROCESS_2, '')}</span></h2>
        <p class="ln-psub">Drop a clip. BREAKFRAME finds the impact peak, holds it, and inks it in five looks.</p>
        <a class="ln-btn ln-pbtn" href="/studio"><span>Open the Studio</span>${ARROW}</a>
      </div>
      <div class="ln-cards">${CARDS.map((_, i) => `<div class="ln-card">${cardSVG(i)}</div>`).join('')}</div>
    </div>
    <div class="ln-sky" aria-label="Phone capture">
      <div class="ln-plate"></div>
      <div class="ln-phone-wrap"><div class="ln-phone"><div class="ln-screen"><canvas></canvas></div><i class="ln-island"></i></div></div>
      <p class="ln-skyw ln-tl">${skyWords([['Not', true], ['just', true], ['highlights', false]])}</p>
      <p class="ln-skyw ln-br">${skyWords([['One', false], ['frame', false], ['that', true], ['hits', false]])}</p>
    </div>
    <div class="ln-black"></div>
  </div>
</section>
<section id="manifesto" class="ln-mani" aria-label="Manifesto">
  <div class="ln-mstage"><p class="ln-track">${manifestoHTML()}</p></div>
</section>
<footer class="ln-foot"><span>BREAKFRAME</span><a href="/studio">Open the Studio</a><span>© 2026</span></footer>`;
}

/* ---------- phone screen: a live capture that freezes at its peak ---------- */

function drawScreen(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, still: boolean) {
  const T = 3.4;
  const t = still ? 1.25 : time % T;
  // ball flight 0 → 1.05s, freeze 1.05 → 1.85s, release 1.85 → 2.6s, rest
  const freeze = t >= 1.05 && t < 1.85;
  const flightT = t < 1.05 ? t : freeze ? 1.05 : 1.05 + (t - 1.85);
  const u = flightT / 1.6;
  const sx = w * 0.14;
  const sy = h * 0.78;
  const ex = w * 0.79;
  const ey = h * 0.37;
  const arcAt = (v: number) => {
    const a = Math.min(v, 1);
    return [lerp(sx, ex, a), lerp(sy, ey, a) - Math.sin(a * Math.PI) * h * 0.3 + Math.max(0, v - 1) * h * 1.3];
  };
  const [bx, by] = arcAt(u);
  const br = w * 0.075;
  const k = '#121316';

  ctx.save();
  ctx.fillStyle = freeze ? '#F7F5F2' : '#23262E';
  ctx.fillRect(0, 0, w, h);

  if (freeze) {
    ctx.save();
    ctx.fillStyle = k;
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const inner = br * 2.6 + (i % 3) * br * 0.5;
      const far = h;
      const d = 0.03;
      ctx.beginPath();
      ctx.moveTo(bx + Math.cos(a) * inner, by + Math.sin(a) * inner);
      ctx.lineTo(bx + Math.cos(a - d) * far, by + Math.sin(a - d) * far);
      ctx.lineTo(bx + Math.cos(a + d) * far, by + Math.sin(a + d) * far);
      ctx.fill();
    }
    ctx.restore();
  }

  // court floor and hoop
  ctx.strokeStyle = freeze ? k : '#3A3F4C';
  ctx.lineWidth = w * 0.012;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.86);
  ctx.lineTo(w, h * 0.86);
  ctx.stroke();
  ctx.fillStyle = freeze ? '#FFFFFF' : '#3A3F4C';
  ctx.fillRect(w * 0.9, h * 0.22, w * 0.04, h * 0.22);
  ctx.strokeStyle = freeze ? k : '#F5C2C7';
  ctx.lineWidth = w * 0.016;
  ctx.beginPath();
  ctx.moveTo(w * 0.68, h * 0.4);
  ctx.lineTo(w * 0.9, h * 0.4);
  ctx.stroke();

  // trail
  if (!freeze) {
    for (let i = 1; i <= 3; i++) {
      const [tx, ty] = arcAt(Math.max(0, u - i * 0.05));
      ctx.fillStyle = `rgba(239,162,122,${0.18 / i})`;
      ctx.beginPath();
      ctx.arc(tx, ty, br, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // ball
  if (by < h * 0.86 - br) {
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(u * 9);
    ctx.fillStyle = freeze ? '#FFFFFF' : '#EFA27A';
    ctx.strokeStyle = k;
    ctx.lineWidth = br * 0.16;
    ctx.beginPath();
    ctx.arc(0, 0, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-br, 0);
    ctx.lineTo(br, 0);
    ctx.moveTo(0, -br);
    ctx.lineTo(0, br);
    ctx.stroke();
    ctx.restore();
  }

  if (freeze) {
    const ft = (t - 1.05) / 0.8;
    const pop = backOut(clamp(ft / 0.25), 1.6);
    ctx.save();
    ctx.translate(w * 0.42, h * 0.22);
    ctx.rotate(-0.14);
    ctx.scale(pop, pop);
    ctx.font = `italic 900 ${w * 0.2}px -apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = w * 0.03;
    ctx.strokeStyle = k;
    ctx.strokeText('SWISH', 0, 0);
    ctx.fillStyle = '#F5C2C7';
    ctx.fillText('SWISH', 0, 0);
    ctx.restore();
    // impact peak chip
    ctx.fillStyle = k;
    const cw = w * 0.5;
    const ch = w * 0.085;
    ctx.beginPath();
    ctx.roundRect(w / 2 - cw / 2, h * 0.64, cw, ch, ch / 2);
    ctx.fill();
    ctx.fillStyle = '#F5F5F7';
    ctx.font = `600 ${w * 0.044}px ui-monospace, 'SF Mono', Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('IMPACT PEAK', w / 2, h * 0.64 + ch / 2 + 1);
  }

  // capture UI
  const ui = freeze ? k : '#F5F5F7';
  ctx.strokeStyle = ui;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = w * 0.01;
  const m = w * 0.08;
  const L = w * 0.08;
  const top = h * 0.1;
  const bot = h * 0.8;
  ctx.beginPath();
  ctx.moveTo(m, top + L); ctx.lineTo(m, top); ctx.lineTo(m + L, top);
  ctx.moveTo(w - m - L, top); ctx.lineTo(w - m, top); ctx.lineTo(w - m, top + L);
  ctx.moveTo(m, bot - L); ctx.lineTo(m, bot); ctx.lineTo(m + L, bot);
  ctx.moveTo(w - m - L, bot); ctx.lineTo(w - m, bot); ctx.lineTo(w - m, bot - L);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#E5484D';
  ctx.beginPath();
  ctx.arc(w * 0.32, h * 0.065, w * 0.018, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ui;
  ctx.font = `600 ${w * 0.042}px ui-monospace, 'SF Mono', Menlo, monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const secs = still ? 2.4 : 1.3 + (t < 1.05 ? t : freeze ? 1.05 : t - 0.8);
  ctx.fillText(`REC 00:0${secs.toFixed(1)}`, w * 0.36, h * 0.066);
  // shutter
  ctx.strokeStyle = ui;
  ctx.lineWidth = w * 0.014;
  ctx.beginPath();
  ctx.arc(w / 2, h * 0.92, w * 0.07, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#E5484D';
  ctx.beginPath();
  ctx.roundRect(w / 2 - w * 0.03, h * 0.92 - w * 0.03, w * 0.06, w * 0.06, w * 0.012);
  ctx.fill();
  ctx.restore();
}

/* ---------- mount ---------- */

type Pose = [number, number, number, number, number];

export function mountLanding(root: HTMLElement) {
  document.documentElement.classList.add('bf-landing');
  document.title = 'BREAKFRAME — Break the Frame';
  buildDOM(root);

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const smooth = !reduced && matchMedia('(pointer: fine)').matches;
  if (reduced) document.documentElement.classList.add('ln-rm');

  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector(s) as unknown as T;
  const $$ = <T extends Element = HTMLElement>(s: string) => [...root.querySelectorAll(s)] as unknown as T[];

  const nav = $('.ln-nav');
  const logo = $('.ln-logo');
  const links = $$('.ln-links a');
  const navBtn = $('.ln-nav-btn');
  const story = $('#story');
  const hero = $('.ln-hero');
  const title = $('.ln-title');
  const row = $('.ln-row');
  const ballEl = $('.ln-ball');
  const process = $('.ln-process');
  const pWords = $$('.ln-ph .ln-w');
  const pSub = $('.ln-psub');
  const pBtn = $('.ln-pbtn');
  const cardsLayer = $('.ln-cards');
  const cards = $$('.ln-card');
  const sky = $('.ln-sky');
  const plate = $('.ln-plate');
  const phoneWrap = $('.ln-phone-wrap');
  const phone = $('.ln-phone');
  const screen = $('.ln-screen');
  const canvas = $<HTMLCanvasElement>('.ln-screen canvas');
  const ctx = canvas.getContext('2d')!;
  const skyWordEls = $$('.ln-sw');
  const black = $('.ln-black');
  const mani = $('#manifesto');
  const track = $('.ln-track');
  const mItems = $$('.ln-mi');

  /* hero row: letters + icons */
  const chars = [...TITLE];
  const charEls = chars.map((c) => {
    const s = document.createElement('span');
    s.className = 'ln-ch';
    s.textContent = c === ' ' ? ' ' : c;
    row.appendChild(s);
    return s;
  });
  const iconEls = ICONS.map((rows) => {
    const s = document.createElement('span');
    s.className = 'ln-ic';
    s.innerHTML = pixelSVG(rows);
    row.appendChild(s);
    return s;
  });
  const letterTotal = chars.filter((c) => c !== ' ').length;
  const lettersLeftAfter = (k: number) => chars.slice(k).filter((c) => c !== ' ').length;
  const iconsAt = (k: number) => Math.ceil((7 * lettersLeftAfter(k)) / letterTotal);

  /* metrics */
  let W = 0, H = 0, mobile = false, n = 1, hfs = 0, ic = 0, cw = 0, navH = 0;
  let charW: number[] = [];
  let storyTop = 0, storyH = 0, maniTop = 0, maniH = 0, trackW = 0;
  let itemLeft: number[] = [];

  function measure() {
    W = innerWidth;
    H = innerHeight;
    mobile = W < 820 && W < H * 1.1;
    const u = Math.min(W / 1440, H / 800);
    n = mobile ? Math.min(1, W / 560) : clamp(W / 1440, 0.62, 1.25);
    hfs = mobile ? Math.min(W * 0.12, H * 0.09) : Math.min(W * 0.074, H * 0.135);
    ic = hfs * 0.62;
    const pfs = mobile ? Math.min(W * 0.076, 40) : Math.min(W * 0.0335, H * 0.062);
    const sfs = mobile ? Math.min(W * 0.09, 44) : Math.min(W * 0.042, H * 0.078);
    const mfs = mobile ? Math.min(W * 0.11, H * 0.075) : Math.min(W * 0.05, H * 0.1);
    const phw = mobile ? Math.min(W * 0.4, H * 0.22) : Math.min(W * 0.14, H * 0.23);
    cw = mobile ? Math.min(W * 0.3, H * 0.2) : Math.min(W / 1440, H / 780) * 218;
    navH = 86 * n;
    const rs = document.documentElement.style;
    rs.setProperty('--u', `${u}px`);
    rs.setProperty('--n', `${n}px`);
    rs.setProperty('--hfs', `${hfs}px`);
    rs.setProperty('--ic', `${ic}px`);
    rs.setProperty('--pfs', `${pfs}px`);
    rs.setProperty('--sfs', `${sfs}px`);
    rs.setProperty('--mfs', `${mfs}px`);
    rs.setProperty('--phw', `${phw}px`);
    cardsLayer.style.setProperty('--cw', String(cw));
    charW = charEls.map((e) => e.getBoundingClientRect().width);
    storyTop = story.offsetTop;
    storyH = story.offsetHeight;
    maniTop = mani.offsetTop;
    maniH = mani.offsetHeight;
    trackW = track.scrollWidth;
    itemLeft = mItems.map((e) => e.offsetLeft);
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(screen.clientWidth * dpr);
    canvas.height = Math.round(screen.clientHeight * dpr);
  }

  /* hero layout for a morph step k (k chars shown) */
  function layout(k: number) {
    const gap = ic * 0.2;
    const nI = k <= 0 ? 7 : iconsAt(k);
    let lw = 0;
    for (let i = 0; i < k; i++) lw += charW[i];
    const iw = nI > 0 ? nI * ic + (nI - 1) * gap : 0;
    const mid = k > 0 && nI > 0 ? gap * 1.6 : 0;
    const left = -(lw + mid + iw) / 2;
    const cx: number[] = [];
    let x = left;
    for (let i = 0; i < chars.length; i++) {
      cx.push(x);
      if (i < k) x += charW[i];
    }
    const ix: number[] = new Array(7).fill(NaN);
    let xi = left + lw + mid;
    for (let j = 7 - nI; j < 7; j++) {
      ix[j] = xi;
      xi += ic + gap;
    }
    return { cx, ix, nI };
  }

  /* card poses */
  const step = (R: number) => 2 * Math.asin((1.05 * cw) / (2 * R));
  function fanPose(i: number): Pose {
    if (i > 5) return [W * 0.5, H * 1.4, 0, 1, 0];
    if (mobile) {
      const R = W * 1.35;
      const th = (i - 2.5) * step(R);
      return [W * 0.5 + R * Math.sin(th), H * 0.86 + R - R * Math.cos(th) + cw * 0.2, th / D2R, 1, 1];
    }
    const R = (1250 * W) / 1440;
    const th = (i - 2.5) * step(R);
    return [W * 0.55 + R * Math.sin(th) - W * 0.02, H * 0.86 + R - R * Math.cos(th), th / D2R, 1, 1];
  }
  const SCATTER_D = [[0.08, 0.46, -20], [0.2, 0.86, -12], [0.8, 0.84, 14], [0.38, 1.04, -8], [0.92, 0.42, 16], [0.62, 1.04, 9]];
  const SCATTER_M = [[0.06, 0.6, -20], [0.45, 0.66, 12], [0.94, 0.6, 16], [0.22, 0.93, -14], [0.72, 0.96, 9], [0.5, 1.3, 0]];
  function scatterPose(i: number): Pose {
    if (i > 5) return [W * 0.5, H * 1.4, 0, 1, 0];
    const s = (mobile ? SCATTER_M : SCATTER_D)[i];
    let y = s[1];
    if (H < 500 && y < 0.1) y += 0.08;
    return [W * s[0], H * y, s[2], 1, 1];
  }
  function pilePose(i: number): Pose {
    return [W * 0.5 + ((i % 3) - 1) * cw * 0.08, H * (mobile ? 0.62 : 0.66) + (((i * 7) % 5) - 2) * cw * 0.04, (i % 2 ? -1 : 1) * (4 + i * 1.3), 1, 1];
  }
  function wheelPose(i: number, rot: number): Pose {
    const R = mobile ? W * 1.2 : (900 * W) / 1440;
    const cy = (mobile ? H * 0.76 : H * 0.82) + R;
    const slot = ((((i + rot) % 12) + 12) % 12) - 5.5;
    const a = slot * step(R);
    const deg = a / D2R;
    const op = 1 - range(Math.abs(deg), 56, 62);
    return [W * 0.5 + R * Math.sin(a), cy - R * Math.cos(a), deg, 1, op];
  }
  const mix = (a: Pose, b: Pose, t: number): Pose => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t), lerp(a[3], b[3], t), lerp(a[4], b[4], t)];

  function targetPose(i: number, p: number): Pose {
    if (p < 0.21) return mix(fanPose(i), scatterPose(i), eInOut(range(p, 0.004, 0.085)));
    if (p < 0.31) {
      const t = eInOut(range(p, 0.21, 0.31));
      const pose = mix(scatterPose(i), pilePose(i), t);
      if (i > 5) pose[4] = range(t, i > 7 ? 0.3 : 0, i > 7 ? 1 : 0.6);
      return pose;
    }
    if (p < 0.41) return mix(pilePose(i), wheelPose(i, 0), eGlide(range(p, 0.31, 0.41)));
    return wheelPose(i, -3 * eInOut(range(p, 0.41, 0.57)));
  }

  /* state */
  const shown: Pose[] = cards.map((_, i) => fanPose(i));
  let sy = scrollY;
  let ty = scrollY;
  let lastWheel = -1e9;
  let lastSet = scrollY;
  let skyP = 0;
  let processStart = -1;
  let skyStart = -1;
  const revealed = new Array(mItems.length).fill(false);
  const revealAt = new Array(mItems.length).fill(0);
  const t0 = performance.now();
  let introDone = reduced;

  /* nav jumps */
  function go(where: string) {
    const span = storyH - H;
    const target = where === 'home' ? 0
      : where === 'looks' ? storyTop + span * 0.2
      : where === 'how' ? storyTop + span * 0.45
      : where === 'capture' ? storyTop + span * 0.74
      : maniTop;
    if (smooth) {
      ty = target;
      lastWheel = performance.now();
    } else scrollTo({ top: target, behavior: reduced ? 'auto' : 'smooth' });
  }
  root.querySelectorAll<HTMLAnchorElement>('[data-go]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    go(a.dataset.go!);
  }));

  if (smooth) {
    addEventListener('wheel', (e) => {
      if (e.ctrlKey) return;
      e.preventDefault();
      const d = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * H : e.deltaY;
      ty = clamp(ty + d * 0.75, 0, document.documentElement.scrollHeight - H);
      lastWheel = performance.now();
    }, { passive: false });
  }

  addEventListener('resize', () => {
    measure();
    if (reduced) staticTitle();
    ty = sy = scrollY;
  });

  /* dev hook: #p=0.45 jumps to a story progress */
  if (import.meta.env.DEV) {
    const m = /^#p=([\d.]+)$/.exec(location.hash);
    if (m) requestAnimationFrame(() => {
      scrollTo(0, storyTop + (storyH - H) * Number(m[1]));
      ty = sy = scrollY;
    });
  }

  let last = performance.now();
  let lastP = -1;

  function frame(now: number) {
    const dt = Math.min(64, now - last);
    last = now;
    const t = reduced ? 99 : (now - t0) / 1000;

    /* scroll smoothing */
    if (smooth) {
      if (Math.abs(scrollY - lastSet) > 2 && now - lastWheel > 250) {
        ty = sy = scrollY;
      } else {
        sy += (ty - sy) * chase(0.06, dt);
        if (Math.abs(ty - sy) < 0.25) sy = ty;
        if (Math.abs(scrollY - sy) >= 0.5) scrollTo(0, sy);
      }
      lastSet = scrollY;
    } else sy = scrollY;

    const p = reduced ? 0.5 : clamp((sy - storyTop) / (storyH - H));

    /* nav intro */
    if (!introDone) {
      logo.style.opacity = String(eOut(range(t, 0.15, 0.35)));
      links.forEach((a, i) => {
        const e = eOut(range(t, 0.2 + i * 0.03, 0.42 + i * 0.03));
        a.style.opacity = String(e);
        a.style.transform = `translateY(${(1 - e) * 6}px)`;
      });
      const b = eOut(range(t, 0.23, 0.42));
      navBtn.style.clipPath = `inset(0 0 0 ${(1 - b) * 100}% round ${12 * n}px)`;
    }

    /* hero headline */
    if (!reduced) {
      const k = clamp((t - 1.9) / 0.22, 0, chars.length);
      const ks = Math.floor(k);
      const f = k - ks;
      const A = layout(ks);
      const B = layout(Math.min(chars.length, ks + 1));
      const g = ks >= chars.length ? 0 : eGlide(f);
      charEls.forEach((el, i) => {
        if (i < ks) {
          el.style.opacity = '1';
          el.style.clipPath = 'none';
          el.style.transform = `translateX(${lerp(A.cx[i], B.cx[i], g)}px)`;
        } else if (i === ks && ks < chars.length) {
          const w = range(f, 0.32, 0.9);
          el.style.opacity = w > 0 ? '1' : '0';
          el.style.clipPath = `inset(-20% ${(1 - w) * 100}% -20% 0)`;
          el.style.transform = `translateX(${B.cx[i]}px)`;
        } else el.style.opacity = '0';
      });
      iconEls.forEach((el, j) => {
        const pop = t - (j === 0 ? 1.27 : 1.27 + 0.03 + (j - 1) * 0.07);
        if (pop < 0) {
          el.style.opacity = '0';
          return;
        }
        const ps = backOut(clamp(pop / 0.32), 1.15);
        const po = clamp(pop / 0.12);
        const inA = !Number.isNaN(A.ix[j]);
        const inB = !Number.isNaN(B.ix[j]);
        if (!inA) {
          el.style.opacity = '0';
          return;
        }
        if (inB || ks >= chars.length) {
          el.style.opacity = String(po);
          el.style.filter = 'none';
          el.style.transform = `translateX(${lerp(A.ix[j], B.ix[j], g)}px) scale(${ps})`;
          return;
        }
        // consumed this step: squash into an ink stroke where the letter lands
        const a1 = range(f, 0, 0.45);
        const a2 = range(f, 0.45, 1);
        const x = lerp(A.ix[j], B.cx[ks] + (charW[ks] - ic) / 2, eGlide(f));
        el.style.opacity = String(1 - a2);
        el.style.filter = `brightness(${1 - a1})`;
        el.style.transform = `translateX(${x}px) rotate(${-28 * a1 - 62 * a2}deg) scale(${lerp(1, 1.25, a1)}, ${lerp(1, 0.16, a1)})`;
      });
      if (t > 5.4) introDone = true;
    }

    /* paper-ball flight */
    if (!reduced && t < 1.4) {
      const L0 = layout(0);
      const slotX = W / 2 + L0.ix[0] + ic / 2;
      const slotY = H * 0.41;
      const P: [number, number, number][] = [
        [0.2, -0.46, -0.3], [0.33, -0.4, -0.16], [0.44, -0.3, 0.12], [0.52, -0.24, 0.3], [0.64, -0.17, 0.05],
        [0.78, -0.1, -0.09], [0.94, -0.04, -0.07], [1.1, -0.012, -0.03], [1.27, 0, 0], [1.4, 0, 0],
      ];
      const tt = clamp(t, 0.33, 1.27);
      let i = 1;
      while (i < P.length - 2 && P[i + 1][0] < tt) i++;
      const u = (tt - P[i][0]) / (P[i + 1][0] - P[i][0]);
      const cr = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
      const x = slotX + W * cr(P[i - 1][1], P[i][1], P[i + 1][1], P[i + 2][1]);
      const y = slotY + H * cr(P[i - 1][2], P[i][2], P[i + 1][2], P[i + 2][2]);
      const spin = ((x - (slotX - W * 0.4)) / (ic * 0.5)) / D2R;
      const sq = Math.max(0, 1 - Math.abs(t - 0.52) / 0.05);
      const end = range(t, 1.27, 1.33);
      const sc = lerp(1, 0.6, end);
      ballEl.style.opacity = t < 0.33 ? '0' : String(1 - end);
      ballEl.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${sc * (1 + sq * 0.16)}, ${sc * (1 - sq * 0.24)}) rotate(${spin}deg)`;
    } else ballEl.style.opacity = '0';

    /* hero fade on scroll */
    if (!reduced) {
      const top = H * 0.41 - (sy - storyTop);
      title.style.opacity = String(range(top, navH + 0.55 * hfs, navH + 1.9 * hfs));
    }

    /* cards */
    let settled = true;
    const intro = !reduced && t < 1.6;
    const order = [5, 2, 0, 1, 3, 4];
    const starts = [0.53, 0.6, 0.63, 0.7, 0.8, 0.86];
    cards.forEach((el, i) => {
      let tp = targetPose(i, p);
      if (intro && i <= 5) {
        const e = backOut(range(t, starts[order.indexOf(i)], starts[order.indexOf(i)] + 0.7));
        tp = [tp[0], lerp(H + cw * 1.2, tp[1], e), tp[2] + 8 * (1 - e), tp[3], tp[4]];
      }
      const s = shown[i];
      if (reduced || p < 0.002 || intro) for (let c = 0; c < 5; c++) s[c] = tp[c];
      else {
        const kk = chase(0.055 + (i % 4) * 0.008, dt);
        for (let c = 0; c < 5; c++) s[c] += (tp[c] - s[c]) * kk;
      }
      if (Math.abs(tp[0] - s[0]) > 3 || Math.abs(tp[1] - s[1]) > 3 || Math.abs(tp[2] - s[2]) > 1) settled = false;
      el.style.transform = `translate(${s[0]}px, ${s[1]}px) rotate(${s[2]}deg) scale(${s[3]})`;
      el.style.opacity = String(clamp(s[4]));
      el.style.visibility = s[4] < 0.01 ? 'hidden' : 'visible';
    });

    /* process block */
    if (reduced) {
      process.style.opacity = '1';
    } else {
      const skyFade = 1 - range(skyP, 0, 0.2);
      process.style.opacity = String(range(p, 0.05, 0.075) * skyFade);
      process.style.visibility = p < 0.05 || skyFade <= 0 ? 'hidden' : 'visible';
      if (p < 0.05) processStart = -1;
      else if (p > 0.078 && processStart < 0) processStart = now;
      const pt = processStart < 0 ? -1 : (now - processStart) / 1000;
      pWords.forEach((w, i) => {
        const e = eOut(range(pt, i * 0.11, i * 0.11 + 0.55));
        w.style.opacity = String(e);
        w.style.transform = `translateY(${(1 - e) * 0.35}em)`;
        w.style.filter = e >= 1 ? 'none' : `blur(${(1 - e) * 6}px)`;
      });
      const es = eOut(range(pt, 0.7, 1.2));
      pSub.style.opacity = String(es);
      pSub.style.transform = `translateY(${(1 - es) * 8}px)`;
      const eb = eOut(range(pt, 0.85, 1.35));
      pBtn.style.opacity = String(eb);
      pBtn.style.transform = `translateY(${(1 - eb) * 8}px)`;
    }

    /* sky panel, gated on the card marquee */
    if (reduced) skyP = 1;
    else {
      const allowed = p >= 0.57 && settled;
      const target = allowed ? range(p, 0.62, 0.74) : 0;
      skyP += (target - skyP) * chase(0.09, dt);
      if (Math.abs(target - skyP) < 0.0005) skyP = target;
    }
    const es = eInOut(skyP);
    if (!reduced) {
      sky.style.visibility = skyP > 0.001 ? 'visible' : 'hidden';
      const wW = mobile ? 0.42 : 0.17;
      const wH = mobile ? 0.16 : 0.2;
      const lift = mobile ? 0.06 : 0.12;
      const top0 = (0.5 - lift - wH / 2) * H;
      const bot0 = H - (0.5 - lift + wH / 2) * H;
      const side0 = ((1 - wW) / 2) * W;
      sky.style.clipPath = `inset(${(1 - es) * top0}px ${(1 - es) * side0}px ${(1 - es) * bot0}px ${(1 - es) * side0}px round ${(1 - es) * 14}px)`;
      plate.style.transform = `scale(${lerp(1.18, 1, es)})`;
    }
    const yaw = reduced ? 0 : lerp(-10, 10, eInOut(range(p, 0.74, 0.88)));
    const bob = reduced ? 0 : Math.sin(t * 1.6) * 6 * n;
    const gate = range(skyP, 0.9, 1);
    const q = reduced ? 0 : range(p, 0.88, 0.97) ** 1.6 * gate;
    phoneWrap.style.transform = `translate(-50%, -50%) translateY(${bob}px) scale(${reduced ? 1 : lerp(0.5, 1, es)})`;
    phone.style.transform = `perspective(900px) rotateY(${yaw}deg) scale(${1 + q * q * 28})`;
    black.style.opacity = String(range(q, 0.45, 0.85));
    canvas.style.opacity = String(1 - range(q, 0.08, 0.38));

    if (!reduced) {
      if (skyP < 0.5) skyStart = -1;
      else if (skyP > 0.98 && skyStart < 0) skyStart = now;
    }
    const st = reduced ? 99 : skyStart < 0 ? -1 : (now - skyStart) / 1000;
    const delays = [0, 0.12, 0.24, 0.45, 0.57, 0.69, 0.81];
    skyWordEls.forEach((w, i) => {
      const e = eOut(range(st, delays[i], delays[i] + 0.6));
      w.style.opacity = String(e);
      w.style.transform = `translateY(${(1 - e) * 0.3}em)`;
      w.style.filter = e >= 1 ? 'none' : `blur(${(1 - e) * 6}px)`;
    });

    if (skyP > 0.001 && q < 0.95) drawScreen(ctx, canvas.width, canvas.height, t, reduced);

    /* nav theme and current link */
    document.body.classList.toggle('dark-nav', p > 0.985 || sy >= maniTop - navH);
    if (Math.abs(p - lastP) > 0.001) {
      lastP = p;
      const cur = sy >= maniTop - H * 0.5 ? 4 : p > 0.62 ? 3 : p > 0.31 ? 2 : p > 0.05 ? 1 : 0;
      links.forEach((a, i) => a.classList.toggle('is-current', i === cur));
    }

    /* manifesto */
    if (!reduced) {
      const mp = clamp((sy - maniTop) / (maniH - H));
      const x0 = W * (mobile ? 0.08 : 0.06);
      const x1 = -(trackW - W * 0.9);
      const tx = lerp(x0, x1, mp);
      track.style.transform = `translate(${tx}px, -50%)`;
      const near = maniTop - sy < H * 0.2;
      const edge = W * (mobile ? 0.92 : 0.86);
      mItems.forEach((el, i) => {
        if (!revealed[i] && near && tx + itemLeft[i] < edge) {
          revealed[i] = true;
          revealAt[i] = now;
        }
        if (!revealed[i]) return;
        const at = (now - revealAt[i]) / 1000;
        if (at > 3) return;
        if (el.dataset.k === 'p') {
          const e = range(at, 0.12, 0.62);
          const rot = Number(el.dataset.rot);
          el.style.transform = `scale(${backOut(e, 1.15)}) rotate(${lerp(-14, rot, eOut(e))}deg)`;
          el.style.opacity = e > 0 ? '1' : '0';
        } else {
          el.style.opacity = '1';
          el.querySelectorAll<HTMLElement>('.ln-mc').forEach((c, j) => {
            const e = eOut(range(at, j * 0.035, j * 0.035 + 0.5));
            c.style.opacity = String(e);
            c.style.transform = `translateY(${(1 - e) * 0.55}em) rotate(${(1 - e) * 14}deg)`;
          });
        }
      });
    }

    requestAnimationFrame(frame);
  }

  function staticTitle() {
    const L = layout(chars.length);
    charEls.forEach((el, i) => {
      el.style.opacity = '1';
      el.style.transform = `translateX(${L.cx[i]}px)`;
    });
    iconEls.forEach((el) => { el.style.opacity = '0'; });
  }
  const start = () => {
    measure();
    if (reduced) staticTitle();
    requestAnimationFrame(frame);
  };
  if (document.fonts?.ready) void document.fonts.ready.then(start);
  else start();
}
