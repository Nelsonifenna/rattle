export const MOST_THREADS = 64;
const SLOT_INTS = 8;
const IDLE = 1;
const CLAIMED = 2;
const RUN = 3;
const FREED = 1 + MOST_THREADS * SLOT_INTS;
const PATIENCE = 10000;

const place = (slot) => 1 + slot * SLOT_INTS;

export function newControl() {
  return new SharedArrayBuffer(4 * (FREED + 1));
}

export function isThreaded(module) {
  return WebAssembly.Module.imports(module).some((entry) => entry.kind === 'memory');
}

export function newMemory(sizes = [4096, 1024, 1]) {
  for (const initial of sizes) {
    for (const maximum of [65536, 32768, 16384, 8192, 4096]) {
      if (maximum < initial) continue;
      try {
        return new WebAssembly.Memory({ initial, maximum, shared: true });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
    }
  }
  throw new RangeError('no shared memory could be made');
}

export function spawner(buffer, ask) {
  const control = new Int32Array(buffer);
  return (entry, argument, region, bytes) => {
    const job = [entry, Number(BigInt.asIntN(32, argument)), Number(BigInt.asIntN(32, argument >> 32n)), region, bytes];
    for (;;) {
      const freed = Atomics.load(control, FREED);
      for (let slot = 0; slot < MOST_THREADS; slot += 1) {
        const at = place(slot);
        if (Atomics.compareExchange(control, at, IDLE, CLAIMED) === IDLE) {
          job.forEach((value, index) => Atomics.store(control, at + 1 + index, value));
          Atomics.store(control, at, RUN);
          Atomics.notify(control, at);
          return 1;
        }
      }
      const slot = Atomics.add(control, 0, 1);
      if (slot < MOST_THREADS) {
        ask({ type: 'spawn', slot, job });
        return 1;
      }
      Atomics.sub(control, 0, 1);
      if (Atomics.wait(control, FREED, freed, PATIENCE) === 'timed-out') return 0;
    }
  };
}

export function serve(buffer, slot, first, runJob) {
  const control = new Int32Array(buffer);
  const at = place(slot);
  let job = first;
  for (;;) {
    if (job) {
      const argument = (BigInt.asUintN(32, BigInt(job[2])) << 32n) | BigInt.asUintN(32, BigInt(job[1]));
      runJob({ entry: job[0], argument, region: job[3], bytes: job[4] });
    }
    Atomics.store(control, at, IDLE);
    Atomics.add(control, FREED, 1);
    Atomics.notify(control, FREED);
    for (;;) {
      const state = Atomics.load(control, at);
      if (state === RUN) break;
      Atomics.wait(control, at, state);
    }
    job = [1, 2, 3, 4, 5].map((index) => Atomics.load(control, at + index));
  }
}

export function park() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

export function attend(makeWorker, start, onMessage, warm = 0) {
  const workers = [];
  let shared = null;

  function add(slot, job) {
    const worker = makeWorker();
    worker.onmessage = (event) => {
      if (!take(event.data)) onMessage(event.data);
    };
    worker.onerror = (event) => onMessage({ type: 'exit', status: 134, reason: String(event.message ?? event) });
    worker.postMessage({ ...start, ...shared, type: 'thread', slot, job });
    workers.push(worker);
  }

  function take(message) {
    if (message.type === 'threads') {
      shared = { module: message.module, memory: message.memory, threads: message.threads };
      const control = new Int32Array(message.threads);
      for (let count = 0; count < warm; count += 1) {
        const slot = Atomics.add(control, 0, 1);
        if (slot < MOST_THREADS) add(slot, null);
      }
      return true;
    }
    if (message.type === 'spawn') {
      add(message.slot, message.job);
      return true;
    }
    return false;
  }

  return {
    take,
    stop() {
      for (const worker of workers) worker.terminate();
      workers.length = 0;
    },
  };
}
