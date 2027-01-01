// Zero-dependency 8-bit PNG decoder, encoder, box-average downscaler, and tiny
// 5x7 bitmap label renderer for `scripts/ai-ui-triage.mjs` (uses only `node:zlib`).
// Supports non-interlaced PNG color types 0 (gray), 2 (RGB), 3 (indexed palette),
// 4 (gray+alpha), and 6 (RGBA) with all five standard scanline filters (0..4).

import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode an 8-bit non-interlaced PNG buffer into `{ width, height, rgba }`.
 * Throws an `Error` with `code = 'UNSUPPORTED_PNG'` for unsupported bit depths,
 * color types, or Adam7 interlacing so callers can fall back to external tools.
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const err = new Error('Invalid PNG signature');
    err.code = 'INVALID_PNG';
    throw err;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let compression = 0;
  let filterMethod = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatParts = [];
  let sawIhdr = false;
  let sawIend = false;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) break;
    const data = buffer.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid IHDR length');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      compression = data[10];
      filterMethod = data[11];
      interlace = data[12];
      sawIhdr = true;
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIend || width <= 0 || height <= 0) {
    const err = new Error('Truncated or malformed PNG');
    err.code = 'INVALID_PNG';
    throw err;
  }
  if (width * height > 40_000_000) {
    const err = new Error(`PNG dimensions too large (${width}x${height})`);
    err.code = 'UNSUPPORTED_PNG';
    throw err;
  }
  if (compression !== 0 || filterMethod !== 0 || interlace !== 0 || bitDepth !== 8) {
    const err = new Error(
      `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
    );
    err.code = 'UNSUPPORTED_PNG';
    throw err;
  }

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = channelsByType[colorType];
  if (!bpp) {
    const err = new Error(`Unsupported PNG colorType=${colorType}`);
    err.code = 'UNSUPPORTED_PNG';
    throw err;
  }
  if (colorType === 3 && (!palette || palette.length < 3)) {
    const err = new Error('Indexed PNG missing PLTE chunk');
    err.code = 'INVALID_PNG';
    throw err;
  }

  const stride = width * bpp;
  const expectedRaw = (stride + 1) * height;
  const raw = inflateSync(Buffer.concat(idatParts));
  if (raw.length < expectedRaw) {
    const err = new Error(`PNG IDAT shorter than expected (${raw.length} < ${expectedRaw})`);
    err.code = 'INVALID_PNG';
    throw err;
  }

  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);
  const rgba = new Uint8Array(width * height * 4);

  const grayTrns = colorType === 0 && trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
  const rgbTrnsR = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(0) : -1;
  const rgbTrnsG = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(2) : -1;
  const rgbTrnsB = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(4) : -1;

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    if (filter === 0) {
      curr.set(raw.subarray(rowStart + 1, rowStart + 1 + stride));
    } else if (filter === 1) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? curr[i - bpp] : 0;
        curr[i] = (raw[rowStart + 1 + i] + left) & 0xff;
      }
    } else if (filter === 2) {
      for (let i = 0; i < stride; i++) {
        curr[i] = (raw[rowStart + 1 + i] + prev[i]) & 0xff;
      }
    } else if (filter === 3) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? curr[i - bpp] : 0;
        curr[i] = (raw[rowStart + 1 + i] + ((left + prev[i]) >>> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? curr[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        curr[i] = (raw[rowStart + 1 + i] + paethPredictor(a, b, c)) & 0xff;
      }
    } else {
      const err = new Error(`Invalid PNG scanline filter ${filter} at row ${y}`);
      err.code = 'INVALID_PNG';
      throw err;
    }

    const dstRow = y * width * 4;
    if (colorType === 6) {
      rgba.set(curr, dstRow);
    } else if (colorType === 2) {
      for (let x = 0; x < width; x++) {
        const si = x * 3;
        const di = dstRow + x * 4;
        const r = curr[si];
        const g = curr[si + 1];
        const b = curr[si + 2];
        rgba[di] = r;
        rgba[di + 1] = g;
        rgba[di + 2] = b;
        rgba[di + 3] = r === rgbTrnsR && g === rgbTrnsG && b === rgbTrnsB ? 0 : 255;
      }
    } else if (colorType === 0) {
      for (let x = 0; x < width; x++) {
        const v = curr[x];
        const di = dstRow + x * 4;
        rgba[di] = v;
        rgba[di + 1] = v;
        rgba[di + 2] = v;
        rgba[di + 3] = v === grayTrns ? 0 : 255;
      }
    } else if (colorType === 4) {
      for (let x = 0; x < width; x++) {
        const v = curr[x * 2];
        const di = dstRow + x * 4;
        rgba[di] = v;
        rgba[di + 1] = v;
        rgba[di + 2] = v;
        rgba[di + 3] = curr[x * 2 + 1];
      }
    } else if (colorType === 3) {
      for (let x = 0; x < width; x++) {
        const idx = curr[x];
        const pi = idx * 3;
        const di = dstRow + x * 4;
        rgba[di] = pi + 2 < palette.length ? palette[pi] : 0;
        rgba[di + 1] = pi + 2 < palette.length ? palette[pi + 1] : 0;
        rgba[di + 2] = pi + 2 < palette.length ? palette[pi + 2] : 0;
        rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
    prev.set(curr);
  }

  return { width, height, rgba };
}

/**
 * Encode an 8-bit RGBA pixel buffer into a PNG Buffer using Sub scanline filtering
 * and fast zlib level 4 compression (good size for UI screenshots without slow encodes).
 */
export function encodePng(width, height, rgba, compressionLevel = 4) {
  if (width <= 0 || height <= 0) throw new Error('Invalid PNG dimensions');
  if (rgba.length < width * height * 4) throw new Error('RGBA buffer smaller than dimensions');

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcRow = y * stride;
    const dstRow = y * (stride + 1);
    raw[dstRow] = 1; // Sub filter
    for (let i = 0; i < 4; i++) {
      raw[dstRow + 1 + i] = rgba[srcRow + i];
    }
    for (let i = 4; i < stride; i++) {
      raw[dstRow + 1 + i] = (rgba[srcRow + i] - rgba[srcRow + i - 4]) & 0xff;
    }
  }

  const compressed = deflateSync(raw, { level: compressionLevel });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Resize an RGBA image using box averaging when downscaling (keeps UI text legible
 * on contact sheets) and nearest-neighbor when upscaling.
 */
export function resizeRgba(src, dstW, dstH) {
  const { width: srcW, height: srcH, rgba } = src;
  const out = new Uint8Array(dstW * dstH * 4);
  if (srcW === dstW && srcH === dstH) {
    out.set(rgba.subarray(0, out.length));
    return { width: dstW, height: dstH, rgba: out };
  }
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const downsample = scaleX >= 1 && scaleY >= 1;

  for (let dy = 0; dy < dstH; dy++) {
    if (downsample) {
      const y0 = Math.floor(dy * scaleY);
      const y1 = Math.max(y0 + 1, Math.min(srcH, Math.ceil((dy + 1) * scaleY)));
      for (let dx = 0; dx < dstW; dx++) {
        const x0 = Math.floor(dx * scaleX);
        const x1 = Math.max(x0 + 1, Math.min(srcW, Math.ceil((dx + 1) * scaleX)));
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        const count = (y1 - y0) * (x1 - x0);
        for (let sy = y0; sy < y1; sy++) {
          let si = (sy * srcW + x0) * 4;
          for (let sx = x0; sx < x1; sx++) {
            r += rgba[si];
            g += rgba[si + 1];
            b += rgba[si + 2];
            a += rgba[si + 3];
            si += 4;
          }
        }
        const di = (dy * dstW + dx) * 4;
        out[di] = Math.round(r / count);
        out[di + 1] = Math.round(g / count);
        out[di + 2] = Math.round(b / count);
        out[di + 3] = Math.round(a / count);
      }
    } else {
      const sy = Math.min(srcH - 1, Math.floor(dy * scaleY));
      for (let dx = 0; dx < dstW; dx++) {
        const sx = Math.min(srcW - 1, Math.floor(dx * scaleX));
        const si = (sy * srcW + sx) * 4;
        const di = (dy * dstW + dx) * 4;
        out[di] = rgba[si];
        out[di + 1] = rgba[si + 1];
        out[di + 2] = rgba[si + 2];
        out[di + 3] = rgba[si + 3];
      }
    }
  }
  return { width: dstW, height: dstH, rgba: out };
}

export function fillRect(img, x, y, w, h, color) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(img.width, Math.floor(x + w));
  const y1 = Math.min(img.height, Math.floor(y + h));
  const [r, g, b, a = 255] = color;
  if (a >= 255) {
    for (let py = y0; py < y1; py++) {
      let i = (py * img.width + x0) * 4;
      for (let px = x0; px < x1; px++) {
        img.rgba[i] = r;
        img.rgba[i + 1] = g;
        img.rgba[i + 2] = b;
        img.rgba[i + 3] = 255;
        i += 4;
      }
    }
    return;
  }
  const alpha = a / 255;
  const inv = 1 - alpha;
  for (let py = y0; py < y1; py++) {
    let i = (py * img.width + x0) * 4;
    for (let px = x0; px < x1; px++) {
      img.rgba[i] = Math.round(r * alpha + img.rgba[i] * inv);
      img.rgba[i + 1] = Math.round(g * alpha + img.rgba[i + 1] * inv);
      img.rgba[i + 2] = Math.round(b * alpha + img.rgba[i + 2] * inv);
      img.rgba[i + 3] = 255;
      i += 4;
    }
  }
}

export function strokeRect(img, x, y, w, h, thickness, color) {
  const t = Math.max(1, Math.floor(thickness));
  fillRect(img, x, y, w, t, color);
  fillRect(img, x, y + h - t, w, t, color);
  fillRect(img, x, y, t, h, color);
  fillRect(img, x + w - t, y, t, h, color);
}

export function blitRgba(dst, src, dstX, dstY) {
  const x0 = Math.max(0, Math.floor(dstX));
  const y0 = Math.max(0, Math.floor(dstY));
  const srcOffX = x0 - Math.floor(dstX);
  const srcOffY = y0 - Math.floor(dstY);
  const copyW = Math.min(src.width - srcOffX, dst.width - x0);
  const copyH = Math.min(src.height - srcOffY, dst.height - y0);
  if (copyW <= 0 || copyH <= 0) return;
  for (let y = 0; y < copyH; y++) {
    const si = ((srcOffY + y) * src.width + srcOffX) * 4;
    const di = ((y0 + y) * dst.width + x0) * 4;
    dst.rgba.set(src.rgba.subarray(si, si + copyW * 4), di);
  }
}

// Compact 3x5 uppercase ASCII bitmap font (each entry is 5 rows of 3 bits, MSB left).
const FONT_3X5 = {
  ' ': [0, 0, 0, 0, 0],
  '0': [7, 5, 5, 5, 7],
  '1': [2, 6, 2, 2, 7],
  '2': [7, 1, 7, 4, 7],
  '3': [7, 1, 7, 1, 7],
  '4': [5, 5, 7, 1, 1],
  '5': [7, 4, 7, 1, 7],
  '6': [7, 4, 7, 5, 7],
  '7': [7, 1, 2, 2, 2],
  '8': [7, 5, 7, 5, 7],
  '9': [7, 5, 7, 1, 7],
  A: [2, 5, 7, 5, 5],
  B: [6, 5, 6, 5, 6],
  C: [3, 4, 4, 4, 3],
  D: [6, 5, 5, 5, 6],
  E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4],
  G: [3, 4, 5, 5, 3],
  H: [5, 5, 7, 5, 5],
  I: [7, 2, 2, 2, 7],
  J: [1, 1, 1, 5, 2],
  K: [5, 5, 6, 5, 5],
  L: [4, 4, 4, 4, 7],
  M: [5, 7, 5, 5, 5],
  N: [6, 5, 5, 5, 5],
  O: [2, 5, 5, 5, 2],
  P: [6, 5, 6, 4, 4],
  Q: [2, 5, 5, 7, 3],
  R: [6, 5, 6, 5, 5],
  S: [3, 4, 2, 1, 6],
  T: [7, 2, 2, 2, 2],
  U: [5, 5, 5, 5, 7],
  V: [5, 5, 5, 5, 2],
  W: [5, 5, 5, 7, 5],
  X: [5, 5, 2, 5, 5],
  Y: [5, 5, 2, 2, 2],
  Z: [7, 1, 2, 4, 7],
  '-': [0, 0, 7, 0, 0],
  '_': [0, 0, 0, 0, 7],
  '.': [0, 0, 0, 0, 2],
  ':': [0, 2, 0, 2, 0],
  '/': [1, 1, 2, 4, 4],
  '%': [5, 1, 2, 4, 5],
  '!': [2, 2, 2, 0, 2],
  '[': [6, 4, 4, 4, 6],
  ']': [3, 1, 1, 1, 3],
  '|': [2, 2, 2, 2, 2],
  '+': [0, 2, 7, 2, 0],
};

export function drawText(img, text, x, y, scale = 2, color = [248, 250, 252, 255]) {
  const s = Math.max(1, Math.floor(scale));
  const upper = String(text || '').toUpperCase();
  let cx = Math.floor(x);
  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT_3X5[upper[i]] ?? FONT_3X5[' '];
    for (let row = 0; row < 5; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 3; col++) {
        if ((bits >> (2 - col)) & 1) {
          fillRect(img, cx + col * s, y + row * s, s, s, color);
        }
      }
    }
    cx += 4 * s;
  }
}
