import { createHost, run, runThread } from './host.mjs';
import { caller, isThreaded, newControl, newMemory, park, serve, spawner, untouched } from './threads.mjs';

const sleeper = new Int32Array(new SharedArrayBuffer(4));
let control = null;
let data = null;
let size = { rows: 24, columns: 80 };

const HEAD = 0;
const TAIL = 1;

function pending() {
  const head = Atomics.load(control, HEAD);
  const tail = Atomics.load(control, TAIL);
  return (tail - head + data.length) % data.length;
}

function waitInput(timeout) {
  if (pending() > 0) return true;
  if (timeout === 0) return false;
  const tail = Atomics.load(control, TAIL);
  if (timeout < 0) Atomics.wait(control, TAIL, tail);
  else Atomics.wait(control, TAIL, tail, timeout);
  return pending() > 0;
}

const io = {
  stdout: (chunk) => postMessage({ type: 'stdout', chunk }, [chunk.buffer]),
  stderr: (chunk) => postMessage({ type: 'stderr', chunk }, [chunk.buffer]),
  read(limit, blocking) {
    if (pending() === 0) {
      if (!blocking) return null;
      waitInput(-1);
    }
    const count = Math.min(limit, pending());
    const out = new Uint8Array(count);
    let head = Atomics.load(control, HEAD);
    for (let index = 0; index < count; index += 1) {
      out[index] = data[head];
      head = (head + 1) % data.length;
    }
    Atomics.store(control, HEAD, head);
    return out;
  },
  pending,
  waitInput,
  realtime: () => BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6)),
  monotonic: () => BigInt(Math.round(performance.now() * 1e6)),
  sleep(nanos) {
    if (nanos <= 0n) return;
    const end = performance.now() + Number(nanos) / 1e6;
    const coarse = end - performance.now() - 2;
    if (coarse > 0) Atomics.wait(sleeper, 0, 0, coarse);
    while (performance.now() < end);
  },
  random: (target) => crypto.getRandomValues(target),
  size: () => size,
};

function threadOptions(memory, threads) {
  return {
    memory,
    processors: navigator.hardwareConcurrency ?? 1,
    spawn: spawner(threads, (request) => postMessage(request)),
    remote: caller((request) => postMessage(request)),
    untouched: untouched(threads),
  };
}

function leave(outcome) {
  postMessage({ type: 'exit', status: outcome.status, reason: outcome.reason });
}

function thread(message) {
  try {
    const host = createHost(io, { stdin: message.stdin, ...threadOptions(message.memory, message.threads) });
    const instance = new WebAssembly.Instance(message.module, host.imports(message.module));
    serve(message.threads, message.slot, message.job, (job) => {
      const outcome = runThread(instance, job);
      if (outcome) {
        leave(outcome);
        park();
      }
    });
  } catch (error) {
    leave({ status: 134, reason: String(error && error.stack ? error.stack : error) });
  }
}

onmessage = async (event) => {
  const message = event.data;
  if (message.type !== 'start' && message.type !== 'thread') return;
  control = new Int32Array(message.control);
  data = new Uint8Array(message.data);
  size = message.size;
  if (message.type === 'thread') {
    thread(message);
    return;
  }
  try {
    const module = message.module ?? await WebAssembly.compileStreaming(fetch(message.url));
    let shared = {};
    if (isThreaded(module)) {
      const memory = newMemory();
      const threads = newControl();
      postMessage({ type: 'threads', module, memory, threads });
      shared = threadOptions(memory, threads);
    }
    const host = createHost(io, {
      args: message.args,
      env: message.env,
      stdin: message.stdin,
      files: message.files,
      onFile: (name, bytes) => postMessage({ type: 'file', name, bytes: bytes ? bytes.slice() : null }),
      ...shared,
    });
    const instance = await WebAssembly.instantiate(module, host.imports(module));
    postMessage({ type: 'started' });
    leave(run(instance, host));
  } catch (error) {
    leave({ status: 134, reason: String(error && error.stack ? error.stack : error) });
  }
};
