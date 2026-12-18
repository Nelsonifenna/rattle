const HEADER = 16;

export class FrameReader {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.header = new Uint8Array(HEADER);
    this.headerFilled = 0;
    this.pixels = null;
    this.filled = 0;
    this.width = 0;
    this.height = 0;
    this.number = 0;
    this.lost = 0;
  }

  write(chunk) {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.pixels === null) {
        const take = Math.min(HEADER - this.headerFilled, chunk.length - offset);
        this.header.set(chunk.subarray(offset, offset + take), this.headerFilled);
        this.headerFilled += take;
        offset += take;
        if (this.headerFilled < HEADER) return;
        const view = new DataView(this.header.buffer);
        if (view.getUint32(0, false) !== 0x48424631) {
          this.header.copyWithin(0, 1);
          this.headerFilled = HEADER - 1;
          this.lost += 1;
          continue;
        }
        this.width = view.getUint32(4, true);
        this.height = view.getUint32(8, true);
        this.number = view.getUint32(12, true);
        this.pixels = new Uint8ClampedArray(this.width * this.height * 4);
        this.filled = 0;
        this.headerFilled = 0;
        continue;
      }
      const take = Math.min(this.pixels.length - this.filled, chunk.length - offset);
      this.pixels.set(chunk.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.pixels.length) {
        const pixels = this.pixels;
        this.pixels = null;
        this.onFrame({ width: this.width, height: this.height, number: this.number, pixels });
      }
    }
  }
}
