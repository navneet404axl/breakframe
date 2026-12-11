// Freeze-frame card art for the landing page. Every card is a still from a
// BREAKFRAME export: the subject held at its impact peak, its motion trail,
// the foley word, and the look it was inked in. Flat fills only.

export type Look = 'anime' | 'manga' | 'cel' | 'oil' | 'comic';
type Subject = 'basketball' | 'tennis' | 'soccer' | 'skate' | 'puck' | 'shuttle';

interface CardSpec {
  look: Look;
  subject: Subject;
  sfx: string;
  slot: 'A' | 'B' | 'C';
  time: string;
  /** Direction of travel, degrees (0 = right, 90 = down). */
  dir: number;
}

const INK = '#121316';
const W = 300;
const H = 396;

export const LOOK_NAMES: Record<Look, string> = {
  anime: 'Anime',
  manga: 'Manga Impact',
  cel: 'Painted Cel',
  oil: 'Oil Paint',
  comic: 'Retro Comic',
};

export const CARDS: CardSpec[] = [
  { look: 'oil', subject: 'basketball', sfx: 'SWISH', slot: 'A', time: '00:02.4', dir: -32 },
  { look: 'cel', subject: 'tennis', sfx: 'THWOK', slot: 'B', time: '00:01.1', dir: 8 },
  { look: 'comic', subject: 'soccer', sfx: 'BAM!', slot: 'C', time: '00:03.0', dir: -14 },
  { look: 'manga', subject: 'skate', sfx: 'SKRT', slot: 'A', time: '00:00.9', dir: -24 },
  { look: 'anime', subject: 'puck', sfx: 'KRAK', slot: 'B', time: '00:04.2', dir: 4 },
  { look: 'cel', subject: 'basketball', sfx: 'DUNK', slot: 'C', time: '00:02.7', dir: 62 },
  { look: 'oil', subject: 'shuttle', sfx: 'FWIP', slot: 'A', time: '00:01.6', dir: -18 },
  { look: 'manga', subject: 'soccer', sfx: 'THUD', slot: 'B', time: '00:03.3', dir: 20 },
  { look: 'comic', subject: 'basketball', sfx: 'CLANG', slot: 'C', time: '00:05.1', dir: -40 },
  { look: 'cel', subject: 'skate', sfx: 'POP', slot: 'A', time: '00:01.4', dir: -30 },
  { look: 'oil', subject: 'tennis', sfx: 'ACE', slot: 'B', time: '00:00.6', dir: -6 },
  { look: 'anime', subject: 'shuttle', sfx: 'SNAP', slot: 'C', time: '00:02.2', dir: 12 },
];

function rng(seed: number) {
  let a = seed * 2654435761;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n: number) => Math.round(n * 10) / 10;

interface Paint {
  ink: string;
  ghostOnly: boolean;
}

function subjectSVG(kind: Subject, cx: number, cy: number, r: number, dir: number, spin: number, paint: Paint): string {
  const k = paint.ink;
  const sw = f(r * 0.075 + 1.6);
  const g = (body: string, rot = spin) =>
    `<g transform="translate(${f(cx)} ${f(cy)}) rotate(${f(rot)})" stroke="${k}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
  switch (kind) {
    case 'basketball':
      return g(
        `<circle r="${r}" fill="#EFA27A"/>` +
          `<path fill="none" d="M${-r} 0H${r}M0 ${-r}V${r}` +
          `M${f(-r * 0.72)} ${f(-r * 0.69)}Q${f(-r * 0.12)} 0 ${f(-r * 0.72)} ${f(r * 0.69)}` +
          `M${f(r * 0.72)} ${f(-r * 0.69)}Q${f(r * 0.12)} 0 ${f(r * 0.72)} ${f(r * 0.69)}"/>`,
      );
    case 'tennis':
      return g(
        `<circle r="${r}" fill="#DDEB93"/>` +
          `<path fill="none" stroke="#FFFFFF" stroke-width="${f(sw * 1.1)}" d="M${f(-r * 0.6)} ${f(-r * 0.8)}Q${f(r * 0.12)} 0 ${f(-r * 0.6)} ${f(r * 0.8)}` +
          `M${f(r * 0.6)} ${f(-r * 0.8)}Q${f(-r * 0.12)} 0 ${f(r * 0.6)} ${f(r * 0.8)}"/>` +
          `<circle r="${r}" fill="none"/>`,
      );
    case 'soccer': {
      const pent: string[] = [];
      const spokes: string[] = [];
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
        const px = Math.cos(a) * r * 0.36;
        const py = Math.sin(a) * r * 0.36;
        pent.push(`${f(px)},${f(py)}`);
        spokes.push(`M${f(px)} ${f(py)}L${f(Math.cos(a) * r * 0.78)} ${f(Math.sin(a) * r * 0.78)}`);
        const b = a + Math.PI / 5;
        spokes.push(`M${f(Math.cos(b) * r)} ${f(Math.sin(b) * r)}L${f(Math.cos(b) * r * 0.74)} ${f(Math.sin(b) * r * 0.74)}`);
      }
      return g(
        `<circle r="${r}" fill="#FFFFFF"/><path fill="none" d="${spokes.join('')}"/>` +
          `<polygon points="${pent.join(' ')}" fill="${k}"/>`,
      );
    }
    case 'skate': {
      const l = r * 1.35;
      const t = r * 0.17;
      return g(
        `<path fill="#E2D4F8" d="M${f(-l)} ${f(-t * 2.2)}Q${f(-l * 0.92)} ${f(t)} ${f(-l * 0.78)} ${f(t)}H${f(l * 0.78)}Q${f(l * 0.92)} ${f(t)} ${f(l)} ${f(-t * 2.2)}Q${f(l * 0.9)} ${f(-t * 0.6)} ${f(l * 0.76)} ${f(-t)}H${f(-l * 0.76)}Q${f(-l * 0.9)} ${f(-t * 0.6)} ${f(-l)} ${f(-t * 2.2)}Z"/>` +
          `<path fill="none" d="M${f(-l * 0.55)} ${f(t)}v${f(t * 1.3)}M${f(l * 0.55)} ${f(t)}v${f(t * 1.3)}"/>` +
          `<circle cx="${f(-l * 0.55)}" cy="${f(t * 3.2)}" r="${f(r * 0.2)}" fill="#FFFFFF"/>` +
          `<circle cx="${f(l * 0.55)}" cy="${f(t * 3.2)}" r="${f(r * 0.2)}" fill="#FFFFFF"/>`,
        dir,
      );
    }
    case 'puck':
      return g(
        `<path fill="#2A2E38" d="M${-r} 0V${f(r * 0.34)}A${r} ${f(r * 0.38)} 0 0 0 ${r} ${f(r * 0.34)}V0Z"/>` +
          `<ellipse rx="${r}" ry="${f(r * 0.38)}" fill="#3A3F4C"/>` +
          `<path fill="none" stroke="#FFFFFF" stroke-opacity=".5" d="M${f(-r * 0.5)} ${f(-r * 0.12)}Q0 ${f(-r * 0.24)} ${f(r * 0.5)} ${f(-r * 0.12)}"/>`,
        0,
      );
    case 'shuttle': {
      const L = r * 1.5;
      const back = r * 0.85;
      return g(
        `<path fill="#FFFFFF" d="M${f(-r * 0.2)} ${f(-r * 0.3)}L${f(-L)} ${f(-back)}Q${f(-L - r * 0.18)} 0 ${f(-L)} ${f(back)}L${f(-r * 0.2)} ${f(r * 0.3)}Z"/>` +
          `<path fill="none" d="M${f(-r * 0.2)} 0L${f(-L - r * 0.1)} 0M${f(-r * 0.2)} ${f(-r * 0.15)}L${f(-L)} ${f(-back * 0.5)}M${f(-r * 0.2)} ${f(r * 0.15)}L${f(-L)} ${f(back * 0.5)}` +
          `M${f(-L * 0.62)} ${f(-back * 0.62)}Q${f(-L * 0.7)} 0 ${f(-L * 0.62)} ${f(back * 0.62)}"/>` +
          `<circle r="${f(r * 0.36)}" fill="#F6D5B0"/>`,
        dir,
      );
    }
  }
}

function burstPoints(cx: number, cy: number, rOut: number, rIn: number, n: number, rand: () => number): string {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2;
    const rr = i % 2 ? rIn : rOut * (0.82 + rand() * 0.3);
    pts.push(`${f(cx + Math.cos(a) * rr)},${f(cy + Math.sin(a) * rr)}`);
  }
  return pts.join(' ');
}

let uid = 0;

export function cardSVG(index: number): string {
  const c = CARDS[index];
  const rand = rng(index + 11);
  const id = `bfc${uid++}`;
  const cx = 150;
  const cy = 196;
  const r = c.subject === 'skate' || c.subject === 'shuttle' ? 44 : 50;
  const rad = (c.dir * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const spin = index * 37;
  let bg = '';
  const ink = INK;
  const label = INK;
  let sfxFill = '#FFFFFF';
  let ghost = 0.22;

  switch (c.look) {
    case 'anime': {
      bg = `<rect width="${W}" height="${H}" fill="#F7F5F2"/>`;
      for (let i = 0; i < 22; i++) {
        const y = 30 + rand() * (H - 60);
        if (Math.abs(y - cy) < r * 0.9 && rand() < 0.7) continue;
        const len = 60 + rand() * 170;
        const x = rand() * (W - len);
        bg += `<path d="M${f(x)} ${f(y)}h${f(len)}" stroke="${INK}" stroke-width="${f(1 + rand() * 2.4)}" stroke-linecap="round" transform="rotate(${c.dir} ${cx} ${cy})"/>`;
      }
      sfxFill = '#F5C2C7';
      break;
    }
    case 'manga': {
      bg = `<rect width="${W}" height="${H}" fill="#FFFFFF"/>`;
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2 + rand() * 0.05;
        const inner = r * 1.75 + rand() * 40;
        const w = 0.012 + rand() * 0.02;
        const far = 360;
        bg += `<polygon fill="${INK}" points="${f(cx + Math.cos(a) * inner)},${f(cy + Math.sin(a) * inner)} ${f(cx + Math.cos(a - w) * far)},${f(cy + Math.sin(a - w) * far)} ${f(cx + Math.cos(a + w) * far)},${f(cy + Math.sin(a + w) * far)}"/>`;
      }
      sfxFill = '#FFFFFF';
      ghost = 0;
      break;
    }
    case 'cel': {
      bg =
        `<rect width="${W}" height="${H}" fill="#B8EBD0"/>` +
        `<circle cx="226" cy="92" r="58" fill="#D6F4E4"/>` +
        `<path d="M0 302Q150 280 300 296V${H}H0Z" fill="#9BD8BA"/>` +
        `<ellipse cx="${cx + 6}" cy="318" rx="${r * 1.1}" ry="9" fill="#82C6A5"/>`;
      sfxFill = '#F6D5B0';
      break;
    }
    case 'oil': {
      const tones = ['#F0C79E', '#F9E2C6', '#EBB98E', '#F6D5B0', '#F3CFA8'];
      bg = `<rect width="${W}" height="${H}" fill="#F6D5B0"/>`;
      for (let i = 0; i < 18; i++) {
        const w = 120 + rand() * 140;
        const h = 22 + rand() * 22;
        const x = -60 + rand() * W;
        const y = -20 + rand() * (H + 20);
        bg += `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${f(h / 2)}" fill="${tones[i % tones.length]}" transform="rotate(${f(-22 + rand() * 10)} ${f(x + w / 2)} ${f(y + h / 2)})"/>`;
      }
      sfxFill = '#FFFFFF';
      break;
    }
    case 'comic': {
      bg =
        `<defs><pattern id="${id}" width="11" height="11" patternUnits="userSpaceOnUse" patternTransform="rotate(20)"><circle cx="5.5" cy="5.5" r="2.4" fill="#8DC4E4"/></pattern></defs>` +
        `<rect width="${W}" height="${H}" fill="#BAE0F5"/><rect width="${W}" height="${H}" fill="url(#${id})"/>` +
        `<polygon points="${burstPoints(cx, cy, r * 2.3, r * 1.45, 13, rand)}" fill="#F6E27A" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>`;
      sfxFill = '#F5C2C7';
      break;
    }
  }

  const paint: Paint = { ink, ghostOnly: false };
  let trail = '';
  if (ghost > 0) {
    [124, 84, 44].forEach((d, i) => {
      const o = [0.35, 0.6, 1][i] * ghost * 2;
      trail += `<g opacity="${f(o * 10) / 10}">${subjectSVG(c.subject, cx - ux * d, cy - uy * d, r * (0.86 + i * 0.05), c.dir, spin - (3 - i) * 22, paint)}</g>`;
    });
  }
  // Contact lines at the leading edge: the frame BREAKFRAME holds.
  let contact = '';
  const lx = cx + ux * r * 1.15;
  const ly = cy + uy * r * 1.15;
  for (let i = -2; i <= 2; i++) {
    const a = rad + i * 0.42;
    contact += `M${f(lx + Math.cos(a) * 10)} ${f(ly + Math.sin(a) * 10)}l${f(Math.cos(a) * 20)} ${f(Math.sin(a) * 20)}`;
  }
  const contactInk = INK;

  const sfxSize = c.sfx.length > 4 ? 50 : 60;
  const sfx =
    `<text x="150" y="104" text-anchor="middle" transform="rotate(-8 150 104)" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', Inter, system-ui, sans-serif" font-weight="900" font-style="italic" font-size="${sfxSize}" letter-spacing="-1.5" fill="${sfxFill}" stroke="${INK}" stroke-width="7" stroke-linejoin="round" paint-order="stroke">${c.sfx}</text>`;

  const tag = LOOK_NAMES[c.look].toUpperCase();
  const tagW = 16 + tag.length * 7.4;
  const pill =
    `<rect x="14" y="14" width="${f(tagW)}" height="24" rx="12" fill="${INK}"/>` +
    `<text x="${f(14 + tagW / 2)}" y="30" text-anchor="middle" font-family="ui-monospace, 'SF Mono', Menlo, monospace" font-size="11" font-weight="600" letter-spacing="1" fill="#F5F5F7">${tag}</text>`;
  const slot =
    `<circle cx="266" cy="26" r="13" fill="none" stroke="${label}" stroke-width="2"/>` +
    `<text x="266" y="31" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif" font-size="14" font-weight="700" fill="${label}">${c.slot}</text>`;
  const meta =
    `<text x="16" y="${H - 16}" font-family="ui-monospace, 'SF Mono', Menlo, monospace" font-size="11.5" font-weight="600" letter-spacing=".6" fill="${label}">${c.time}</text>` +
    `<text x="${W - 16}" y="${H - 16}" text-anchor="end" font-family="ui-monospace, 'SF Mono', Menlo, monospace" font-size="11.5" font-weight="600" letter-spacing=".6" fill="${label}">HOLD 0.8s</text>`;
  const reg = `<path d="M14 ${H - 46}v12h12M${W - 14} ${H - 46}v12h-12" fill="none" stroke="${label}" stroke-opacity=".55" stroke-width="2"/>`;

  return (
    `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    bg +
    trail +
    `<path d="${contact}" stroke="${contactInk}" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    subjectSVG(c.subject, cx, cy, r, c.dir, spin, paint) +
    sfx +
    pill +
    slot +
    reg +
    meta +
    '</svg>'
  );
}
