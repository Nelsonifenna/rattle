import { Terminal } from './terminal.mjs';
import { attend } from './threads.mjs';

const encoder = new TextEncoder();

const NAMED = {
  Enter: '\n',
  Tab: '\t',
  Escape: '\x1b',
  Backspace: '\x7f',
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Home: '\x1b[H',
  End: '\x1b[F',
  Delete: '\x1b[3~',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
};

export function keyBytes(event) {
  if (event.ctrlKey && event.key.length === 1) {
    const code = event.key.toLowerCase().charCodeAt(0);
    if (code >= 97 && code <= 122) return Uint8Array.of(code - 96);
  }
  if (event.metaKey) return null;
  if (NAMED[event.key]) return encoder.encode(NAMED[event.key]);
  if (event.key.length === 1 || [...event.key].length === 1) return encoder.encode(event.key);
  return null;
}

const FINALS = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
const CODES = { Enter: 13, Tab: 9, Backspace: 127, Escape: 27 };

export function keyEventBytes(event, kind) {
  if (event.metaKey) return null;
  const modifiers = 1 + (event.shiftKey ? 1 : 0) + (event.altKey ? 2 : 0) + (event.ctrlKey ? 4 : 0);
  const final = FINALS[event.key];
  if (final) return encoder.encode(`\x1b[1;${modifiers}:${kind}${final}`);
  let code = CODES[event.key];
  if (code === undefined) {
    if ([...event.key].length !== 1) return null;
    code = event.key.toLowerCase().codePointAt(0);
  }
  return encoder.encode(`\x1b[${code};${modifiers}:${kind}u`);
}

export function start(options) {
  const { canvas, url, columns = 80, rows = 24, onExit = () => {}, onError = () => {} } = options;
  let send = () => {};
  const terminal = new Terminal(canvas, columns, rows, { ...options, reply: (text) => send(encoder.encode(text)) });
  if (!globalThis.crossOriginIsolated) {
    const text = 'This page needs cross-origin isolation (COOP and COEP headers) for SharedArrayBuffer.\r\n'
      + 'Serve it with: node host/serve.mjs\r\n';
    terminal.write(encoder.encode(text));
    onError(new Error('not cross-origin isolated'));
    return { terminal, send: () => {}, worker: null };
  }

  const control = new SharedArrayBuffer(8);
  const data = new SharedArrayBuffer(4096);
  const state = new Int32Array(control);
  const ring = new Uint8Array(data);
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  const errors = [];

  send = (bytes) => {
    let tail = Atomics.load(state, 1);
    const head = Atomics.load(state, 0);
    for (const byte of bytes) {
      const next = (tail + 1) % ring.length;
      if (next === head) break;
      ring[tail] = byte;
      tail = next;
    }
    Atomics.store(state, 1, tail);
    Atomics.notify(state, 1);
  };

  const crew = attend(
    () => new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }),
    { control, data, size: { rows, columns }, stdin: options.stdin ?? 'block' },
    (message) => handle(message),
  );
  worker.onmessage = (event) => {
    if (!crew.take(event.data)) handle(event.data);
  };
  const handle = (message) => {
    if (message.type === 'stdout') {
      terminal.write(message.chunk);
    } else if (message.type === 'stderr') {
      errors.push(new TextDecoder().decode(message.chunk));
      terminal.write(message.chunk);
    } else if (message.type === 'exit') {
      crew.stop();
      worker.terminate();
      terminal.render();
      onExit({ status: message.status, reason: message.reason, errors: errors.join('') });
    }
  };
  worker.onerror = (event) => onError(event);
  worker.postMessage({
    type: 'start',
    url: new URL(url, globalThis.location.href).href,
    control,
    data,
    size: { rows, columns },
    args: options.args ?? ['program'],
    env: options.env ?? [],
    stdin: options.stdin ?? 'block',
  });

  const target = options.keyTarget ?? globalThis;
  target.addEventListener('keydown', (event) => {
    const reports = (terminal.keyMode() & 10) !== 0;
    const bytes = reports ? keyEventBytes(event, event.repeat ? 2 : 1) : keyBytes(event);
    if (bytes) {
      event.preventDefault();
      send(bytes);
    }
  });
  target.addEventListener('keyup', (event) => {
    if ((terminal.keyMode() & 2) === 0) return;
    const bytes = keyEventBytes(event, 3);
    if (bytes) {
      event.preventDefault();
      send(bytes);
    }
  });

  return { terminal, send, worker };
}
