import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sample = (page) => page.evaluate(() => {
  const view = document.getElementById('view');
  const data = view.getContext('2d').getImageData(0, 0, view.width, view.height).data;
  const cells = [];
  const columns = 16;
  const rows = 9;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = Math.floor((column + 0.5) * view.width / columns);
      const y = Math.floor((row + 0.5) * view.height / rows);
      const at = (y * view.width + x) * 4;
      cells.push(data[at], data[at + 1], data[at + 2]);
    }
  }
  return cells;
});

const distance = (a, b) => a.reduce((sum, value, index) => sum + Math.abs(value - b[index]), 0) / a.length;

const stats = (page) => page.evaluate(() => {
  const node = document.getElementById('stats');
  return { fps: Number(node.dataset.fps), size: node.dataset.size, threads: Number(node.dataset.threads), text: node.textContent };
});

async function settle(page, seconds) {
  let last = await stats(page);
  for (let second = 0; second < seconds; second += 1) {
    await sleep(1000);
    last = await stats(page);
  }
  return last;
}

async function opened(context, url) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const started = Date.now();
  await page.goto(url);
  await page.waitForSelector('body.running', { timeout: 30000 });
  const first = Date.now() - started;
  return { page, errors, first };
}

export async function desktop(browser, url, shots) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const out = {};
  const cold = await opened(context, url);
  out.firstVisitMs = cold.first;
  await cold.page.close();
  const free = await opened(context, url);
  out.secondVisitMs = free.first;
  out.stats = await settle(free.page, 16);
  await free.page.screenshot({ path: join(shots, 'desktop-0-adapted.png') });
  await free.page.close();
  const { page, errors } = await opened(context, `${url}?tier=4`);
  const a = await sample(page);
  await sleep(700);
  const b = await sample(page);
  out.idleChange = distance(a, b);
  await page.screenshot({ path: join(shots, 'desktop-1-start.png') });
  out.note = await page.textContent('#note');
  out.foot = await page.textContent('#foot');

  await page.mouse.click(640, 400);
  await sleep(300);
  out.locked = await page.evaluate(() => document.pointerLockElement === document.getElementById('view'));
  out.cardGone = await page.evaluate(() => document.getElementById('card').classList.contains('gone'));
  const beforeMove = await sample(page);
  await page.keyboard.down('KeyW');
  await sleep(1500);
  await page.keyboard.up('KeyW');
  await sleep(200);
  const afterMove = await sample(page);
  out.moveChange = distance(beforeMove, afterMove);
  await page.screenshot({ path: join(shots, 'desktop-2-moved.png') });

  const beforeLook = await sample(page);
  if (out.locked) {
    for (let step = 0; step < 10; step += 1) {
      await page.mouse.move(640 + (step + 1) * 30, 400 + (step + 1) * 6);
      await sleep(30);
    }
  } else {
    await page.keyboard.down('ArrowRight');
    await sleep(500);
    await page.keyboard.up('ArrowRight');
  }
  await sleep(900);
  const afterLook = await sample(page);
  out.lookChange = distance(beforeLook, afterLook);
  await page.screenshot({ path: join(shots, 'desktop-3-looked.png') });
  await sleep(600);
  const stillLook = await sample(page);
  out.lookSettled = distance(afterLook, stillLook);

  await page.keyboard.down('KeyK');
  await sleep(450);
  await page.keyboard.up('KeyK');
  await sleep(300);
  const beforeDig = await sample(page);
  await page.screenshot({ path: join(shots, 'desktop-4-before-dig.png') });
  await page.keyboard.down('KeyE');
  await sleep(250);
  await page.keyboard.up('KeyE');
  await sleep(300);
  const afterDig = await sample(page);
  out.digChange = distance(beforeDig, afterDig);
  await page.screenshot({ path: join(shots, 'desktop-5-dug.png') });
  await page.keyboard.press('Digit3');
  await page.keyboard.down('KeyR');
  await sleep(250);
  await page.keyboard.up('KeyR');
  await sleep(300);
  const afterPlace = await sample(page);
  out.placeChange = distance(afterDig, afterPlace);
  await page.screenshot({ path: join(shots, 'desktop-6-placed.png') });

  out.fixedStats = await settle(page, 3);
  await page.keyboard.press('KeyH');
  await sleep(300);
  out.facts = await page.evaluate(() => Object.fromEntries(['f-module', 'f-game', 'f-compiler', 'f-tool']
    .map((id) => [id, document.getElementById(id).textContent])));
  await page.screenshot({ path: join(shots, 'desktop-8-help.png') });
  out.errors = errors;
  await context.close();
  return out;
}

export async function phone(browser, url, shots) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const out = {};
  const free = await opened(context, url);
  out.firstVisitMs = free.first;
  out.stats = await settle(free.page, 16);
  await free.page.screenshot({ path: join(shots, 'phone-0-adapted.png') });
  await free.page.close();
  const { page, errors } = await opened(context, `${url}?tier=3`);
  const client = await context.newCDPSession(page);
  const touch = (type, points) => client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });
  await sleep(500);
  await page.screenshot({ path: join(shots, 'phone-1-start.png') });

  const beforeMove = await sample(page);
  await touch('touchStart', [[84, 700]]);
  await sleep(100);
  out.touching = await page.evaluate(() => document.body.classList.contains('touching'));
  const box = await page.evaluate(() => {
    const rect = document.getElementById('pad').getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  });
  await touch('touchMove', [[box[0], box[1] - 55]]);
  await sleep(1500);
  await page.screenshot({ path: join(shots, 'phone-2-walking.png') });
  await touch('touchEnd', []);
  await sleep(200);
  const afterMove = await sample(page);
  out.moveChange = distance(beforeMove, afterMove);

  await touch('touchStart', [[300, 300]]);
  for (let step = 1; step <= 8; step += 1) {
    await touch('touchMove', [[300 - step * 12, 300 + step * 3]]);
    await sleep(30);
  }
  await touch('touchEnd', []);
  await sleep(900);
  const afterLook = await sample(page);
  out.lookChange = distance(afterMove, afterLook);
  await page.screenshot({ path: join(shots, 'phone-3-looked.png') });

  const hit = async (id, ms) => {
    const at = await page.evaluate((name) => {
      const rect = document.getElementById(name).getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    }, id);
    await touch('touchStart', [at]);
    await sleep(ms);
    await touch('touchEnd', []);
    await sleep(300);
  };
  await touch('touchStart', [[300, 300]]);
  for (let step = 1; step <= 6; step += 1) {
    await touch('touchMove', [[300, 300 + step * 10]]);
    await sleep(30);
  }
  await touch('touchEnd', []);
  await sleep(700);
  const beforeDig = await sample(page);
  await hit('b-dig', 250);
  const afterDig = await sample(page);
  out.digChange = distance(beforeDig, afterDig);
  await page.screenshot({ path: join(shots, 'phone-4-dug.png') });
  await hit('b-place', 250);
  const afterPlace = await sample(page);
  out.placeChange = distance(afterDig, afterPlace);
  await page.screenshot({ path: join(shots, 'phone-5-placed.png') });
  await hit('b-fly', 80);
  await hit('b-jump', 900);
  await page.screenshot({ path: join(shots, 'phone-6-flying.png') });
  out.fixedStats = await settle(page, 3);
  out.errors = errors;
  await context.close();
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.argv[2];
  const shots = process.argv[3] ?? 'target/shots';
  mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const result = { url, browser: browser.version() };
  if (process.argv[4] !== 'phone') result.desktop = await desktop(browser, url, shots);
  if (process.argv[4] !== 'desktop') result.phone = await phone(browser, url, shots);
  await browser.close();
  console.log(JSON.stringify(result, null, 2));
}
