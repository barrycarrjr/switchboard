// Pure PNG and ICO icon drawing for Switchboard's blue-and-white Patch-Cord "S" emblem,
// shared by scripts/make-icons.js (at build time) and src/main.js (as an in-memory fallback
// if an unpacked checkout starts before icon files were generated on disk).
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(t) {
  return t <= 0 ? 0 : (t >= 1 ? 1 : t);
}

function cubicPoint(x0, y0, x1, y1, x2, y2, x3, y3, t) {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return [
    a * x0 + b * x1 + c * x2 + d * x3,
    a * y0 + b * y1 + c * y2 + d * y3,
  ];
}

// Precomputed 20-step polyline segments for the Patch-Cord S path:
// M 62 27 L 42 27 C 27.5 27, 27.5 50, 43.5 50 L 56.5 50 C 72.5 50, 72.5 73, 58 73 L 38 73
const CABLE_SEGMENTS = (() => {
  const pts = [
    [62, 27],
    [42, 27],
  ];
  for (let i = 1; i <= 20; i++) {
    pts.push(cubicPoint(42, 27, 27.5, 27, 27.5, 50, 43.5, 50, i / 20));
  }
  pts.push([56.5, 50]);
  for (let i = 1; i <= 20; i++) {
    pts.push(cubicPoint(56.5, 50, 72.5, 50, 72.5, 73, 58, 73, i / 20));
  }
  pts.push([38, 73]);

  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq > 0) segs.push({ ax, ay, dx, dy, lenSq });
  }
  return segs;
})();

function minCableDistSq(u, v) {
  let best = Infinity;
  for (let i = 0; i < CABLE_SEGMENTS.length; i++) {
    const seg = CABLE_SEGMENTS[i];
    const t = clamp01(((u - seg.ax) * seg.dx + (v - seg.ay) * seg.dy) / seg.lenSq);
    const ex = u - (seg.ax + t * seg.dx);
    const ey = v - (seg.ay + t * seg.dy);
    const d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return best;
}

const BG_TOP = [13, 123, 224]; // #0d7be0
const BG_BOT = [0, 85, 163]; // #0055a3
const PIN_BLUE = [0, 93, 168]; // #005da8
const CABLE_HALF_WIDTH = 5.25;
const JACK_OUTER_R = 9.5;
const JACK_PIN_R = 3.8;

// The amber of the window's "Needs you" state (--warn-fill in the dark theme), bright
// enough to read on a light or a dark taskbar.
const AMBER = [0xf5, 0x9e, 0x0b];

export function drawIcon(size, { attention = false } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const scale = 100 / size;

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) * scale;
    const qy = Math.abs(v - 50) - 28;
    const oy = qy > 0 ? qy : 0;
    const gradT = clamp01(v / 100);
    const baseR = BG_TOP[0] + (BG_BOT[0] - BG_TOP[0]) * gradT;
    const baseG = BG_TOP[1] + (BG_BOT[1] - BG_TOP[1]) * gradT;
    const baseB = BG_TOP[2] + (BG_BOT[2] - BG_TOP[2]) * gradT;

    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * scale;
      const qx = Math.abs(u - 50) - 28;
      const ox = qx > 0 ? qx : 0;
      const inside = Math.min(Math.max(qx, qy), 0);
      const dCorner = Math.hypot(ox, oy) + inside - 22;
      const bgAlpha = clamp01(0.5 - dCorner / scale);
      if (bgAlpha <= 0) continue;

      let r = baseR;
      let g = baseG;
      let b = baseB;

      const dTopCenter = Math.hypot(u - 68, v - 27);
      const dBotCenter = Math.hypot(u - 32, v - 73);
      const dCable = Math.sqrt(minCableDistSq(u, v)) - CABLE_HALF_WIDTH;
      const dWhite = Math.min(dCable, dTopCenter - JACK_OUTER_R, dBotCenter - JACK_OUTER_R);
      const whiteCov = clamp01(0.5 - dWhite / scale);
      if (whiteCov > 0) {
        r += (255 - r) * whiteCov;
        g += (255 - g) * whiteCov;
        b += (255 - b) * whiteCov;
      }

      const dPin = Math.min(dTopCenter, dBotCenter) - JACK_PIN_R;
      const pinCov = clamp01(0.5 - dPin / scale);
      if (pinCov > 0) {
        r += (PIN_BLUE[0] - r) * pinCov;
        g += (PIN_BLUE[1] - g) * pinCov;
        b += (PIN_BLUE[2] - b) * pinCov;
      }

      const i = (y * size + x) * 4;
      px[i] = Math.round(r);
      px[i + 1] = Math.round(g);
      px[i + 2] = Math.round(b);
      px[i + 3] = Math.round(bgAlpha * 255);
    }
  }

  if (attention) drawAttentionDot(px, size);
  return px;
}

/**
 * A small amber dot in the lower right corner, with a clear ring cut around it so it stays
 * apart from the blue square on any taskbar colour. Edges are softened over one pixel.
 */
function drawAttentionDot(px, size) {
  const r = size * 0.2;
  const ring = Math.max(1, size / 16);
  const cx = size - r - 0.5;
  const cy = size - r - 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + ring + 0.5) continue;
      const i = (y * size + x) * 4;
      const fill = Math.max(0, Math.min(1, r + 0.5 - d));
      if (fill > 0) {
        px[i] = AMBER[0]; px[i + 1] = AMBER[1]; px[i + 2] = AMBER[2]; px[i + 3] = Math.round(255 * fill);
      } else {
        px[i + 3] = Math.round(px[i + 3] * Math.max(0, Math.min(1, d - (r + ring) + 0.5)));
      }
    }
  }
}

export function encodeIco(pngBuffer, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(1, 4); // one image
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bit count
  entry.writeUInt32LE(pngBuffer.length, 8);
  entry.writeUInt32LE(22, 12); // offset after header+entry
  return Buffer.concat([header, entry, pngBuffer]);
}
