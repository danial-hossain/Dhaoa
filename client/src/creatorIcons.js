// PUBG-style option cards for the character creator: every choice is a small thumbnail
// (face shape, hair style, beard, garment …) instead of a text chip. Pure string builders, no DOM.
import { OPTIONS, defaultLook } from './lookdata.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16); const c = v => Math.max(0, Math.min(255, Math.round(v * k))); return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`; };
const svg = body => `<svg viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${body}</svg>`;

// head + face on an 80×80 canvas; shape = index into OPTIONS.face
const HEAD = [[22, 27], [25, 25], [20, 30], [26, 27]]; // [rx, ry] per face shape
function head(skin, shape, f, opt = {}) {
  const [rx, ry] = HEAD[shape] || HEAD[0], cy = 40;
  const b = [];
  b.push(`<rect x="34" y="${cy + ry - 8}" width="12" height="20" rx="5" fill="${shade(skin, .9)}"/>`);
  b.push(`<ellipse cx="${40 - rx}" cy="${cy + 2}" rx="3.4" ry="6" fill="${shade(skin, .94)}"/><ellipse cx="${40 + rx}" cy="${cy + 2}" rx="3.4" ry="6" fill="${shade(skin, .94)}"/>`);
  b.push(`<ellipse cx="40" cy="${cy}" rx="${rx}" ry="${ry}" fill="${skin}"/>`);
  if (!opt.bare) {
    const ex = rx * 0.42;
    for (const s of [-1, 1]) b.push(`<ellipse cx="${40 + s * ex}" cy="${cy - 2}" rx="4.2" ry="2.5" fill="#f4f2ec"/><circle cx="${40 + s * ex}" cy="${cy - 2}" r="1.8" fill="#2a1a10"/><path d="M${40 + s * ex - 5} ${cy - 8} q5 ${f ? -3 : -2} 10 0" stroke="#3a2618" stroke-width="${f ? 1.2 : 2}" fill="none" stroke-linecap="round"/>`);
    b.push(`<path d="M40 ${cy} q-2 7 0 8" stroke="${shade(skin, .72)}" stroke-width="1.2" fill="none" stroke-linecap="round"/>`);
    b.push(`<ellipse cx="40" cy="${cy + ry * 0.62}" rx="${f ? 5 : 4.6}" ry="${f ? 1.9 : 1.4}" fill="${f ? '#c0394d' : shade(skin, .66)}"/>`);
  }
  return b.join('');
}

// hair, per gender index (see OPTIONS.hair). back = drawn behind the head, front = over it.
function hairParts(f, i, hc) {
  const cap = `<path d="M17 38 Q15 12 40 11 Q65 12 63 38 Q58 22 40 21 Q22 22 17 38 Z" fill="${hc}"/>`;
  const back = [], front = [];
  if (!f) {
    if (i === 0) front.push(`<path d="M18 36 Q18 14 40 13 Q62 14 62 36 Q57 24 40 23 Q23 24 18 36 Z" fill="${hc}"/>`);
    if (i === 1) front.push(cap + `<path d="M17 34 Q38 8 64 24 Q48 14 32 24 Q22 28 17 34 Z" fill="${hc}"/>`);
    if (i === 2) front.push(`<path d="M19 34 Q19 18 40 17 Q61 18 61 34 Q56 26 40 26 Q24 26 19 34 Z" fill="${hc}" opacity=".9"/>`);
    if (i === 3) for (let k = 0; k < 9; k++) { const a = Math.PI + k / 8 * Math.PI; front.push(`<circle cx="${40 + Math.cos(a) * 24}" cy="${28 + Math.sin(a) * 18}" r="7.5" fill="${hc}"/>`); }
    if (i === 4) { back.push(`<path d="M17 34 Q14 12 40 11 Q66 12 63 34 L66 62 Q40 70 14 62 Z" fill="${hc}"/>`); front.push(cap); }
  } else {
    if (i === 0) { back.push(`<path d="M16 36 Q12 10 40 9 Q68 10 64 36 L70 76 Q40 82 10 76 Z" fill="${hc}"/>`); front.push(cap); }
    if (i === 1) { back.push(`<path d="M56 18 Q74 26 68 52 Q66 66 62 70 Q64 48 54 34 Z" fill="${hc}"/>`); front.push(cap + `<circle cx="57" cy="22" r="3.2" fill="#e8c24a"/>`); }
    if (i === 2) { front.push(cap + `<circle cx="40" cy="9" r="9" fill="${hc}"/>`); }
    if (i === 3) { back.push(`<path d="M16 36 Q12 10 40 9 Q68 10 64 36 L66 56 Q40 64 14 56 Z" fill="${hc}"/>`); front.push(cap); }
    if (i === 4) { back.push(`<path d="M56 18 Q70 34 64 52 Q62 64 66 74" stroke="${hc}" stroke-width="7" fill="none" stroke-linecap="round" stroke-dasharray="1 7"/>`); front.push(cap); }
    if (i === 5) { back.push(`<path d="M12 80 Q8 18 40 8 Q72 18 68 80 Z" fill="#cfd5de"/>`); front.push(`<path d="M20 44 Q20 22 40 22 Q60 22 60 44 Q50 34 40 34 Q30 34 20 44 Z" fill="#cfd5de"/>`); }
  }
  return { back: back.join(''), front: front.join('') };
}

export function faceIcon(i, skin, f) { return svg(head(skin, i, f)); }
export function hairIcon(f, i, hc, skin) {
  const p = hairParts(f, i, hc);
  return svg(p.back + head(skin, 0, f, { bare: f && i === 5 }) + p.front);
}
export function beardIcon(i, hc, skin) {
  const b = [head(skin, 0, false)];
  const hair = hc;
  if (i === 1) b.push(`<path d="M20 44 Q22 66 40 68 Q58 66 60 44 Q56 56 40 55 Q24 56 20 44Z" fill="${hair}" opacity=".35"/>`);
  if (i === 2) b.push(`<path d="M22 44 Q22 64 40 67 Q58 64 58 44 Q54 54 40 53 Q26 54 22 44Z" fill="${hair}"/>`);
  if (i === 3) b.push(`<path d="M19 42 Q19 70 40 74 Q61 70 61 42 Q56 56 40 53 Q24 56 19 42Z" fill="${hair}"/>`);
  if (i === 4) b.push(`<path d="M30 54 Q40 50 50 54 Q40 58 30 54Z" fill="${hair}"/>`);
  return svg(b.join(''));
}
export function hatIcon(i, skin) {
  const b = [head(skin, 0, false)];
  if (i === 1) b.push(`<path d="M17 34 Q18 10 40 9 Q62 10 63 34 Z" fill="#2e6b3c"/><path d="M17 34 Q40 30 70 38 Q60 44 42 38 Q28 36 17 34Z" fill="#245530"/>`);
  if (i === 2) b.push(`<path d="M18 32 Q20 12 40 12 Q60 12 62 32 Z" fill="#f4f2ec"/><path d="M18 28 H62" stroke="#c9c5bb" stroke-width="1.5"/>`);
  return svg(b.join(''));
}

// garments (flat silhouettes in the chosen colour)
const TOPS = {
  m: [ // টি-শার্ট, শার্ট, পাঞ্জাবি, স্যান্ডো গেঞ্জি
    c => `<path d="M24 18 L34 12 Q40 18 46 12 L56 18 L66 32 L57 38 L53 32 V68 H27 V32 L23 38 L14 32 Z" fill="${c}"/>`,
    c => `<path d="M24 16 L34 12 L40 20 L46 12 L56 16 L68 34 L59 40 L53 34 V70 H27 V34 L21 40 L12 34 Z" fill="${c}"/><path d="M40 20 V70" stroke="${shade(c, .6)}" stroke-width="1.5"/>`,
    c => `<path d="M24 14 L34 10 Q40 16 46 10 L56 14 L67 30 L58 36 L54 30 V74 H26 V30 L22 36 L13 30 Z" fill="${c}"/><path d="M40 16 V40" stroke="${shade(c, .6)}" stroke-width="1.5"/>`,
    c => `<path d="M28 12 Q34 24 40 24 Q46 24 52 12 L58 14 L54 66 H26 L22 14 Z" fill="${c}"/>`,
  ],
  f: [ // কামিজ, টি-শার্ট, শার্ট, টপস
    c => `<path d="M24 12 L34 8 Q40 14 46 8 L56 12 L66 28 L58 34 L54 28 L58 76 H22 L26 28 L22 34 L14 28 Z" fill="${c}"/>`,
    c => `<path d="M24 18 L34 12 Q40 18 46 12 L56 18 L66 32 L57 38 L53 32 V64 H27 V32 L23 38 L14 32 Z" fill="${c}"/>`,
    c => `<path d="M24 16 L34 12 L40 20 L46 12 L56 16 L68 34 L59 40 L53 34 V68 H27 V34 L21 40 L12 34 Z" fill="${c}"/><path d="M40 20 V68" stroke="${shade(c, .6)}" stroke-width="1.5"/>`,
    c => `<path d="M30 16 Q34 26 40 26 Q46 26 50 16 L56 18 L53 50 H27 L24 18 Z" fill="${c}"/>`,
  ],
};
const BOTS = {
  m: [ // প্যান্ট, হাফ প্যান্ট, লুঙ্গি, জিন্স
    c => `<path d="M24 12 H56 L58 72 H44 L40 34 L36 72 H22 Z" fill="${c}"/>`,
    c => `<path d="M24 14 H56 L58 46 H43 L40 30 L37 46 H22 Z" fill="${c}"/>`,
    c => `<path d="M24 12 H56 L60 70 H20 Z" fill="${c}"/><path d="M22 30 H58 M21 48 H59 M32 12 L28 70 M48 12 L52 70" stroke="${shade(c, .6)}" stroke-width="1.2"/>`,
    c => `<path d="M24 12 H56 L58 72 H44 L40 34 L36 72 H22 Z" fill="${c}"/><path d="M40 12 V34 M30 18 q4 4 8 0" stroke="${shade(c, .62)}" stroke-width="1.2" fill="none"/>`,
  ],
  f: [ // সালোয়ার, জিন্স, স্কার্ট, লং স্কার্ট, শর্টস
    c => `<path d="M24 12 H56 L66 70 H48 L40 40 L32 70 H14 Z" fill="${c}"/>`,
    c => `<path d="M26 12 H54 L56 72 H44 L40 34 L36 72 H24 Z" fill="${c}"/><path d="M40 12 V34" stroke="${shade(c, .62)}" stroke-width="1.2"/>`,
    c => `<path d="M26 14 H54 L64 44 H16 Z" fill="${c}"/>`,
    c => `<path d="M26 14 H54 L68 74 H12 Z" fill="${c}"/>`,
    c => `<path d="M25 16 H55 L57 46 H43 L40 32 L37 46 H23 Z" fill="${c}"/>`,
  ],
};
const garment = (shape, c) => svg(shape(c));
export const topIcon = (g, i, c) => garment(TOPS[g][i] || TOPS[g][0], c);
export const botIcon = (g, i, c) => garment(BOTS[g][i] || BOTS[g][0], c);
export const shoeIcon = c => svg(`<path d="M14 54 Q30 52 38 40 L46 42 Q50 52 66 54 Q70 58 66 62 H14 Z" fill="${c}"/><rect x="14" y="60" width="52" height="4" rx="2" fill="#ececec"/>`);

const card = (k, v, on, icon, label, extra = '') => `<button type="button" class="ocard${extra}" data-k="${k}" data-v="${v}" aria-pressed="${on}" aria-label="${esc(label)}" title="${esc(label)}">${icon}<span>${esc(label)}</span></button>`;
const grid = cards => `<div class="ogrid">${cards.join('')}</div>`;
const sw = (k, cols, cur) => `<div class="sw">${cols.map((c, i) => `<button type="button" class="swatch" data-k="${k}" data-v="${i}" aria-pressed="${cur === i}" style="--c:${c}" aria-label="রং ${i + 1}"></button>`).join('')}</div>`;
const section = (title, body) => `<div class="osec"><h3>${esc(title)}</h3>${body}</div>`;

// The whole options column for a look (PUBG layout: titled sections of thumbnails).
export function optionsHTML(L) {
  const f = L.g === 1, g = f ? 'f' : 'm', skin = OPTIONS.skin[L.skin], hc = OPTIONS.hc[L.hc], def = defaultLook(L.g);
  const tc = OPTIONS.cloth[L.tc], bc = OPTIONS.cloth[L.bc];
  const hijab = f && L.hair === 5;
  const out = [];
  out.push(section('মুখ', grid(OPTIONS.face.map((t, i) => card('face', i, L.face === i, faceIcon(i, skin, f), t)))));
  out.push(section('গায়ের রং', sw('skin', OPTIONS.skin, L.skin)));
  out.push(section(f ? 'চুল / হিজাব' : 'চুল', grid(OPTIONS.hair[g].map((t, i) => card('hair', i, L.hair === i, hairIcon(f, i, hc, skin), t)))));
  if (!hijab) out.push(section('চুলের রং', sw('hc', OPTIONS.hc, L.hc)));
  if (!f) {
    out.push(section('দাড়ি-গোঁফ', grid(OPTIONS.beard.map((t, i) => card('beard', i, L.beard === i, beardIcon(i, hc, skin), t)))));
    out.push(section('টুপি', grid(OPTIONS.hat.map((t, i) => card('hat', i, L.hat === i, hatIcon(i, skin), t)))));
  }
  const star = '<svg viewBox="0 0 80 80" aria-hidden="true"><path d="M40 12 L48 32 L70 34 L53 48 L58 70 L40 58 L22 70 L27 48 L10 34 L32 32 Z" fill="#ffc53d"/></svg>';
  out.push(section('উপরের পোশাক', grid([card('topdef', 0, L.top === def.top, star, 'ডিফল্ট', ' odef'), ...OPTIONS.top[g].map((t, i) => card('top', i, L.top === i, topIcon(g, i, tc), t))]) + sw('tc', OPTIONS.cloth, L.tc)));
  out.push(section('নিচের পোশাক', grid([card('botdef', 0, L.bot === def.bot, star, 'ডিফল্ট', ' odef'), ...OPTIONS.bot[g].map((t, i) => card('bot', i, L.bot === i, botIcon(g, i, bc), t))]) + sw('bc', OPTIONS.cloth, L.bc)));
  out.push(section('জুতা', `<div class="ogrid shoes">${OPTIONS.shoe.map((c, i) => card('shoe', i, L.shoe === i, shoeIcon(c), 'জুতা ' + (i + 1))).join('')}</div>`));
  return out.join('');
}
