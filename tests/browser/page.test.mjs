import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'target', 'web');
const port = 8377 + Math.floor(Math.random() * 500);
let server;
let browser;

function build(name) {
  mkdirSync(built, { recursive: true });
  execFileSync('wat2wasm', ['--enable-threads', join(root, 'tests', 'abi', `${name}.wat`), '-o', join(built, `${name}.wasm`)]);
}

async function open(wasm, query = '') {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/web/?wasm=${wasm}${query}`);
  return page;
}

const screenText = (page) => page.evaluate(() => globalThis.rattleSession.terminal.text());
const exitStatus = (page) => page.waitForFunction(() => globalThis.rattleOutcome, null, { timeout: 15000 })
  .then((handle) => handle.jsonValue());

before(async () => {
  for (const name of ['hello', 'panic', 'screen', 'echo', 'threads']) build(name);
  server = spawn('node', [join(root, 'host', 'serve.mjs'), root, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => server.stdout.once('data', resolve));
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});

after(async () => {
  await browser?.close();
  server?.kill();
});

test('the page is cross-origin isolated', async () => {
  const page = await open('../target/web/hello.wasm');
  assert.equal(await page.evaluate(() => globalThis.crossOriginIsolated), true);
  await page.close();
});

test('a module prints and returns its status', async () => {
  const page = await open('../target/web/hello.wasm');
  const outcome = await exitStatus(page);
  assert.equal(outcome.status, 7);
  assert.match(await screenText(page), /hello from a hand-made module/);
  await page.close();
});

test('a module starts threads on a shared memory and waits for them', async () => {
  const page = await open('../target/web/threads.wasm');
  const outcome = await exitStatus(page);
  assert.equal(outcome.status, 9);
  assert.match(await screenText(page), /eight threads added 200/);
  await page.close();
});

test('an abort is reported with the status of a panic', async () => {
  const page = await open('../target/web/panic.wasm');
  const outcome = await exitStatus(page);
  assert.equal(outcome.status, 132);
  assert.match(outcome.errors, /panicked at a hand-made module/);
  await page.close();
});

test('colours, the window size, a poll that times out and keys', async () => {
  const page = await open('../target/web/screen.wasm', '&cols=60&rows=20');
  await page.waitForFunction(() => globalThis.rattleSession.terminal.text().includes('none'));
  const cell = await page.evaluate(() => globalThis.rattleSession.terminal.cell(0, 0));
  assert.equal(cell.char, '\u2580');
  assert.equal(cell.fg, 0xff8000);
  assert.equal(cell.bg, 0x004080);
  assert.match(await screenText(page), /ready/);
  await page.keyboard.press('a');
  await page.keyboard.press('b');
  await page.waitForFunction(() => globalThis.rattleSession.terminal.text().includes('key b'));
  assert.match(await screenText(page), /key a\nkey b/);
  await page.keyboard.press('q');
  const outcome = await exitStatus(page);
  assert.equal(outcome.status, 2 + 60);
  const painted = await page.evaluate(() => {
    const canvas = document.getElementById('screen');
    const ratio = globalThis.devicePixelRatio || 1;
    const pixel = canvas.getContext('2d').getImageData(Math.round(2 * ratio), Math.round(2 * ratio), 1, 1).data;
    return [pixel[0], pixel[1], pixel[2]];
  });
  assert.deepEqual(painted, [255, 128, 0]);
  await page.close();
});

test('a read that does not wait returns nothing', async () => {
  const page = await open('../target/web/screen.wasm', '&cols=70&rows=20&stdin=nowait');
  const outcome = await exitStatus(page);
  assert.equal(outcome.status, 70);
  assert.match(await screenText(page), /ready/);
  await page.close();
});

test('the cursor report and key events with releases', async () => {
  const page = await open('../target/web/echo.wasm', '&cols=60&rows=20');
  await page.waitForFunction(() => globalThis.rattleSession.terminal.text().includes('R'));
  assert.match(await screenText(page), /\^\[20;60R/);
  await page.keyboard.down('a');
  await page.keyboard.up('a');
  await page.keyboard.down('ArrowLeft');
  const outcome = await exitStatus(page);
  assert.equal(outcome.status, 0);
  assert.equal((await screenText(page)).trimEnd(), '^[20;60R^[97;1:1u^[97;1:3u^[1;1:1D');
  await page.close();
});
