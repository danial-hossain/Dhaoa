// Character look options (plain data, shared by the browser and the server).
// A look is a set of option indices: g (0 man, 1 woman), skin, hair, hc (hair colour), beard,
// top / tc (top colour), bot / bc (bottom colour), shoe, hat.
export const OPTIONS = {
  g: ['পুরুষ', 'নারী'],
  skin: ['#f1cba8', '#e2b088', '#c98f63', '#ab744d', '#8c5838', '#613d27'],
  hair: { m: ['ছোট', 'সাইড পার্ট', 'বাজ কাট', 'কোঁকড়া', 'লম্বা', 'টাক'], f: ['লম্বা খোলা', 'পনিটেল', 'খোঁপা', 'বব', 'বেণি', 'হিজাব'] },
  hc: ['#141210', '#3b2516', '#6b4428', '#8a3b1c', '#8f8b86', '#d8b56a'],
  beard: ['নেই', 'হালকা দাড়ি', 'ছোট দাড়ি', 'পুরো দাড়ি', 'গোঁফ'],
  // Face shape (মুখের গড়ন): the base models have one baked face each, so the
  // choice is the head's proportions — a slightly wider / longer / rounder
  // head reads as a different face (PUBG's face grid does the same with
  // different head shapes). Applied as a small Head-bone scale in characters.js.
  face: ['স্বাভাবিক', 'গোল', 'লম্বা', 'চওড়া'],
  top: { m: ['টি-শার্ট', 'শার্ট', 'পাঞ্জাবি', 'স্যান্ডো গেঞ্জি', 'খালি গা'], f: ['কামিজ', 'টি-শার্ট', 'শার্ট', 'টপস', 'ব্রা'] },
  bot: { m: ['প্যান্ট', 'হাফ প্যান্ট', 'লুঙ্গি', 'জিন্স'], f: ['সালোয়ার', 'জিন্স', 'স্কার্ট', 'লং স্কার্ট', 'শর্টস', 'অন্তর্বাস'] },
  cloth: ['#f4f2ec', '#1b1d22', '#1f3a6b', '#b3261e', '#6d1f2e', '#2e6b3c', '#d8a72e', '#5aa3d6', '#e27aa6', '#7d8088', '#3b6e8f', '#c8b28a'],
  shoe: ['#141414', '#5a3a22', '#ececec', '#b3261e', '#2c4e8a'],
  hat: ['নেই', 'ক্যাপ', 'টুপি'],
};
const LIM = { g: 2, skin: 6, hair: 6, hc: 6, beard: 5, face: 4, top: 5, tc: 12, bot: 6, bc: 12, shoe: 5, hat: 3 };

// The PUBG-style default: the starter look — female: bra + underwear;
// male: bare chest + shorts. The vest (টপস) as the default was bad, so it
// is only a selectable option now, like the shorts. Colours are the plain
// starter whites (cloth 0), so the default reads as underwear, not an outfit.
export function defaultLook(g = 1) {
  const f = g === 1;
  return { g, skin: 2, hair: f ? 2 : 0, hc: 0, beard: 0, face: 0, top: 4, tc: 0, bot: f ? 5 : 1, bc: 0, shoe: 0, hat: 0 };
}

// The pre-PUBG auto-saved look: the old default was a full dress (female,
// grey টি-শার্ট + green সালোয়ার), auto-saved on first run before the PUBG
// default existed. It keeps overriding the new PUBG default when the
// creator opens, so the character still wears a full dress. A stored look
// matching it is retired once by the round-4 migration (main.js + the
// creator safety net) — a look the user picks afterwards is never touched.
export function isOldDefaultLook(l) {
  return !!l && l.g === 1 && l.top === 1 && l.bot === 0;
}

// The round-5 PUBG default (female vest + shorts, male vest + half-pants):
// retired by the round-7 migration (lookV '3'), the same way the pre-PUBG
// full dress was retired — a stored look matching it is replaced once by
// the new bra + underwear / bare-chest default; a look the user picks
// afterwards is never touched.
export function isPrevDefaultLook(l) {
  return !!l && ((l.g === 1 && l.top === 3 && l.bot === 4) || (l.g === 0 && l.top === 3 && l.bot === 1));
}

export function randomLook(rnd = Math.random) {
  const r = n => Math.floor(rnd() * n);
  const g = r(2);
  const look = { g, skin: r(6), hair: r(6), hc: rnd() < 0.75 ? r(2) : r(6), beard: g ? 0 : r(5), face: r(4), top: r(5), tc: r(12), bot: g ? r(6) : r(4), bc: r(12), shoe: r(5), hat: g ? 0 : (rnd() < 0.7 ? 0 : 1 + r(2)) };
  if (g === 1 && look.hair === 5) look.hat = 0;
  // a bare chest (male top 4) never gets a bra / vest colour clash, and a
  // female bra (top 4) never pairs with a full dress bottom by chance —
  // random looks stay wearable.
  if (g === 1 && look.top === 4 && look.bot < 2) look.bot = 4;
  return look;
}

export function sanitizeLook(l) {
  if (!l || typeof l !== 'object') return null;
  const out = {};
  for (const [k, n] of Object.entries(LIM)) {
    const v = Math.floor(Number(l[k]));
    out[k] = Number.isFinite(v) && v >= 0 && v < n ? v : 0;
  }
  if (out.g === 1) out.beard = 0;
  // the male bottom list has no shorts at index 4 (female only): a male
  // look carrying bot 4 falls back to half-pants, the male shorts.
  if (out.g === 0 && out.bot >= OPTIONS.bot.m.length) out.bot = 1;
  return out;
}

