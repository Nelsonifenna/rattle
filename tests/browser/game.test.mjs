import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
const module = join(root, 'target', 'web', 'lanternwold.wasm');
const skip = existsSync(module) ? false : 'target/web/lanternwold.wasm is not there; docs/BUILDING.md says how to make it';
const port = 8900 + Math.floor(Math.random() * 90);
let server;
let browser;

before(async () => {
  if (skip) return;
  server = spawn('node', [join(root, 'host', 'serve.mjs'), root, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => server.stdout.once('data', resolve));
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});

after(async () => {
  await browser?.close();
  server?.kill();
});

const picture = (page) => page.evaluate(() => {
  const terminal = globalThis.rattleSession.terminal;
  let sum = 0;
  let blocks = 0;
  for (let row = 0; row < 40; row += 1) {
    for (let col = 0; col < 120; col += 1) {
      const cell = terminal.cell(col, row);
      sum = (Math.imul(sum, 31) + cell.fg + 7 * cell.bg) | 0;
      if (cell.char === '▀') blocks += 1;
    }
  }
  return { sum, blocks };
});

test('the game draws, takes keys and leaves', { skip, timeout: 60000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`http://127.0.0.1:${port}/web/?wasm=../target/web/lanternwold.wasm&arg=--single&stdin=nowait&cols=120&rows=40&font=14`);
  await page.waitForFunction(() => globalThis.rattleSession?.terminal.keyMode() > 0, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const first = await picture(page);
  assert.ok(first.blocks > 2000, `half blocks on the screen: ${first.blocks}`);
  assert.equal(await page.evaluate(() => globalThis.rattleOutcome ?? null), null);

  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(800);
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.down('w');
  await page.waitForTimeout(800);
  await page.keyboard.up('w');
  await page.waitForTimeout(300);
  const second = await picture(page);
  assert.notEqual(second.sum, first.sum);

  await page.keyboard.press('Escape');
  const outcome = await page.waitForFunction(() => globalThis.rattleOutcome, null, { timeout: 10000 })
    .then((handle) => handle.jsonValue());
  assert.equal(outcome.status, 0);
  await page.close();
});
