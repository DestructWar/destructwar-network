import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { decodeResponse, encodeQuery, query } from '../server/lib/dns-wire.js';

/** A tiny DNS server on loopback. @param {(q: Buffer) => Buffer[]} reply */
async function server(reply) {
  const s = createSocket('udp4');
  s.on('message', (m, from) => {
    for (const r of reply(m)) s.send(r, from.port, from.address);
  });
  await new Promise((r) => {
    s.bind(0, '127.0.0.1', () => r(null));
  });
  return { port: s.address().port, close: () => s.close() };
}
/** @param {Buffer} q @param {number} rcode @param {[number, Buffer][]} records */
function answer(q, rcode, records) {
  const end = q.length - 11;
  const head = Buffer.from(q.subarray(0, end));
  head.writeUInt16BE(0x8180 | rcode, 2);
  head.writeUInt16BE(records.length, 6);
  head.writeUInt16BE(0, 10);
  return Buffer.concat([
    head,
    ...records.map(([type, d]) => {
      const h = Buffer.alloc(12);
      h.writeUInt16BE(0xc00c, 0);
      h.writeUInt16BE(type, 2);
      h.writeUInt16BE(1, 4);
      h.writeUInt32BE(300, 6);
      h.writeUInt16BE(d.length, 10);
      return Buffer.concat([h, d]);
    }),
  ]);
}

test('DNS query and answers round trip', async () => {
  const s = await server((q) => [
    answer(q, 0, [
      [1, Buffer.from([203, 0, 113, 7])],
      [28, Buffer.from('20010db8000000000000000000000001', 'hex')],
      [15, Buffer.from([0, 10, 0xc0, 12])],
      [16, Buffer.from('\x03abc\x02de', 'latin1')],
    ]),
  ]);
  const r = await query('127.0.0.1', 'Example.com', 'A', { port: s.port });
  s.close();
  assert.equal(r.status, 'No error');
  assert.ok(r.ms !== null && r.ms >= 0 && r.ms < 1000);
  assert.deepEqual(
    r.answers.map((a) => a.data),
    ['203.0.113.7', '2001:db8::1', '10 Example.com', 'abcde'],
  );
  assert.equal(r.answers[0].ttl, 300);
});
test('DNS errors, timeouts and forged replies', async () => {
  let s = await server((q) => [answer(q, 3, [])]);
  assert.equal((await query('127.0.0.1', 'missing.example', 'A', { port: s.port })).status, 'Name does not exist');
  s.close();
  s = await server(() => []);
  const quiet = await query('127.0.0.1', 'example.com', 'A', { port: s.port, timeout: 200 });
  assert.deepEqual([quiet.ms, quiet.status], [null, 'No reply']);
  s.close();
  s = await server((q) => {
    const bad = answer(q, 0, [[1, Buffer.from([6, 6, 6, 6])]]);
    bad.writeUInt16BE((bad.readUInt16BE(0) + 1) & 65535, 0);
    return [bad];
  });
  assert.equal((await query('127.0.0.1', 'example.com', 'A', { port: s.port, timeout: 200 })).status, 'No reply');
  s.close();
});
test('damaged DNS packets cannot hang or crash the decoder', () => {
  const base = answer(encodeQuery('example.com', 'A', 7), 0, [
    [1, Buffer.from([1, 2, 3, 4])],
    [15, Buffer.from([0, 10, 0xc0, 12])],
  ]);
  let seed = 9;
  for (let i = 0; i < 20000; i++) {
    const b = Buffer.from(base);
    for (let k = 0; k < 4; k++) {
      seed = (seed * 48271) % 2147483647;
      b[seed % b.length] = seed >> 9;
    }
    try {
      decodeResponse(b.subarray(0, 12 + (seed % (b.length - 11))));
    } catch (e) {
      assert.ok(e instanceof RangeError, String(e));
    }
  }
  assert.throws(() => encodeQuery('a'.repeat(64), 'A', 1), RangeError);
});
