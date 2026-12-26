// Generated measurements for demos and screenshots. The interface labels them as sample data.
// Addresses come from the ranges reserved for documentation (RFC 5737).
const HOSTS =
  /** @type {Record<string, {address: string, base: number, spread: number, loss: number, ttl: number}>} */ ({
    '192.0.2.1': { address: '192.0.2.1', base: 1.1, spread: 0.5, loss: 0, ttl: 64 },
    'edge.example.net': { address: '198.51.100.20', base: 14, spread: 1.6, loss: 0.002, ttl: 57 },
    'game.example.com': { address: '203.0.113.40', base: 43, spread: 4, loss: 0.012, ttl: 51 },
  });
const PATH = ['192.0.2.1', '198.51.100.1', '198.51.100.9', null, '198.51.100.62', '203.0.113.2', '203.0.113.40'];
const PATH_MS = [1.1, 7.4, 9.2, 0, 21.5, 40.3, 43.1];
let seed = 20;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

/** @param {string} address @param {number} seq @returns {import('./engine.js').Echo} */
export function sampleEcho(address, seq) {
  const h = Object.values(HOSTS).find((x) => x.address === address) ?? {
    address,
    base: 28,
    spread: 3,
    loss: 0.004,
    ttl: 54,
  };
  const busy = h.base > 30 && seq % 240 > 132 && seq % 240 < 158;
  if (random() < (busy ? 0.24 : h.loss))
    return { status: 'TimedOut', address: null, rttMs: null, osRttMs: null, ttl: null };
  const rttMs =
    Math.round(
      (h.base + random() ** 3 * h.spread * 3 + Math.sin(seq / 17) * h.spread * 0.3 + (busy ? random() * 55 : 0)) *
        1000,
    ) / 1000;
  return { status: 'Success', address, rttMs, osRttMs: Math.floor(rttMs), ttl: h.ttl };
}
const counters = new Map();
/** @type {import('./engine.js').Source} */
export const sampleSource = {
  resolve: async (host) => HOSTS[host]?.address ?? '203.0.113.80',
  reverse: async (address) =>
    ({
      '192.0.2.1': 'router.example.net',
      '198.51.100.1': 'access.example.net',
      '198.51.100.9': 'core.example.net',
      '198.51.100.62': 'transit.example.net',
      '203.0.113.2': 'peer.example.com',
      '203.0.113.40': 'game.example.com',
    })[address] ?? null,
  async ping(address, { ttl }) {
    if (ttl) {
      const i = ttl - 1;
      const hop = PATH[Math.min(i, PATH.length - 1)];
      if (!hop) return { status: 'TimedOut', address: null, rttMs: null, osRttMs: null, ttl: null };
      const rttMs = Math.round((PATH_MS[Math.min(i, PATH.length - 1)] + random() * 2) * 1000) / 1000;
      return {
        status: i >= PATH.length - 1 ? 'Success' : 'TtlExpired',
        address: hop,
        rttMs,
        osRttMs: null,
        ttl: null,
      };
    }
    const seq = counters.get(address) ?? HISTORY;
    counters.set(address, seq + 1);
    return sampleEcho(address, seq);
  },
};
export const HISTORY = 200;
export const sampleHosts = Object.keys(HOSTS);
/** Past results, so the sample opens with a filled chart. @param {string[]} hosts @param {number} interval */
export async function* sampleHistory(hosts, interval) {
  const now = Date.now();
  for (const [target, host] of hosts.entries()) {
    const address = await sampleSource.resolve(host);
    yield { type: 'resolved', target, address };
    for (let seq = 0; seq < HISTORY; seq++)
      yield { type: 'ping', target, seq, t: now - (HISTORY - seq) * interval, ...sampleEcho(address, seq) };
  }
}
/** @param {string} server @param {string} name */
export function sampleDns(server, name) {
  const base = 8 + ([...server].reduce((n, c) => n + c.charCodeAt(0), 0) % 23);
  return {
    ms: Math.round((base + random() * 4) * 100) / 100,
    status: 'No error',
    truncated: false,
    answers: [{ name, type: 'A', ttl: 300, data: '203.0.113.40' }],
  };
}
