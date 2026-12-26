import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { monitor, trace } from '../server/engine.js';
import { start } from '../server/index.js';
import { NativeHost } from '../server/lib/host.js';
import { hostname } from '../server/lib/validate.js';

const ok = { status: 'Success', address: '192.0.2.9', rttMs: 5, osRttMs: 5, ttl: 60 };
test('host names are validated strictly', () => {
  for (const v of ['example.com', '192.0.2.1', 'fe80::1%12', '2001:db8::1', 'my-pc', '_dmarc.example.com'])
    assert.equal(hostname(v), v);
  for (const v of [
    '',
    ' ',
    'a b',
    '-t',
    '1.1.1.1 & calc',
    'http://x',
    'a/b',
    '$(x)',
    'x;y',
    'a'.repeat(300),
    5,
    null,
    '..',
  ])
    assert.throws(() => hostname(v), String(v));
});
test('the monitor keeps its rhythm, numbers packets and stops on disconnect', async () => {
  const abort = new AbortController();
  let calls = 0;
  const seen = [];
  const from = performance.now();
  for await (const e of monitor(
    {
      resolve: async () => '192.0.2.9',
      ping: async () => {
        calls++;
        return ok;
      },
    },
    { hosts: ['a', 'b'], interval: 50, timeout: 100, size: 32 },
    abort.signal,
  )) {
    if (e.type === 'ping') seen.push(e);
    if (seen.length === 20) abort.abort();
  }
  const took = performance.now() - from;
  // Never faster than asked. The upper limit is wide because shared build machines can stall.
  assert.ok(took > 380 && took < 5000, `${took}`);
  const first = seen.filter((e) => e.target === 0).map((e) => e.seq);
  assert.ok(first.length >= 8);
  assert.deepEqual(
    first,
    first.map((_, i) => i),
  );
  const at = calls;
  await new Promise((r) => {
    setTimeout(r, 150);
  });
  assert.ok(calls - at <= 1);
});
test('the trace stops at the target and reports silent hops', async () => {
  const events = [];
  for await (const e of trace(
    {
      resolve: async () => '192.0.2.9',
      ping: async (_a, { ttl = 0 }) =>
        ttl === 2
          ? { ...ok, status: 'TimedOut', address: null, rttMs: null }
          : ttl < 5
            ? { ...ok, status: 'TtlExpired', address: `192.0.2.${ttl}` }
            : ok,
    },
    { host: 'x', maxHops: 30, probes: 2, timeout: 100, names: false },
    new AbortController().signal,
  ))
    events.push(/** @type {any} */ (e));
  assert.deepEqual(
    events.filter((e) => e.type === 'hop').map((e) => e.addresses[0] ?? null),
    ['192.0.2.1', null, '192.0.2.3', '192.0.2.4', '192.0.2.9'],
  );
  assert.deepEqual(events.at(-1), { type: 'end', reached: true, hops: 5 });
});

const windows = process.platform === 'win32' ? false : 'needs Windows';
const host = new NativeHost();
after(() => host.close());
test('real ICMP reaches loopback with a sub-millisecond clock', { skip: windows }, async () => {
  const r = [];
  for (let i = 0; i < 10; i++)
    r.push(await host.call('ping', { address: '127.0.0.1', ttl: 64, timeout: 1000, size: 32 }));
  assert.ok(r.every((x) => x.status === 'Success' && x.address === '127.0.0.1'));
  assert.ok(r.every((x) => x.rttMs > 0 && x.rttMs < 200));
  assert.ok(r.some((x) => x.rttMs % 1 !== 0));
});
test('the Windows helper refuses anything outside its list', { skip: windows }, async () => {
  await assert.rejects(host.call('run', { command: 'calc' }), /Unknown operation/);
  await assert.rejects(
    host.call('ping', { address: '127.0.0.1; calc', ttl: 64, timeout: 1000, size: 32 }),
    /Not an IP address/,
  );
  await assert.rejects(
    host.call('ping', { address: '127.0.0.1', ttl: 0, timeout: 1000, size: 32 }),
    /Invalid value for ttl/,
  );
});
test('real packets flow through the whole service', { skip: windows }, async () => {
  const app = await start();
  const abort = new AbortController();
  const call = (/** @type {string} */ name, /** @type {unknown} */ body) =>
    fetch(`${app.origin}/api/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${app.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
  try {
    assert.equal(
      (await call('monitor', { hosts: ['127.0.0.1'], interval: 10, timeout: 1000, size: 32 })).status,
      200,
    );
    const res = await call('monitor', { hosts: ['127.0.0.1'], interval: 250, timeout: 1000, size: 32 });
    let text = '';
    for await (const c of /** @type {any} */ (res.body)) {
      text += Buffer.from(c).toString();
      if ((text.match(/"ping"/g) ?? []).length >= 3) break;
    }
    const pings = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((e) => e.type === 'ping');
    assert.ok(pings.every((p) => p.status === 'Success' && p.rttMs > 0));
    assert.ok(Array.isArray(await (await call('gateways', {})).json()));
  } finally {
    abort.abort();
    await app.close();
  }
});
