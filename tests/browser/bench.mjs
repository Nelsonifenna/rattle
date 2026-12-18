import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
const modules = process.argv.slice(2).filter((word) => !word.startsWith('--'));
const size = (process.argv.find((word) => word.startsWith('--size=')) ?? '--size=160x90').slice(7);
const frames = (process.argv.find((word) => word.startsWith('--frames=')) ?? '--frames=120').slice(9);
const rounds = Number((process.argv.find((word) => word.startsWith('--rounds=')) ?? '--rounds=3').slice(9));
if (modules.length === 0) {
  console.error('usage: node tests/browser/bench.mjs [--size=WxH] [--frames=N] [--rounds=N] MODULE.wasm...');
  process.exit(2);
}

const port = 8700 + Math.floor(Math.random() * 90);
const server = spawn('node', [join(root, 'host', 'serve.mjs'), root, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => server.stdout.once('data', resolve));
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/package.json`);
mkdirSync(join(root, 'target', 'bench'), { recursive: true });

const once = (url, args) => page.evaluate(({ url, args }) => new Promise((resolve) => {
  const worker = new Worker('/host/worker.mjs', { type: 'module' });
  const decoder = new TextDecoder();
  let text = '';
  worker.onmessage = (event) => {
    const message = event.data;
    if (message.type === 'stdout' || message.type === 'stderr') text += decoder.decode(message.chunk);
    if (message.type === 'exit') {
      worker.terminate();
      resolve({ text, status: message.status, reason: message.reason });
    }
  };
  worker.postMessage({
    type: 'start',
    url,
    control: new SharedArrayBuffer(8),
    data: new SharedArrayBuffer(4096),
    size: { rows: 24, columns: 80 },
    args,
    env: [],
    stdin: 'nowait',
  });
}), { url, args });

console.log(`browser ${browser.version()}, size ${size}, ${frames} frames, best of ${rounds}`);
for (const [index, module] of modules.entries()) {
  const name = `m${index}.wasm`;
  copyFileSync(module, join(root, 'target', 'bench', name));
  const args = ['lanternwold', '--bench', frames, '--script', 'reel', '--size', size, '--threads', '1', '--samples', '1'];
  const means = [];
  let hash = '';
  for (let round = 0; round < rounds; round += 1) {
    const outcome = await once(`/target/bench/${name}`, args);
    const mean = /render mean ([0-9.]+) ms/.exec(outcome.text);
    hash = (/frames \d+ combined [0-9a-f]+/.exec(outcome.text) ?? [''])[0];
    if (!mean) {
      console.log(`${module}: status ${outcome.status} ${outcome.reason}\n${outcome.text}`);
      break;
    }
    means.push(Number(mean[1]));
  }
  if (means.length > 0) {
    console.log(`${module}: render mean ${Math.min(...means).toFixed(2)} ms (runs ${means.join(', ')}), ${hash}`);
  }
}
await browser.close();
server.kill();
