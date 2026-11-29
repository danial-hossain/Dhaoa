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
  top: { m: ['টি-শার্ট', 'শার্ট', 'পাঞ্জাবি', 'স্যান্ডো গেঞ্জি'], f: ['কামিজ', 'টি-শার্ট', 'শার্ট', 'টপস'] },
  bot: { m: ['প্যান্ট', 'হাফ প্যান্ট', 'লুঙ্গি', 'জিন্স'], f: ['সালোয়ার', 'জিন্স', 'স্কার্ট', 'লং স্কার্ট'] },
  cloth: ['#f4f2ec', '#1b1d22', '#1f3a6b', '#b3261e', '#6d1f2e', '#2e6b3c', '#d8a72e', '#5aa3d6', '#e27aa6', '#7d8088', '#3b6e8f', '#c8b28a'],
  shoe: ['#141414', '#5a3a22', '#ececec', '#b3261e', '#2c4e8a'],
  hat: ['নেই', 'ক্যাপ', 'টুপি'],
};
const LIM = { g: 2, skin: 6, hair: 6, hc: 6, beard: 5, face: 4, top: 4, tc: 12, bot: 4, bc: 12, shoe: 5, hat: 3 };

export function randomLook(rnd = Math.random) {
  const r = n => Math.floor(rnd() * n);
  const g = r(2);
  const look = { g, skin: r(6), hair: r(6), hc: rnd() < 0.75 ? r(2) : r(6), beard: g ? 0 : r(5), face: r(4), top: r(4), tc: r(12), bot: r(4), bc: r(12), shoe: r(5), hat: g ? 0 : (rnd() < 0.7 ? 0 : 1 + r(2)) };
  if (g === 1 && look.hair === 5) look.hat = 0;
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
  return out;
}

