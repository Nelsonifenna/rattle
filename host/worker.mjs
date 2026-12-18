import { createHost, run } from './host.mjs';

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
    if (nanos > 0n) Atomics.wait(sleeper, 0, 0, Number(nanos) / 1e6);
  },
  random: (target) => crypto.getRandomValues(target),
  size: () => size,
};

onmessage = async (event) => {
  const message = event.data;
  if (message.type !== 'start') return;
  control = new Int32Array(message.control);
  data = new Uint8Array(message.data);
  size = message.size;
  try {
    const module = message.module ?? await WebAssembly.compileStreaming(fetch(message.url));
    const host = createHost(io, {
      args: message.args,
      env: message.env,
      stdin: message.stdin,
      files: message.files,
      onFile: (name, bytes) => postMessage({ type: 'file', name, bytes: bytes ? bytes.slice() : null }),
    });
    const instance = await WebAssembly.instantiate(module, host.imports(module));
    postMessage({ type: 'started' });
    const outcome = run(instance, host);
    postMessage({ type: 'exit', status: outcome.status, reason: outcome.reason });
  } catch (error) {
    postMessage({ type: 'exit', status: 134, reason: String(error && error.stack ? error.stack : error) });
  }
};
