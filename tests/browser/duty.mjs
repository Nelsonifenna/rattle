const rate = Number(process.argv[2]);
const pids = process.argv.slice(3).map(Number);
const cell = new Int32Array(new SharedArrayBuffer(4));
const run = Number(process.env.DUTY_RUN_MS ?? 0.25);
const signal = (name) => {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      process.exit(0);
    }
  }
};
const stop = () => {
  signal('SIGCONT');
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
let ran = 0;
let held = 0;
let allRan = 0;
let allHeld = 0;
for (;;) {
  const a = performance.now();
  Atomics.wait(cell, 0, 0, run);
  signal('SIGSTOP');
  const b = performance.now();
  allRan += b - a;
  const owed = allRan * (rate - 1) - allHeld;
  if (owed > 0) Atomics.wait(cell, 0, 0, owed);
  signal('SIGCONT');
  const c = performance.now();
  allHeld += c - b;
  ran += b - a;
  held += c - b;
  if (ran + held > 1000) {
    process.stdout.write(`${((ran + held) / ran).toFixed(2)}\n`);
    ran = 0;
    held = 0;
    await new Promise((resolve) => setImmediate(resolve));
  }
}
