const ENOENT = 2n;
const EBADF = 9n;
const EEXIST = 17n;
const ENOTDIR = 20n;
const EISDIR = 21n;
const EINVAL = 22n;
const ESPIPE = 29n;

const O_ACCMODE = 3;
const O_CREAT = 0o100;
const O_EXCL = 0o200;
const O_TRUNC = 0o1000;
const O_APPEND = 0o2000;
const O_DIRECTORY = 0o200000;
const AT_FDCWD = -100;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;

function clean(path) {
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

export class Files {
  constructor(initial = {}, onChange = () => {}) {
    this.files = new Map();
    this.folders = new Set(['']);
    this.open = new Map();
    this.isTaken = (fd) => fd < 3;
    this.onChange = onChange;
    this.inodes = new Map();
    for (const [path, bytes] of Object.entries(initial)) {
      const name = clean(path);
      this.files.set(name, Uint8Array.from(bytes));
      this.addParents(name);
    }
  }

  addParents(name) {
    const parts = name.split('/');
    for (let count = 1; count < parts.length; count += 1) this.folders.add(parts.slice(0, count).join('/'));
  }

  addFolder(path) {
    const name = clean(path);
    this.addParents(name);
    this.folders.add(name);
  }

  inode(name) {
    if (!this.inodes.has(name)) this.inodes.set(name, this.inodes.size + 2);
    return this.inodes.get(name);
  }

  resolve(folder, path) {
    if (path.startsWith('/')) return clean(path);
    if (folder === AT_FDCWD) return clean(path);
    const entry = this.open.get(folder);
    if (!entry || !entry.folder) return null;
    return clean(`${entry.name}/${path}`);
  }

  parentExists(name) {
    const cut = name.lastIndexOf('/');
    return this.folders.has(cut < 0 ? '' : name.slice(0, cut));
  }

  openAt(folder, path, flags) {
    const name = this.resolve(folder, path);
    if (name === null) return -EBADF;
    if (this.folders.has(name)) {
      if ((flags & O_ACCMODE) !== 0) return -EISDIR;
      const fd = this.lowest();
      this.open.set(fd, { name, folder: true, position: 0, flags });
      return BigInt(fd);
    }
    if (flags & O_DIRECTORY) return this.files.has(name) ? -ENOTDIR : -ENOENT;
    if (!this.files.has(name)) {
      if (!(flags & O_CREAT)) return -ENOENT;
      if (!this.parentExists(name)) return -ENOENT;
      this.files.set(name, new Uint8Array(0));
      this.onChange(name, this.files.get(name));
    } else if ((flags & O_CREAT) && (flags & O_EXCL)) {
      return -EEXIST;
    }
    if ((flags & O_TRUNC) && (flags & O_ACCMODE) !== 0) {
      this.files.set(name, new Uint8Array(0));
      this.onChange(name, this.files.get(name));
    }
    const fd = this.lowest();
    this.open.set(fd, { name, folder: false, position: 0, flags, changed: false });
    return BigInt(fd);
  }

  lowest() {
    let fd = 0;
    while (this.open.has(fd) || this.isTaken(fd)) fd += 1;
    return fd;
  }

  share(from, to) {
    this.open.set(to, this.open.get(from));
  }

  close(fd) {
    const entry = this.open.get(fd);
    if (!entry) return -EBADF;
    this.open.delete(fd);
    if (entry.changed && this.files.has(entry.name)) this.onChange(entry.name, this.files.get(entry.name));
    return 0n;
  }

  has(fd) {
    return this.open.has(fd);
  }

  read(fd, target, offset = null) {
    const entry = this.open.get(fd);
    if (!entry) return -EBADF;
    if (entry.folder) return -EISDIR;
    if ((entry.flags & O_ACCMODE) === 1) return -EBADF;
    const data = this.files.get(entry.name) ?? new Uint8Array(0);
    const from = offset === null ? entry.position : offset;
    const count = Math.max(0, Math.min(target.length, data.length - from));
    target.set(data.subarray(from, from + count));
    if (offset === null) entry.position += count;
    return BigInt(count);
  }

  write(fd, source, offset = null) {
    const entry = this.open.get(fd);
    if (!entry) return -EBADF;
    if (entry.folder) return -EISDIR;
    if ((entry.flags & O_ACCMODE) === 0) return -EBADF;
    let data = this.files.get(entry.name) ?? new Uint8Array(0);
    let from = offset === null ? entry.position : offset;
    if (offset === null && (entry.flags & O_APPEND)) from = data.length;
    const end = from + source.length;
    if (end > data.length) {
      const grown = new Uint8Array(Math.max(end, Math.min(data.length * 2, end + (1 << 20))));
      grown.set(data);
      data = grown.subarray(0, end);
    }
    data.set(source, from);
    this.files.set(entry.name, data);
    entry.changed = true;
    if (offset === null) entry.position = end;
    return BigInt(source.length);
  }

  seek(fd, offset, whence) {
    const entry = this.open.get(fd);
    if (!entry) return -EBADF;
    if (entry.folder) return -ESPIPE;
    const size = (this.files.get(entry.name) ?? []).length;
    const base = whence === 0 ? 0 : whence === 1 ? entry.position : whence === 2 ? size : -1;
    if (base < 0 || base + offset < 0) return -EINVAL;
    entry.position = base + offset;
    return BigInt(entry.position);
  }

  truncate(fd, size) {
    const entry = this.open.get(fd);
    if (!entry || entry.folder) return -EBADF;
    const data = this.files.get(entry.name) ?? new Uint8Array(0);
    const next = new Uint8Array(size);
    next.set(data.subarray(0, Math.min(size, data.length)));
    this.files.set(entry.name, next);
    entry.changed = true;
    return 0n;
  }

  describe(name) {
    if (this.folders.has(name)) return { mode: S_IFDIR | 0o755, size: 0, inode: this.inode(`${name}/`) };
    if (this.files.has(name)) return { mode: S_IFREG | 0o644, size: this.files.get(name).length, inode: this.inode(name) };
    return null;
  }

  describeOpen(fd) {
    const entry = this.open.get(fd);
    return entry ? this.describe(entry.name) : null;
  }

  describeAt(folder, path) {
    if (path === '' && folder !== AT_FDCWD) return this.describeOpen(folder);
    const name = this.resolve(folder, path);
    return name === null ? null : this.describe(name);
  }

  makeFolder(folder, path) {
    const name = this.resolve(folder, path);
    if (name === null) return -EBADF;
    if (this.folders.has(name) || this.files.has(name)) return -EEXIST;
    if (!this.parentExists(name)) return -ENOENT;
    this.folders.add(name);
    return 0n;
  }

  remove(folder, path, wantsFolder) {
    const name = this.resolve(folder, path);
    if (name === null) return -EBADF;
    if (wantsFolder) {
      if (!this.folders.has(name)) return this.files.has(name) ? -ENOTDIR : -ENOENT;
      this.folders.delete(name);
      return 0n;
    }
    if (this.folders.has(name)) return -EISDIR;
    if (!this.files.delete(name)) return -ENOENT;
    this.onChange(name, null);
    return 0n;
  }

  rename(fromFolder, from, toFolder, to) {
    const source = this.resolve(fromFolder, from);
    const target = this.resolve(toFolder, to);
    if (source === null || target === null) return -EBADF;
    if (!this.files.has(source)) return -ENOENT;
    if (!this.parentExists(target)) return -ENOENT;
    this.files.set(target, this.files.get(source));
    this.files.delete(source);
    for (const entry of this.open.values()) if (entry.name === source) entry.name = target;
    this.onChange(source, null);
    this.onChange(target, this.files.get(target));
    return 0n;
  }
}

export function fileCalls(files, access) {
  const { bytes, view, at } = access;
  const decoder = new TextDecoder();
  const text = (pointer, size) => decoder.decode(bytes(pointer, size).slice()).replace(/\0+$/, '');
  const signed = (value) => Number(BigInt.asIntN(32, value));
  const seconds = () => BigInt(Math.floor(Date.now() / 1000));

  function writeStat(pointer, found) {
    const data = view();
    const base = at(pointer);
    bytes(pointer, 144n).fill(0);
    data.setBigUint64(base, 1n, true);
    data.setBigUint64(base + 8, BigInt(found.inode), true);
    data.setBigUint64(base + 16, 1n, true);
    data.setUint32(base + 24, found.mode, true);
    data.setBigInt64(base + 48, BigInt(found.size), true);
    data.setBigInt64(base + 56, 4096n, true);
    data.setBigInt64(base + 64, BigInt(Math.ceil(found.size / 512)), true);
    for (const offset of [72, 88, 104]) data.setBigInt64(base + offset, seconds(), true);
    return 0n;
  }

  function writeStatx(pointer, found) {
    const data = view();
    const base = at(pointer);
    bytes(pointer, 256n).fill(0);
    data.setUint32(base, 0x7ff, true);
    data.setUint32(base + 4, 4096, true);
    data.setUint32(base + 16, 1, true);
    data.setUint16(base + 28, found.mode, true);
    data.setBigUint64(base + 32, BigInt(found.inode), true);
    data.setBigUint64(base + 40, BigInt(found.size), true);
    data.setBigUint64(base + 48, BigInt(Math.ceil(found.size / 512)), true);
    for (const offset of [64, 80, 96, 112]) data.setBigInt64(base + offset, seconds(), true);
    return 0n;
  }

  return {
    openat: (folder, path, flags, mode, size) => files.openAt(signed(folder), text(path, size), Number(flags)),
    close: (fd) => files.close(Number(fd)),
    lseek: (fd, offset, whence) => files.seek(Number(fd), Number(BigInt.asIntN(64, offset)), Number(whence)),
    pread64: (fd, pointer, size, offset) => files.read(Number(fd), bytes(pointer, size), Number(offset)),
    pwrite64: (fd, pointer, size, offset) => files.write(Number(fd), bytes(pointer, size).slice(), Number(offset)),
    ftruncate: (fd, size) => files.truncate(Number(fd), Number(size)),
    fsync: (fd) => (files.has(Number(fd)) ? 0n : -EBADF),
    fdatasync: (fd) => (files.has(Number(fd)) ? 0n : -EBADF),
    fstat(fd, pointer) {
      const found = files.describeOpen(Number(fd)) ?? access.describe(Number(fd));
      return found ? writeStat(pointer, found) : -EBADF;
    },
    readlink(path, pointer, most, size) {
      return files.describeAt(AT_FDCWD, text(path, size)) ? -EINVAL : -ENOENT;
    },
    readlinkat(folder, path, pointer, most, size) {
      return files.describeAt(signed(folder), text(path, size)) ? -EINVAL : -ENOENT;
    },
    newfstatat(folder, path, pointer, flags, size) {
      const found = files.describeAt(signed(folder), text(path, size));
      return found ? writeStat(pointer, found) : -ENOENT;
    },
    statx(folder, path, flags, mask, pointer, size) {
      const found = files.describeAt(signed(folder), text(path, size));
      return found ? writeStatx(pointer, found) : -ENOENT;
    },
    mkdir: (path, mode, size) => files.makeFolder(AT_FDCWD, text(path, size)),
    mkdirat: (folder, path, mode, size) => files.makeFolder(signed(folder), text(path, size)),
    unlink: (path, size) => files.remove(AT_FDCWD, text(path, size), false),
    unlinkat: (folder, path, flags, size) => files.remove(signed(folder), text(path, size), (Number(flags) & 0x200) !== 0),
    rename: (from, to, fromSize, toSize) => files.rename(AT_FDCWD, text(from, fromSize), AT_FDCWD, text(to, toSize)),
    renameat: (fromFolder, from, toFolder, to, fromSize, toSize) =>
      files.rename(signed(fromFolder), text(from, fromSize), signed(toFolder), text(to, toSize)),
    renameat2: (fromFolder, from, toFolder, to, flags, fromSize, toSize) =>
      files.rename(signed(fromFolder), text(from, fromSize), signed(toFolder), text(to, toSize)),
  };
}
