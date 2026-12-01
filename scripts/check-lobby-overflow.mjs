// Dev-only Playwright overflow checker for Home Lobby & Room Lobby across desktop & mobile viewports.
// Usage: node scripts/check-lobby-overflow.mjs [url]
import fs from 'node:fs';
import path from 'node:path';

const URL = process.argv[2] || 'http://localhost:3000/';
const OUT_DIR = path.resolve('test-results/lobby-overflow');
const VIEWPORTS = [
  [1920, 1080],
  [1366, 768],
  [1280, 720],
  [1024, 768],
  [842, 357],
  [740, 360],
  [667, 375],
  [390, 844],
  [360, 640],
];

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm install -D playwright');
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch();
let failed = 0;

try {
  const page = await browser.newPage();
  for (const [w, h] of VIEWPORTS) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    const res = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollHeight > window.innerHeight + 2;
      const lob = document.getElementById('lobby');
      const lobOverflow = lob ? lob.scrollHeight > window.innerHeight + 2 : false;
      const bquick = document.getElementById('bquick');
      const r = bquick ? bquick.getBoundingClientRect() : null;
      const primaryClipped = r ? (r.bottom > window.innerHeight || r.right > window.innerWidth) : false;
      return { docOverflow, lobOverflow, primaryClipped, scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight };
    });
    await page.screenshot({ path: path.join(OUT_DIR, `home_${w}x${h}.png`) });
    if (res.docOverflow || res.lobOverflow || res.primaryClipped) {
      console.error(`FAIL ${w}x${h}:`, res);
      failed++;
    } else {
      console.log(`PASS ${w}x${h}: scrollH=${res.scrollH} innerH=${res.innerH}`);
    }
  }
} finally {
  await browser.close();
}

if (failed > 0) process.exit(1);
console.log('All viewports passed with zero overflow.');
