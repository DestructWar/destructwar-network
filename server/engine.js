// Measurement loops. They only schedule work: every number comes from the source, which is Windows ICMP or a DNS socket.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { UserError } from './lib/http.js';

/** @typedef {{status: string, address: string|null, rttMs: number|null, osRttMs: number|null, ttl: number|null}} Echo */
/** @typedef {{ping: (address: string, options: {ttl?: number, timeout: number, size: number}) => Promise<Echo>, resolve: (host: string) => Promise<string>, reverse?: (address: string) => Promise<string|null>}} Source */

/** @param {string} host */
export async function resolveHost(host) {
  if (isIP(host.replace(/%.*$/, ''))) return host;
  try {
    return (await lookup(host, { order: 'ipv4first' })).address;
  } catch {
    throw new UserError(`${host} could not be found`, 422);
  }
}
const wait = (/** @type {number} */ ms, /** @type {AbortSignal} */ signal) =>
  sleep(Math.max(0, ms), undefined, { signal }).catch(() => {});

/** Collects results from several producers in arrival order. @template T */
class Inbox {
  /** @type {T[]} */
  items = [];
  open = true;
  wake = () => {};
  /** @param {T} item */
  push(item) {
    this.items.push(item);
    this.wake();
  }
  end() {
    this.open = false;
    this.wake();
  }
  async *read() {
    for (;;) {
      while (this.items.length) yield /** @type {T} */ (this.items.shift());
      if (!this.open) return;
      await new Promise((resolve) => {
        this.wake = () => resolve(null);
      });
    }
  }
}

/**
 * Ping several hosts at a fixed rate until the client disconnects.
 * @param {Source} source
 * @param {{hosts: string[], interval: number, timeout: number, size: number}} options
 * @param {AbortSignal} signal
 */
export async function* monitor(source, { hosts, interval, timeout, size }, signal) {
  /** @type {Inbox<Record<string, unknown>>} */
  const inbox = new Inbox();
  signal.addEventListener('abort', () => inbox.end(), { once: true });
  hosts.forEach(async (host, target) => {
    let address = '';
    while (!signal.aborted && !address) {
      try {
        address = await source.resolve(host);
      } catch (e) {
        inbox.push({
          type: 'unresolved',
          target,
          message: e instanceof UserError ? e.message : 'The name could not be resolved',
        });
        await wait(5000, signal);
      }
    }
    if (signal.aborted) return;
    inbox.push({ type: 'resolved', target, address });
    // Spread the targets over the interval so they do not compete for the same moment.
    let due = performance.now() + (interval / hosts.length) * target;
    for (let seq = 0; !signal.aborted; seq++) {
      await wait(due - performance.now(), signal);
      if (signal.aborted) return;
      const t = Date.now();
      const id = seq;
      source.ping(address, { timeout, size }).then(
        (r) => inbox.push({ type: 'ping', target, seq: id, t, ...r }),
        (e) => inbox.push({ type: 'failure', target, message: e.message }),
      );
      due += interval;
      // After sleep or a stall, continue from now instead of sending a burst.
      if (due < performance.now() - interval) due = performance.now();
    }
  });
  yield* inbox.read();
}

/**
 * Trace the route by raising the hop limit. Each hop is asked several times.
 * @param {Source} source @param {{host: string, maxHops: number, probes: number, timeout: number, names: boolean}} options @param {AbortSignal} signal
 */
export async function* trace(source, { host, maxHops, probes, timeout, names }, signal) {
  const address = await source.resolve(host);
  yield { type: 'resolved', address, maxHops };
  const WINDOW = 4;
  for (let first = 1; first <= maxHops && !signal.aborted; first += WINDOW) {
    const batch = Array.from({ length: Math.min(WINDOW, maxHops - first + 1) }, (_, i) => first + i);
    const hops = batch.map(async (ttl) => {
      /** @type {Echo[]} */
      const replies = [];
      for (let i = 0; i < probes && !signal.aborted; i++)
        replies.push(await source.ping(address, { ttl, timeout, size: 32 }));
      const addresses = [...new Set(replies.map((r) => r.address).filter((a, i) => a && replies[i].rttMs !== null))];
      const name = names && addresses[0] && source.reverse ? await source.reverse(addresses[0]) : null;
      const failure = replies.find((r) => !['Success', 'TtlExpired', 'TimedOut'].includes(r.status))?.status ?? null;
      return {
        type: 'hop',
        ttl,
        addresses,
        name,
        times: replies.map((r) => r.rttMs),
        reached: replies.some((r) => r.status === 'Success'),
        failure,
      };
    });
    for (const pending of hops) {
      const hop = await pending;
      yield hop;
      if (hop.reached) {
        yield { type: 'end', reached: true, hops: hop.ttl };
        return;
      }
    }
  }
  yield { type: 'end', reached: false, hops: maxHops };
}
