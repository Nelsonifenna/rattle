import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const url = process.argv[2];
const runs = process.argv.slice(3).map((word) => {
  const [query, rate = '1'] = word.split('@');
  const page = rate.startsWith('page');
  return { query: query === '-' ? '' : query, rate: Number(page ? rate.slice(4) : rate), how: page ? 'page' : 'all' };
});
if (!url || runs.length === 0) {
  console.error('usage: node tests/browser/settle.mjs URL QUERY[@RATE|@pageRATE]...');
  console.error('  QUERY is - for none; @4 gives the page\'s process a quarter of the time, workers too;');
  console.error('  @page4 is Chrome\'s own throttle, which slows the page\'s thread and not its workers');
  process.exit(2);
}
const seconds = Number(process.env.SETTLE_SECONDS ?? 25);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const system = await browser.newBrowserCDPSession();
console.log(`browser ${browser.version()}, ${seconds} s for each run`);
for (const run of runs) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const client = await context.newCDPSession(page);
  if (run.rate > 1 && run.how === 'page') await client.send('Emulation.setCPUThrottlingRate', { rate: run.rate });
  await page.goto(run.query ? `${url}?${run.query}` : url);
  await page.waitForSelector('body.running', { timeout: 120000 });
  let duty = null;
  let measured = [];
  if (run.rate > 1 && run.how === 'all') {
    const { processInfo } = await system.send('SystemInfo.getProcessInfo');
    const pids = processInfo.filter((entry) => entry.type === 'renderer').map((entry) => String(entry.id));
    duty = spawn('node', [fileURLToPath(new URL('duty.mjs', import.meta.url)), String(run.rate), ...pids], { stdio: ['ignore', 'pipe', 'inherit'] });
    duty.stdout.on('data', (chunk) => measured.push(...String(chunk).trim().split('\n').map(Number)));
  }
  const seen = [];
  for (let second = 0; second < seconds; second += 1) {
    await sleep(1000);
    seen.push(await page.evaluate(() => {
      const node = document.getElementById('stats');
      return { fps: Number(node.dataset.fps), size: node.dataset.size, threads: Number(node.dataset.threads) };
    }));
  }
  const last = seen.slice(-5);
  const fps = last.reduce((sum, entry) => sum + entry.fps, 0) / last.length;
  const sizes = [...new Set(last.map((entry) => entry.size))].join(' ');
  const path = seen.map((entry) => entry.size).filter((size, at, all) => at === 0 || all[at - 1] !== size).join(' ');
  if (duty) {
    duty.kill('SIGTERM');
    await new Promise((resolve) => duty.once('exit', resolve));
  }
  const held = measured.length > 0 ? `, measured x${(measured.reduce((sum, value) => sum + value, 0) / measured.length).toFixed(2)}` : '';
  const label = run.rate > 1 ? `${run.how === 'page' ? 'page thread' : 'process'} x${run.rate}${held}` : 'full speed';
  console.log(`${run.query || '-'} ${label}: ${fps.toFixed(1)} fps at ${sizes}, threads ${last[0].threads}, errors ${errors.length}, sizes on the way ${path}`);
  await context.close();
}
await browser.close();
