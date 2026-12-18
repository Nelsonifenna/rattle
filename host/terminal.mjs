const BASE = [
  0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5,
  0x666666, 0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xffffff,
];

function indexed(number) {
  if (number < 16) return BASE[number];
  if (number < 232) {
    const value = number - 16;
    const level = (part) => (part === 0 ? 0 : 55 + part * 40);
    return (level(Math.floor(value / 36)) << 16) | (level(Math.floor(value / 6) % 6) << 8) | level(value % 6);
  }
  const gray = 8 + (number - 232) * 10;
  return (gray << 16) | (gray << 8) | gray;
}

const css = (color) => `#${color.toString(16).padStart(6, '0')}`;

export class Terminal {
  constructor(canvas, columns, rows, options = {}) {
    this.canvas = canvas;
    this.columns = columns;
    this.rows = rows;
    this.fontSize = options.fontSize ?? 16;
    this.family = options.family ?? 'Menlo, Consolas, "DejaVu Sans Mono", monospace';
    this.defaultFg = 0xd4d4d4;
    this.defaultBg = 0x101014;
    this.reply = options.reply ?? (() => {});
    this.keyFlags = [];
    this.state = 0;
    this.prefix = 0;
    this.numbers = new Int32Array(24);
    this.filled = 0;
    this.need = 0;
    this.code = 0;
    this.resize(columns, rows);
    this.scheduled = false;
  }

  resize(columns, rows) {
    this.columns = columns;
    this.rows = rows;
    const count = columns * rows;
    this.chars = new Uint32Array(count).fill(32);
    this.fgs = new Uint32Array(count).fill(this.defaultFg);
    this.bgs = new Uint32Array(count).fill(this.defaultBg);
    this.dirty = new Uint8Array(count).fill(1);
    this.x = 0;
    this.y = 0;
    this.fg = this.defaultFg;
    this.bg = this.defaultBg;
    this.inverse = false;
    const context = this.canvas.getContext('2d');
    const ratio = globalThis.devicePixelRatio || 1;
    context.font = `${this.fontSize}px ${this.family}`;
    this.cellWidth = Math.ceil(context.measureText('M').width);
    this.cellHeight = Math.ceil(this.fontSize * 1.25);
    this.canvas.width = Math.round(columns * this.cellWidth * ratio);
    this.canvas.height = Math.round(rows * this.cellHeight * ratio);
    this.canvas.style.width = `${columns * this.cellWidth}px`;
    this.canvas.style.height = `${rows * this.cellHeight}px`;
    this.ratio = ratio;
    this.context = context;
  }

  text() {
    const lines = [];
    for (let row = 0; row < this.rows; row += 1) {
      let line = '';
      for (let column = 0; column < this.columns; column += 1) {
        line += String.fromCodePoint(this.chars[row * this.columns + column]);
      }
      lines.push(line.replace(/\s+$/, ''));
    }
    return lines.join('\n');
  }

  cell(column, row) {
    const index = row * this.columns + column;
    return { char: String.fromCodePoint(this.chars[index]), fg: this.fgs[index], bg: this.bgs[index] };
  }

  write(bytes) {
    const count = bytes.length;
    for (let index = 0; index < count; index += 1) {
      const byte = bytes[index];
      if (this.state === 0) {
        if (this.need > 0) {
          if ((byte & 0xc0) === 0x80) {
            this.code = (this.code << 6) | (byte & 0x3f);
            this.need -= 1;
            if (this.need === 0) this.print(this.code);
            continue;
          }
          this.need = 0;
        }
        if (byte >= 0x20 && byte < 0x80) this.print(byte);
        else if (byte === 0x1b) this.state = 1;
        else if (byte < 0x20) this.c0(byte);
        else if (byte >= 0xf0) {
          this.code = byte & 0x07;
          this.need = 3;
        } else if (byte >= 0xe0) {
          this.code = byte & 0x0f;
          this.need = 2;
        } else if (byte >= 0xc0) {
          this.code = byte & 0x1f;
          this.need = 1;
        }
      } else if (this.state === 1) {
        if (byte === 0x5b) {
          this.state = 2;
          this.prefix = 0;
          this.filled = 0;
          this.numbers[0] = -1;
        } else {
          this.state = 0;
        }
      } else if (byte >= 0x30 && byte <= 0x39) {
        const now = this.numbers[this.filled];
        this.numbers[this.filled] = (now < 0 ? 0 : now * 10) + (byte - 0x30);
      } else if (byte === 0x3b || byte === 0x3a) {
        if (this.filled < this.numbers.length - 1) this.filled += 1;
        this.numbers[this.filled] = -1;
      } else if (byte >= 0x3c && byte <= 0x3f) {
        this.prefix = byte;
      } else if (byte >= 0x40 && byte <= 0x7e) {
        this.state = 0;
        this.control(byte, this.filled + 1);
      } else if (byte === 0x1b) {
        this.state = 1;
      }
    }
    this.schedule();
  }

  schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    const frame = globalThis.requestAnimationFrame ?? ((callback) => setTimeout(callback, 16));
    frame(() => {
      this.scheduled = false;
      this.render();
    });
  }

  put(index, char, fg, bg) {
    if (this.chars[index] !== char || this.fgs[index] !== fg || this.bgs[index] !== bg) {
      this.chars[index] = char;
      this.fgs[index] = fg;
      this.bgs[index] = bg;
      this.dirty[index] = 1;
    }
  }

  scroll() {
    const width = this.columns;
    this.chars.copyWithin(0, width);
    this.fgs.copyWithin(0, width);
    this.bgs.copyWithin(0, width);
    const start = (this.rows - 1) * width;
    this.chars.fill(32, start);
    this.fgs.fill(this.defaultFg, start);
    this.bgs.fill(this.defaultBg, start);
    this.dirty.fill(1);
  }

  newline() {
    this.y += 1;
    if (this.y >= this.rows) {
      this.y = this.rows - 1;
      this.scroll();
    }
  }

  c0(code) {
    if (code === 0x0a) {
      this.x = 0;
      this.newline();
    } else if (code === 0x0d) {
      this.x = 0;
    } else if (code === 0x08) {
      if (this.x > 0) this.x -= 1;
    } else if (code === 0x09) {
      this.x = Math.min(this.columns - 1, (Math.floor(this.x / 8) + 1) * 8);
    }
  }

  print(code) {
    if (this.x >= this.columns) {
      this.x = 0;
      this.newline();
    }
    const fg = this.inverse ? this.bg : this.fg;
    const bg = this.inverse ? this.fg : this.bg;
    this.put(this.y * this.columns + this.x, code, fg, bg);
    this.x += 1;
  }

  erase(from, to) {
    for (let index = from; index < to; index += 1) this.put(index, 32, this.fg, this.bg);
  }

  keyMode() {
    return this.keyFlags.length > 0 ? this.keyFlags[this.keyFlags.length - 1] : 0;
  }

  control(final, count) {
    const numbers = this.numbers;
    const first = numbers[0];
    if (this.prefix !== 0) {
      if (final !== 0x75) return;
      if (this.prefix === 0x3e) {
        this.keyFlags.push(first < 0 ? 0 : first);
      } else if (this.prefix === 0x3c) {
        let pops = first < 1 ? 1 : first;
        while (pops > 0 && this.keyFlags.length > 0) {
          this.keyFlags.pop();
          pops -= 1;
        }
      } else if (this.prefix === 0x3f) {
        this.reply(`\x1b[?${this.keyMode()}u`);
      }
      return;
    }
    const amount = first < 1 ? 1 : first;
    const here = this.y * this.columns + this.x;
    switch (final) {
      case 0x48:
      case 0x66: {
        const column = count > 1 && numbers[1] > 0 ? numbers[1] : 1;
        this.y = Math.min(this.rows - 1, amount - 1);
        this.x = Math.min(this.columns - 1, column - 1);
        break;
      }
      case 0x41:
        this.y = Math.max(0, this.y - amount);
        break;
      case 0x42:
        this.y = Math.min(this.rows - 1, this.y + amount);
        break;
      case 0x43:
        this.x = Math.min(this.columns - 1, this.x + amount);
        break;
      case 0x44:
        this.x = Math.max(0, this.x - amount);
        break;
      case 0x47:
        this.x = Math.min(this.columns - 1, amount - 1);
        break;
      case 0x64:
        this.y = Math.min(this.rows - 1, amount - 1);
        break;
      case 0x4a:
        if (first === 2 || first === 3) this.erase(0, this.columns * this.rows);
        else if (first === 1) this.erase(0, here + 1);
        else this.erase(here, this.columns * this.rows);
        break;
      case 0x4b:
        if (first === 2) this.erase(this.y * this.columns, (this.y + 1) * this.columns);
        else if (first === 1) this.erase(this.y * this.columns, here + 1);
        else this.erase(here, (this.y + 1) * this.columns);
        break;
      case 0x6d:
        this.style(numbers, count);
        break;
      case 0x6e:
        if (first === 6) this.reply(`\x1b[${this.y + 1};${Math.min(this.x, this.columns - 1) + 1}R`);
        else if (first === 5) this.reply('\x1b[0n');
        break;
      default:
        break;
    }
  }

  style(numbers, count) {
    for (let index = 0; index < count; index += 1) {
      const number = numbers[index] < 0 ? 0 : numbers[index];
      if (number === 0) {
        this.fg = this.defaultFg;
        this.bg = this.defaultBg;
        this.inverse = false;
      } else if (number === 7) {
        this.inverse = true;
      } else if (number === 27) {
        this.inverse = false;
      } else if (number >= 30 && number <= 37) {
        this.fg = BASE[number - 30];
      } else if (number >= 40 && number <= 47) {
        this.bg = BASE[number - 40];
      } else if (number >= 90 && number <= 97) {
        this.fg = BASE[number - 90 + 8];
      } else if (number >= 100 && number <= 107) {
        this.bg = BASE[number - 100 + 8];
      } else if (number === 39) {
        this.fg = this.defaultFg;
      } else if (number === 49) {
        this.bg = this.defaultBg;
      } else if (number === 38 || number === 48) {
        const value = (offset) => (index + offset < count && numbers[index + offset] > 0 ? numbers[index + offset] : 0);
        let color = -1;
        if (value(1) === 5) {
          color = indexed(value(2) & 255);
          index += 2;
        } else if (value(1) === 2) {
          color = ((value(2) & 255) << 16) | ((value(3) & 255) << 8) | (value(4) & 255);
          index += 4;
        }
        if (color >= 0) {
          if (number === 38) this.fg = color;
          else this.bg = color;
        }
      }
    }
  }

  render() {
    const context = this.context;
    const width = this.cellWidth;
    const height = this.cellHeight;
    context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    context.font = `${this.fontSize}px ${this.family}`;
    context.textBaseline = 'top';
    for (let row = 0; row < this.rows; row += 1) {
      for (let column = 0; column < this.columns; column += 1) {
        const index = row * this.columns + column;
        if (!this.dirty[index]) continue;
        this.dirty[index] = 0;
        const left = column * width;
        const top = row * height;
        const char = this.chars[index];
        context.fillStyle = css(this.bgs[index]);
        context.fillRect(left, top, width, height);
        if (char === 32) continue;
        context.fillStyle = css(this.fgs[index]);
        if (char === 0x2580) {
          context.fillRect(left, top, width, height / 2);
        } else if (char === 0x2584) {
          context.fillRect(left, top + height / 2, width, height / 2);
        } else if (char === 0x2588) {
          context.fillRect(left, top, width, height);
        } else {
          context.fillText(String.fromCodePoint(char), left, top + (height - this.fontSize) / 2);
        }
      }
    }
  }
}
