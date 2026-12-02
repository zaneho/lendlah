// Records a captioned demo video of LendLah: npm run demo → demo/lendlah-demo.webm
// Uses a throwaway seeded database, so your real data/lendlah.db is untouched.
import { chromium } from 'playwright';
import { mkdirSync, rmSync, renameSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seed, DEMO_PASSWORD } from './seed.js';
import { DEV_INVITE_CODE } from '../src/auth.js';

const OUT_DIR = 'demo';
const OUT_FILE = join(OUT_DIR, 'lendlah-demo.webm');
const SIZE = { width: 1280, height: 720 };

// Caption banner + click highlight, re-applied on every page load.
function overlay() {
  const css = `
    #demo-caption { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
      max-width: 1000px; padding: 14px 26px; border-radius: 14px; z-index: 99999;
      background: rgba(20,20,24,.88); color: #fff; font: 600 22px/1.35 system-ui, sans-serif;
      text-align: center; box-shadow: 0 8px 30px rgba(0,0,0,.3); }
    #demo-caption:empty { display: none; }
    .demo-hl { outline: 4px solid #ffb800 !important; outline-offset: 3px; border-radius: 10px; }`;
  const apply = () => {
    if (!document.getElementById('demo-style')) {
      const s = document.createElement('style'); s.id = 'demo-style'; s.textContent = css;
      document.head.appendChild(s);
    }
    let c = document.getElementById('demo-caption');
    if (!c) { c = document.createElement('div'); c.id = 'demo-caption'; document.body.appendChild(c); }
    c.textContent = sessionStorage.getItem('demo-caption') || '';
  };
  document.addEventListener('DOMContentLoaded', apply);
  window.__setCaption = (t) => { sessionStorage.setItem('demo-caption', t); apply(); };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const dbPath = join(tmpdir(), `lendlah-demo-${Date.now()}.db`);
  const db = openDb(dbPath);
  seed(db);
  // Port 0 = any free port, so a busy port can never break the recording.
  const server = await new Promise((resolve, reject) => {
    // The demo logs in as seeded users and never signs up, so the dev invite code is only a placeholder.
    const s = createApp(db, { inviteCode: DEV_INVITE_CODE }).listen(0, () => resolve(s));
    s.once('error', reject);
  });
  const BASE = `http://localhost:${server.address().port}`;

  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: SIZE, recordVideo: { dir: OUT_DIR, size: SIZE } });
  await context.addInitScript(overlay);
  const page = await context.newPage();

  const caption = async (text, hold = 1800) => {
    await page.evaluate((t) => window.__setCaption(t), text);
    await pause(hold);
  };
  const click = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    await locator.evaluate((el) => el.classList.add('demo-hl'));
    await pause(700);
    await locator.click();
    await page.waitForLoadState('load');
  };
  const type = async (locator, text) => {
    await locator.click();
    await locator.pressSequentially(text, { delay: 55 });
  };
  const login = async (username) => {
    await type(page.locator('input[name=username]'), username);
    await type(page.locator('input[name=password]'), DEMO_PASSWORD);
    await click(page.getByRole('button', { name: 'Log in' }));
  };
  const card = (title) => page.locator('article.item', { has: page.getByRole('heading', { name: title }) });

  // 1. Login
  await page.goto(`${BASE}/login`);
  await caption('LendLah: borrow and lend within your block (max 10 neighbours)', 2600);
  await caption('Log in as Alice from #03-07', 600);
  await login('alice');

  // 2. The board
  await caption("The block's lending board: everyone in the group sees every item", 3000);
  await caption('Alice only gets Edit / Delete on her own items', 2600);

  // 3. Create
  await caption('Alice lists a pressure washer', 800);
  await click(page.getByRole('link', { name: '+ List an item' }));
  await type(page.locator('input[name=title]'), 'Pressure washer');
  await type(page.locator('textarea[name=description]'), 'Great for corridors and bikes. Hose included.');
  await click(page.getByRole('button', { name: 'List item' }));
  await caption('Listed! It shows up for the whole block', 2400);

  // 4. Switch user and borrow (the shared action)
  await caption('Now Bob from #05-12 logs in', 800);
  await click(page.getByRole('button', { name: 'Log out' }));
  await login('bob');
  await caption('Bob sees Alice\'s pressure washer with a Borrow button, but no Edit', 2600);
  await click(card('Pressure washer').getByRole('button', { name: 'Borrow' }));
  await caption('Borrowed: the board tells Bob where to collect it', 2800);

  // 5. The rule
  const id = await card('Pressure washer').getAttribute('data-id');
  await caption('What if Bob tries to edit Alice\'s item directly?', 1600);
  await page.goto(`${BASE}/items/${id}/edit`);
  await caption('Refused by the server (403): only the owner can change an item', 3400);

  // 6. Return
  await click(page.getByRole('link', { name: 'Back to board' }));
  await caption('Done with it, so Bob returns it', 800);
  await click(card('Pressure washer').getByRole('button', { name: 'Return it' }));
  await caption("It's available again for the next neighbour", 2400);
  await caption('One record · one shared action · one rule · login + SQLite', 3000);

  const video = page.video();
  await context.close();
  await browser.close();
  server.close();
  db.close();
  rmSync(dbPath, { force: true });

  rmSync(OUT_FILE, { force: true });
  renameSync(await video.path(), OUT_FILE);
  console.log(`Saved ${OUT_FILE} (${Math.round(statSync(OUT_FILE).size / 1024)} KB)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
