// Minimal DNS client over UDP (RFC 1035 with EDNS0). Used instead of the system resolver so timings are real round trips.
import { createSocket } from 'node:dgram';
import { randomInt } from 'node:crypto';
import { isIP } from 'node:net';

export const TYPES = /** @type {const} */ ({
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  PTR: 12,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  HTTPS: 65,
});
const NAMES = /** @type {Record<number, string>} */ (
  Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]))
);
export const RCODES = [
  'No error',
  'Format error',
  'Server failure',
  'Name does not exist',
  'Not implemented',
  'Refused',
];
/** @typedef {keyof typeof TYPES} RecordType */
/** @typedef {{name: string, type: string, ttl: number, data: string}} Answer */

/** @param {string} name */
function encodeName(name) {
  const labels = name.replace(/\.$/, '').split('.').filter(Boolean);
  const parts = labels.map((l) => {
    const b = Buffer.from(l, 'latin1');
    if (!b.length || b.length > 63) throw new RangeError('A name part is too long');
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  const out = Buffer.concat([...parts, Buffer.from([0])]);
  if (out.length > 255) throw new RangeError('The name is too long');
  return out;
}
/** @param {string} name @param {RecordType} type @param {number} id */
export function encodeQuery(name, type, id) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0);
  head.writeUInt16BE(0x0100, 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(1, 10);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(TYPES[type], 0);
  tail.writeUInt16BE(1, 2);
  // EDNS0 with a 1232 byte payload avoids fragmentation.
  return Buffer.concat([head, encodeName(name), tail, Buffer.from([0, 0, 41, 0x04, 0xd0, 0, 0, 0, 0, 0, 0])]);
}
/** Read a possibly compressed name. Pointers may only go backwards, so a loop is impossible. @param {Buffer} b @param {number} at @returns {[string, number]} */
function readName(b, at) {
  const labels = [];
  let end = -1;
  let limit = at + 1;
  let size = 0;
  for (;;) {
    const n = b.readUInt8(at);
    if (n === 0) {
      if (end < 0) end = at + 1;
      break;
    }
    if ((n & 0xc0) === 0xc0) {
      const to = b.readUInt16BE(at) & 0x3fff;
      if (end < 0) end = at + 2;
      if (to >= limit - 1) throw new RangeError('Invalid name pointer');
      limit = to + 1;
      at = to;
      continue;
    }
    if (n > 63 || at + 1 + n > b.length || (size += n + 1) > 255) throw new RangeError('Invalid name');
    labels.push(b.toString('latin1', at + 1, at + 1 + n).replace(/[^\x21-\x7e]/g, '?'));
    at += n + 1;
  }
  return [labels.join('.') || '.', end];
}
/** @param {Buffer} b */
export function decodeResponse(b) {
  const id = b.readUInt16BE(0);
  const flags = b.readUInt16BE(2);
  let at = 12;
  let question = { name: '', type: 0 };
  for (let i = 0; i < b.readUInt16BE(4); i++) {
    const [name, next] = readName(b, at);
    question = { name, type: b.readUInt16BE(next) };
    at = next + 4;
  }
  /** @type {Answer[]} */
  const answers = [];
  for (let i = 0; i < b.readUInt16BE(6); i++) {
    const [name, next] = readName(b, at);
    const type = b.readUInt16BE(next);
    const ttl = b.readUInt32BE(next + 4);
    const len = b.readUInt16BE(next + 8);
    const from = next + 10;
    at = from + len;
    if (at > b.length) throw new RangeError('Truncated record');
    const d = b.subarray(from, at);
    let data = '';
    if (type === 1 && len === 4) data = [...d].join('.');
    else if (type === 28 && len === 16) data = shorten(d);
    else if (type === 2 || type === 5 || type === 12) data = readName(b, from)[0];
    else if (type === 15) data = `${d.readUInt16BE(0)} ${readName(b, from + 2)[0]}`;
    else if (type === 16) {
      for (let k = 0; k < len;) {
        const n = d.readUInt8(k);
        data += d.toString('utf8', k + 1, k + 1 + n);
        k += n + 1;
      }
    } else if (type === 6) data = readName(b, from)[0];
    else data = `${len} bytes`;
    answers.push({ name, type: NAMES[type] ?? `TYPE${type}`, ttl, data });
  }
  return {
    id,
    response: (flags & 0x8000) !== 0,
    truncated: (flags & 0x0200) !== 0,
    rcode: flags & 15,
    question,
    answers,
  };
}
/** Compress the longest run of zero groups. @param {Buffer} d */
function shorten(d) {
  const g = Array.from({ length: 8 }, (_, i) => d.readUInt16BE(i * 2).toString(16));
  let best = [-1, 1];
  for (let i = 0; i < 8; i++) {
    let n = 0;
    while (i + n < 8 && g[i + n] === '0') n++;
    if (n > best[1]) best = [i, n];
  }
  return best[0] < 0 ? g.join(':') : `${g.slice(0, best[0]).join(':')}::${g.slice(best[0] + best[1]).join(':')}`;
}
/**
 * Send one query and measure the round trip.
 * @param {string} server IP address @param {string} name @param {RecordType} type @param {{timeout?: number, port?: number}} [options]
 * @returns {Promise<{ms: number|null, status: string, answers: Answer[], truncated: boolean}>}
 */
export function query(server, name, type, { timeout = 2000, port = 53 } = {}) {
  const family = isIP(server.replace(/%.*$/, ''));
  if (!family) throw new TypeError('The DNS server has to be an IP address');
  const id = randomInt(65536);
  const packet = encodeQuery(name, type, id);
  const asked = name.replace(/\.$/, '').toLowerCase();
  return new Promise((resolve) => {
    const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
    let started = 0;
    let settled = false;
    const finish = (/** @type {{ms: number|null, status: string, answers?: Answer[], truncated?: boolean}} */ r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve({ answers: [], truncated: false, ...r });
    };
    const timer = setTimeout(() => finish({ ms: null, status: 'No reply' }), timeout);
    socket.on('error', () => finish({ ms: null, status: 'Unreachable' }));
    socket.on('message', (msg) => {
      const ms = performance.now() - started;
      try {
        const r = decodeResponse(msg);
        // Late or forged packets do not match the question and are ignored.
        if (
          !r.response ||
          r.id !== id ||
          r.question.name.toLowerCase() !== (asked || '.') ||
          r.question.type !== TYPES[type]
        )
          return;
        finish({ ms, status: RCODES[r.rcode] ?? `Code ${r.rcode}`, answers: r.answers, truncated: r.truncated });
      } catch {
        finish({ ms: null, status: 'Invalid reply' });
      }
    });
    socket.connect(port, server, () => {
      started = performance.now();
      socket.send(packet, (e) => {
        if (e) finish({ ms: null, status: 'Unreachable' });
      });
    });
  });
}
