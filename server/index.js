import { getServers, reverse } from 'node:dns/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { serveApp, UserError } from './lib/http.js';
import { NativeHost } from './lib/host.js';
import { runCli } from './lib/cli.js';
import { hostname, int, list, oneOf, text } from './lib/validate.js';
import { query, TYPES } from './lib/dns-wire.js';
import { monitor, resolveHost, trace } from './engine.js';
import { HISTORY, sampleDns, sampleHistory, sampleHosts, sampleSource } from './sample.js';

/** @param {{sample?: boolean, port?: number}} [options] */
export async function start({ sample = false, port = 0 } = {}) {
  const host = new NativeHost();
  /** @type {import('./engine.js').Source} */
  const live = {
    resolve: resolveHost,
    ping: (address, { ttl = 128, timeout, size }) =>
      host.call('ping', { address, ttl, timeout, size }, timeout + 8000),
    reverse: async (address) => {
      try {
        return (
          (
            await Promise.race([
              reverse(address),
              new Promise((resolve) => {
                setTimeout(resolve, 1500, []);
              }),
            ])
          )[0] ?? null
        );
      } catch {
        return null;
      }
    },
  };
  const source = sample ? sampleSource : live;
  const app = await serveApp({
    port,
    appDir: path.join(import.meta.dirname, '../app'),
    routes: {
      info: () => ({ sample }),
      gateways: async () => (sample ? ['192.0.2.1'] : host.call('gateways')),
      suggestions: () => (sample ? sampleHosts : []),
      async *monitor(input, signal) {
        const options = {
          hosts: list(input.hosts, 'Targets', 1, 6, hostname),
          interval: int(input.interval, 'Interval', 250, 60000),
          timeout: int(input.timeout, 'Timeout', 200, 5000),
          size: int(input.size, 'Size', 0, 1472),
        };
        if (sample) {
          yield* sampleHistory(options.hosts, options.interval);
          for await (const item of monitor(source, options, signal))
            yield 'seq' in item ? { ...item, seq: Number(item.seq) + HISTORY } : item;
        } else yield* monitor(source, options, signal);
      },
      trace: (input, signal) =>
        trace(
          source,
          {
            host: hostname(input.host),
            maxHops: int(input.maxHops, 'Hops', 1, 64),
            probes: int(input.probes, 'Probes', 1, 5),
            timeout: int(input.timeout, 'Timeout', 200, 5000),
            names: input.names === true,
          },
          signal,
        ),
      'system-dns': () => (sample ? ['192.0.2.53'] : [...new Set(getServers().filter((s) => isIP(s)))].slice(0, 4)),
      async dns(input) {
        const name = hostname(input.name);
        const type = oneOf(input.type, 'Type', /** @type {(keyof typeof TYPES)[]} */ (Object.keys(TYPES)));
        const server = text(input.server, 'Server', /^[0-9a-f:.]+$/i, 45);
        if (!isIP(server)) throw new UserError('Server has to be an IP address');
        if (sample) return sampleDns(server, name);
        return query(server, name, type, { timeout: int(input.timeout, 'Timeout', 200, 5000) });
      },
    },
  });
  return {
    ...app,
    close: async () => {
      host.close();
      await app.close();
    },
  };
}
await runCli(import.meta.url, start);
