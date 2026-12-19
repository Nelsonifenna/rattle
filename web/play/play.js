import { FrameReader } from './host/frames.mjs';
import { attend } from './host/threads.mjs';

const DEFAULT_SEED = 47;
const TIERS = [2304, 3600, 5184, 7056, 9216, 11664, 14400, 20736, 30000, 43200, 57600, 82944, 115200, 160000, 230400,
  320000, 460800];
const START_TIER = 2;
const TARGET = 1000 / 30;
const TOO_SLOW = TARGET * 1.1;
const FAST_ENOUGH = TARGET * 0.86;
const LOOK_UNIT = 0.0001;
const LOOK_MOST = 3.2;
const LOOK_EVERY = 4;
const LOOK_MOUSE = 0.0023;
const LOOK_TOUCH = 0.0062;
const SAVE_NAME = 'world.save';
const SAVE_HEAD = 37;

const view = document.getElementById('view');
const context = view.getContext('2d', { alpha: false, desynchronized: true });
const card = document.getElementById('card');
const help = document.getElementById('help');
const stats = document.getElementById('stats');
const topBar = document.getElementById('top');
const pad = document.getElementById('pad');
const knob = document.getElementById('knob');

const query = new URLSearchParams(location.search);
let seed = Number.parseInt(query.get('seed'), 10);
if (!Number.isFinite(seed) || seed < 0 || seed > 4294967295) seed = DEFAULT_SEED;
const storeKey = `rattle-wasm:lanternwold:${seed}`;
const tierKey = 'rattle-wasm:tier';
const fixedTier = Number.parseInt(query.get('tier'), 10);
const fixed = Number.isFinite(fixedTier) && fixedTier >= 0 && fixedTier < TIERS.length;
const askedThreads = Number.parseInt(query.get('threads'), 10);
const threads = Number.isFinite(askedThreads) && askedThreads >= 0
  ? Math.min(askedThreads, 12)
  : Math.max(1, Math.min(8, (navigator.hardwareConcurrency ?? 2) - 1));

let module = null;
let current = null;
let next = null;
let wanted = null;
let wantedSince = 0;
let handing = false;
let handSince = 0;
let holdPicture = false;
let lastInput = 0;
let switches = 0;
let lastSave = null;
let stopped = false;
let paused = false;
let tier = START_TIER;
let ceiling = TIERS.length;
let ceilingUntil = 0;
let strikes = 0;
let quietUntil = 0;
let slowSince = 0;
let fastSince = 0;
let cost = 0;
let shownFrames = 0;
let shownSince = 0;
let fps = 0;
let resizeTimer = 0;

let spare = null;
let bar = 0;

function measureBar() {
  bar = Math.round(topBar.getBoundingClientRect().height);
  document.documentElement.style.setProperty('--top', `${bar}px`);
}

if (matchMedia('(hover: none) and (pointer: coarse)').matches) document.body.classList.add('touching');
measureBar();
new ResizeObserver(measureBar).observe(topBar);

const holds = new Map();
const taps = [];
const stick = { id: -1, cx: 0, cy: 0 };
const fingers = new Map();
const look = { yaw: 0, pitch: 0, sent: 0, timer: 0 };

const FINALS = { Up: 'A', Down: 'B', Right: 'C', Left: 'D' };
const encoder = new TextEncoder();

function keyBytes(key, kind) {
  if (FINALS[key]) return encoder.encode(`\x1b[1;1:${kind}${FINALS[key]}`);
  return encoder.encode(`\x1b[${key.codePointAt(0)};1:${kind}u`);
}

function send(session, bytes) {
  if (!session) return false;
  const { control, data } = session;
  let tail = Atomics.load(control, 1);
  const head = Atomics.load(control, 0);
  const free = (head - tail - 1 + data.length) % data.length;
  if (bytes.length > free) return false;
  for (const byte of bytes) {
    data[tail] = byte;
    tail = (tail + 1) % data.length;
  }
  Atomics.store(control, 1, tail);
  Atomics.notify(control, 1);
  session.touched = true;
  return true;
}

function hold(key, source) {
  let sources = holds.get(key);
  if (!sources) {
    sources = new Set();
    holds.set(key, sources);
  }
  if (sources.size === 0 && !handing) send(current, keyBytes(key, 1));
  sources.add(source);
  lastInput = performance.now();
}

function unhold(key, source) {
  const sources = holds.get(key);
  if (!sources || !sources.delete(source)) return;
  if (sources.size === 0 && !handing) send(current, keyBytes(key, 3));
}

function freeze() {
  if (handing) return;
  for (const [key, sources] of holds) {
    if (sources.size > 0) send(current, keyBytes(key, 3));
  }
  handing = true;
  handSince = performance.now();
}

function thaw() {
  handing = false;
  holdPicture = false;
  for (const [key, sources] of holds) {
    if (sources.size > 0) send(current, keyBytes(key, 1));
  }
  sendLook();
}

function unholdAll(prefix) {
  for (const [key, sources] of holds) {
    for (const source of [...sources]) {
      if (source.startsWith(prefix)) unhold(key, source);
    }
  }
}

function tap(key, frames = 2) {
  const source = `tap:${performance.now()}:${taps.length}`;
  hold(key, source);
  taps.push({ key, source, frames });
}

function sizeFor(index) {
  const aspect = Math.max(0.4, Math.min(2.6, innerWidth / Math.max(1, innerHeight - bar)));
  const pixels = TIERS[index];
  const width = Math.max(32, Math.round(Math.sqrt(pixels * aspect) / 2) * 2);
  const height = Math.max(32, Math.round(Math.sqrt(pixels / aspect) / 2) * 2);
  return [width, height];
}

function roomFor(index) {
  const ratio = Math.min(2, devicePixelRatio || 1);
  return TIERS[index] <= innerWidth * (innerHeight - bar) * ratio * ratio;
}

function toBase64(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}

function fromBase64(text) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) bytes[at] = raw.charCodeAt(at);
  return bytes;
}

function persist(bytes) {
  lastSave = bytes;
  try {
    localStorage.setItem(storeKey, toBase64(bytes));
  } catch {
    lastSave = bytes;
  }
}

function restore() {
  try {
    const text = localStorage.getItem(storeKey);
    return text ? fromBase64(text) : null;
  } catch {
    return null;
  }
}

function fail(message) {
  stopped = true;
  card.classList.remove('gone');
  for (const line of card.querySelectorAll('p')) line.textContent = message;
}

function wake() {
  card.classList.add('gone');
}

function hire(index, save, probe = false) {
  const [width, height] = sizeFor(index);
  const session = {
    tier: index,
    width,
    height,
    control: new Int32Array(new SharedArrayBuffer(8)),
    data: new Uint8Array(new SharedArrayBuffer(4096)),
    worker: spare ?? new Worker(new URL('./host/worker.mjs', import.meta.url), { type: 'module' }),
    frames: 0,
    last: 0,
    touched: false,
    probe,
    reader: null,
  };
  spare = null;
  session.reader = new FrameReader((frame) => shown(session, frame));
  const stdin = threads > 0 ? 'block' : 'nowait';
  session.crew = attend(
    () => new Worker(new URL('./host/worker.mjs', import.meta.url), { type: 'module' }),
    { control: session.control.buffer, data: session.data.buffer, size: { rows: 24, columns: 80 }, stdin },
    (message) => handle(message),
    threads > 1 ? threads + 1 : threads,
    save ? { [SAVE_NAME]: save } : {},
  );
  session.worker.onmessage = (event) => {
    if (!session.crew.take(event.data)) handle(event.data);
  };
  const handle = (message) => {
    if (message.type === 'stdout') {
      session.reader.write(message.chunk);
    } else if (message.type === 'file' && message.name === SAVE_NAME && message.bytes && message.bytes.length >= SAVE_HEAD + 4) {
      saved(session, message.bytes);
    } else if (message.type === 'exit') {
      left(session, message);
    }
  };
  session.worker.onerror = (event) => left(session, { status: 134, reason: event.message });
  const mode = threads > 0 ? ['--threads', String(threads)] : ['--single'];
  const args = ['lanternwold', ...mode, '--raw', '--size', `${width}x${height}`, '--samples', '1', '--fps', probe ? '240' : '60',
    '--seed', String(seed), '--save', SAVE_NAME];
  session.worker.postMessage({
    type: 'start',
    module,
    control: session.control.buffer,
    data: session.data.buffer,
    size: { rows: 24, columns: 80 },
    args,
    env: [],
    stdin,
    files: save ? { [SAVE_NAME]: save } : {},
  });
  send(session, keyBytes('q', 3));
  session.touched = false;
  return session;
}

function retire(session) {
  if (!session) return;
  session.crew.stop();
  session.worker.terminate();
}

function left(session, message) {
  if (session === next) {
    next = null;
    thaw();
    return;
  }
  if (session !== current || paused) return;
  fail(`The game stopped with status ${message.status}${message.reason ? `: ${message.reason}` : ''}`);
}

function saved(session, bytes) {
  if (session !== current) return;
  persist(bytes);
  if (paused) {
    retire(current);
    current = null;
    return;
  }
  if (wanted !== null && !next) {
    next = hire(wanted, bytes);
    wanted = null;
  }
}

function reshape(index) {
  if (next || wanted !== null || stopped || paused || !current) return;
  freeze();
  if (!current.touched) {
    next = hire(index, lastSave);
    return;
  }
  wanted = index;
  wantedSince = performance.now();
  holdPicture = true;
  send(current, keyBytes('m', 1));
  send(current, keyBytes('m', 3));
}

function adapt(now, spent) {
  cost = cost === 0 ? spent : cost + (spent - cost) * 0.12;
  if (fixed || now < quietUntil || next || wanted !== null) {
    slowSince = 0;
    fastSince = 0;
    return;
  }
  if (cost > TOO_SLOW && tier > 0) {
    fastSince = 0;
    if (slowSince === 0) slowSince = now;
    if (now - slowSince > 900) {
      ceiling = tier;
      ceilingUntil = now + Math.min(40000, 5000 * 2 ** strikes);
      strikes += 1;
      move(tier - 1);
    }
    return;
  }
  slowSince = 0;
  let up = tier;
  while (up + 1 < TIERS.length && roomFor(up + 1) && !(up + 1 >= ceiling && now < ceilingUntil)
    && cost * TIERS[up + 1] / TIERS[tier] < FAST_ENOUGH) {
    up += 1;
  }
  if (up === tier) {
    fastSince = 0;
    return;
  }
  if (fastSince === 0) fastSince = now;
  if (now - fastSince > (current.probe ? 250 : 1500) && (current.probe || resting(now))) move(up);
}

function resting(now) {
  if (now - lastInput < 400) return false;
  for (const sources of holds.values()) {
    if (sources.size > 0) return false;
  }
  return true;
}

function move(index) {
  slowSince = 0;
  fastSince = 0;
  reshape(index);
}

function lookBytes(yaw, pitch) {
  const part = (angle) => 32768 + Math.round(Math.max(-LOOK_MOST, Math.min(LOOK_MOST, angle)) / LOOK_UNIT);
  return encoder.encode(`\x1b[${part(yaw)};${part(pitch)}v`);
}

function sendLook() {
  look.timer = 0;
  if (handing || (look.yaw === 0 && look.pitch === 0)) return;
  if (!current || paused || stopped) {
    look.yaw = 0;
    look.pitch = 0;
    return;
  }
  if (!send(current, lookBytes(look.yaw, look.pitch))) {
    look.timer = setTimeout(sendLook, LOOK_EVERY);
    return;
  }
  look.yaw = 0;
  look.pitch = 0;
  look.sent = performance.now();
}

function turn(yaw, pitch) {
  lastInput = performance.now();
  look.yaw = Math.max(-LOOK_MOST, Math.min(LOOK_MOST, look.yaw + yaw));
  look.pitch = Math.max(-LOOK_MOST, Math.min(LOOK_MOST, look.pitch + pitch));
  if (look.timer !== 0) return;
  const wait = LOOK_EVERY - (performance.now() - look.sent);
  if (wait <= 0) sendLook();
  else look.timer = setTimeout(sendLook, wait);
}

function shown(session, frame) {
  const now = performance.now();
  if (session === next) {
    retire(current);
    current = next;
    next = null;
    tier = session.tier;
    cost = 0;
    quietUntil = now + 1200;
    try {
      if (!fixed) localStorage.setItem(tierKey, String(tier));
    } catch {
      quietUntil = now + 1200;
    }
    switches += 1;
    stats.dataset.switches = String(switches);
    stats.dataset.handover = handing ? (now - handSince).toFixed(0) : '0';
    thaw();
  }
  if (session !== current) return;
  if (!holdPicture && (view.width !== frame.width || view.height !== frame.height)) {
    view.width = frame.width;
    view.height = frame.height;
  }
  if (!holdPicture) context.putImageData(new ImageData(frame.pixels, frame.width, frame.height), 0, 0);
  session.frames += 1;
  if (session.frames === 1) document.body.classList.add('running');
  const spent = session.last === 0 ? 0 : now - session.last;
  session.last = now;
  for (let at = taps.length - 1; at >= 0; at -= 1) {
    taps[at].frames -= 1;
    if (taps[at].frames <= 0) {
      unhold(taps[at].key, taps[at].source);
      taps.splice(at, 1);
    }
  }
  if (spent > 0 && session.frames > 3) adapt(now, spent);
  shownFrames += 1;
  if (now - shownSince >= 500) {
    fps = shownFrames * 1000 / (now - shownSince);
    shownFrames = 0;
    shownSince = now;
    stats.textContent = `${Math.round(fps)} fps  ${frame.width}x${frame.height}`;
    stats.dataset.fps = fps.toFixed(1);
    stats.dataset.size = `${frame.width}x${frame.height}`;
    stats.dataset.threads = String(threads);
  }
  if (wanted !== null && now - wantedSince > 1500) {
    next = hire(wanted, lastSave);
    wanted = null;
  }
}

function toggleHelp(show) {
  help.hidden = show === undefined ? !help.hidden : !show;
  if (!help.hidden) {
    wake();
    if (document.pointerLockElement) document.exitPointerLock();
  }
}

const CODES = {
  KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyE: 'e', KeyU: 'u', KeyR: 'r', KeyO: 'o', KeyF: 'f', KeyT: 't', KeyG: 'g',
  KeyC: 'c', ShiftLeft: 'c', ShiftRight: 'c', Space: ' ', KeyI: 'i', KeyJ: 'j', KeyK: 'k', KeyL: 'l',
  ArrowUp: 'i', ArrowDown: 'k', ArrowLeft: 'j', ArrowRight: 'l', BracketRight: ']', BracketLeft: '[',
  Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5', Digit6: '6', Digit7: '7', Digit8: '8', Digit9: '9',
};

addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.code === 'KeyH') {
    if (!event.repeat) toggleHelp();
    return;
  }
  if (event.code === 'Escape') {
    toggleHelp(false);
    return;
  }
  const key = CODES[event.code];
  if (!key) return;
  event.preventDefault();
  if (event.repeat) return;
  wake();
  hold(key, `key:${event.code}`);
});

addEventListener('keyup', (event) => {
  const key = CODES[event.code];
  if (key) unhold(key, `key:${event.code}`);
});

addEventListener('blur', () => {
  unholdAll('key:');
  unholdAll('mouse:');
});

view.addEventListener('contextmenu', (event) => event.preventDefault());

view.addEventListener('wheel', (event) => {
  event.preventDefault();
  tap(event.deltaY > 0 ? ']' : '[');
}, { passive: false });

document.addEventListener('mousemove', (event) => {
  if (document.pointerLockElement !== view) return;
  turn(event.movementX * LOOK_MOUSE, -event.movementY * LOOK_MOUSE);
});

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== view) unholdAll('mouse:');
});

function moveStick(event) {
  const reach = pad.offsetWidth / 2;
  let dx = (event.clientX - stick.cx) / reach;
  let dy = (event.clientY - stick.cy) / reach;
  const length = Math.hypot(dx, dy);
  if (length > 1) {
    dx /= length;
    dy /= length;
  }
  knob.style.transform = `translate(${dx * reach * 0.7}px,${dy * reach * 0.7}px)`;
  const wants = { w: dy < -0.35, s: dy > 0.35, a: dx < -0.35, d: dx > 0.35 };
  for (const [key, on] of Object.entries(wants)) {
    if (on) hold(key, 'stick');
    else unhold(key, 'stick');
  }
}

view.addEventListener('pointerdown', (event) => {
  if (stopped) return;
  if (!help.hidden) toggleHelp(false);
  if (event.pointerType === 'mouse') {
    if (document.pointerLockElement !== view) {
      wake();
      if (view.requestPointerLock) {
        const asked = view.requestPointerLock();
        if (asked && asked.catch) asked.catch(() => {});
      }
      return;
    }
    if (event.button === 0) hold('e', 'mouse:0');
    else if (event.button === 2) hold('r', 'mouse:2');
    return;
  }
  event.preventDefault();
  document.body.classList.add('touching');
  wake();
  view.setPointerCapture(event.pointerId);
  const inPad = event.clientX < innerWidth * 0.45 && event.clientY > innerHeight * 0.4;
  if (inPad && stick.id === -1) {
    const box = pad.getBoundingClientRect();
    stick.id = event.pointerId;
    stick.cx = box.left + box.width / 2;
    stick.cy = box.top + box.height / 2;
    moveStick(event);
  } else {
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY, x0: event.clientX, y0: event.clientY, t: performance.now() });
  }
});

view.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse') return;
  if (event.pointerId === stick.id) {
    moveStick(event);
    return;
  }
  const finger = fingers.get(event.pointerId);
  if (finger) {
    turn((event.clientX - finger.x) * LOOK_TOUCH, -(event.clientY - finger.y) * LOOK_TOUCH);
    finger.x = event.clientX;
    finger.y = event.clientY;
  }
});

function release(event) {
  if (event.pointerType === 'mouse') {
    if (event.button === 0) unhold('e', 'mouse:0');
    else if (event.button === 2) unhold('r', 'mouse:2');
    return;
  }
  if (event.pointerId === stick.id) {
    stick.id = -1;
    knob.style.transform = '';
    for (const key of ['w', 'a', 's', 'd']) unhold(key, 'stick');
    return;
  }
  const finger = fingers.get(event.pointerId);
  if (finger) {
    fingers.delete(event.pointerId);
    const still = Math.hypot(event.clientX - finger.x0, event.clientY - finger.y0) < 12;
    if (still && performance.now() - finger.t < 300) tap('e', 3);
  }
}

view.addEventListener('pointerup', release);
view.addEventListener('pointercancel', release);

function press(id, down, up) {
  const button = document.getElementById(id);
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    if (event.pointerType !== 'mouse') document.body.classList.add('touching');
    wake();
    button.setPointerCapture(event.pointerId);
    button.classList.add('on');
    down();
  });
  const end = () => {
    button.classList.remove('on');
    if (up) up();
  };
  button.addEventListener('pointerup', end);
  button.addEventListener('pointercancel', end);
}

press('b-dig', () => hold('e', 'button'), () => unhold('e', 'button'));
press('b-place', () => hold('r', 'button'), () => unhold('r', 'button'));
press('b-jump', () => hold(' ', 'button'), () => unhold(' ', 'button'));
press('b-down', () => hold('c', 'button'), () => unhold('c', 'button'));
press('b-fly', () => tap('f'));
press('b-time', () => tap('t'));

document.getElementById('b-help').addEventListener('click', () => toggleHelp());
document.getElementById('b-close').addEventListener('click', () => toggleHelp(false));

document.getElementById('b-new').addEventListener('click', () => {
  const fresh = Math.floor(Math.random() * 4294967296);
  location.search = `?seed=${fresh}`;
});

document.getElementById('b-undo').addEventListener('click', () => {
  toggleHelp(false);
  if (!current || next || wanted !== null) return;
  tap('m');
  setTimeout(() => {
    if (!lastSave || lastSave.length < SAVE_HEAD + 4 || next) return;
    const bare = lastSave.slice(0, SAVE_HEAD + 4);
    bare.fill(0, SAVE_HEAD);
    persist(bare);
    next = hire(tier, bare);
  }, 400);
});

addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!current) return;
    const [width, height] = sizeFor(tier);
    if (width !== current.width || height !== current.height) reshape(tier);
  }, 350);
});

document.addEventListener('visibilitychange', () => {
  if (stopped || !module) return;
  if (document.hidden) {
    paused = true;
    handing = false;
    holdPicture = false;
    unholdAll('');
    retire(next);
    next = null;
    wanted = null;
    send(current, keyBytes('m', 1));
    send(current, keyBytes('m', 3));
    setTimeout(() => {
      if (paused && current) {
        retire(current);
        current = null;
      }
    }, 600);
  } else if (paused) {
    paused = false;
    cost = 0;
    quietUntil = performance.now() + 1200;
    if (!current) current = hire(tier, lastSave);
  }
});

async function isolate() {
  if (!('serviceWorker' in navigator) || !isSecureContext) return false;
  if (sessionStorage.getItem('rattle-wasm:reloaded')) return false;
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await Promise.race([
      new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true })),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  }
  sessionStorage.setItem('rattle-wasm:reloaded', '1');
  location.reload();
  return true;
}

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function link(target, text, href) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.textContent = text;
  target.replaceChildren(anchor);
}

async function facts(bytes, build) {
  const digest = hex(await crypto.subtle.digest('SHA-256', bytes));
  const moduleLine = document.getElementById('f-module');
  if (!build) {
    moduleLine.textContent = `${digest} (computed in this page; build.json is missing)`;
    return;
  }
  const same = digest === build.module_sha256;
  moduleLine.textContent = same
    ? `${digest} (computed in this page, equal to build.json)`
    : `${digest} (computed in this page; build.json says ${build.module_sha256})`;
  link(document.getElementById('f-game'), build.game_commit, `https://github.com/mikamika06/lanternwold/tree/${build.game_commit}`);
  link(document.getElementById('f-compiler'), build.compiler_sha256, 'https://github.com/mikamika06/rattleup/releases/tag/rattle-3237c1496');
  link(document.getElementById('f-tool'), build.rattle_wasm_commit, `https://github.com/mikamika06/rattle-wasm/tree/${build.rattle_wasm_commit}`);
}

async function start() {
  if (!globalThis.crossOriginIsolated) {
    let reloading = false;
    try {
      reloading = await isolate();
    } catch {
      reloading = false;
    }
    if (!reloading) fail('This browser gives the page no shared memory, which the game needs to read keys');
    return;
  }
  sessionStorage.removeItem('rattle-wasm:reloaded');
  const stored = Number.parseInt(localStorage.getItem(tierKey), 10);
  const known = Number.isFinite(stored) && stored >= 0 && stored < TIERS.length && roomFor(stored);
  if (fixed) tier = fixedTier;
  else if (known) tier = stored;
  const pending = fetch('build.json').then((response) => (response.ok ? response.json() : null)).catch(() => null);
  spare = new Worker(new URL('./host/worker.mjs', import.meta.url), { type: 'module' });
  const response = await fetch('lanternwold.wasm');
  if (!response.ok) {
    fail('The module lanternwold.wasm is missing');
    return;
  }
  const copy = response.clone().arrayBuffer();
  module = await WebAssembly.compileStreaming(response);
  lastSave = restore();
  shownSince = performance.now();
  quietUntil = fixed || known ? shownSince + 1200 : shownSince + 350;
  if (!document.hidden) current = hire(tier, lastSave, !fixed && !known);
  else paused = true;
  facts(await copy, await pending);
}

start();
