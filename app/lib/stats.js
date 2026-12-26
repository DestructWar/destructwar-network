// Connection statistics. Lost packets count as loss and are never turned into a latency value.
/** @typedef {{seq: number, t: number, ms: number|null, osMs: number|null, status: string, ttl: number|null}} Sample */
/** @typedef {{sent: number, lost: number, loss: number, last: number|null, min: number|null, avg: number|null, median: number|null, p95: number|null, max: number|null, jitter: number|null, outages: {from: number, to: number, lost: number}[], spikes: number}} Stats */

/** @param {number[]} sorted @param {number} q */
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}
/** @param {(Sample|undefined)[]} samples @returns {Stats} */
export function summarize(samples) {
  /** @type {number[]} */
  const values = [];
  /** @type {Stats['outages']} */
  const outages = [];
  let sent = 0;
  let lost = 0;
  let change = 0;
  let pairs = 0;
  let run = 0;
  let runFrom = 0;
  /** @type {number|null} */
  let before = null;
  /** @type {number|null} */
  let last = null;
  for (const s of samples) {
    if (!s) continue; // still waiting for the answer
    sent++;
    last = s.ms;
    if (s.ms === null) {
      lost++;
      if (!run) runFrom = s.t;
      run++;
      before = null;
      if (run === 3) outages.push({ from: runFrom, to: s.t, lost: run });
      else if (run > 3) {
        outages[outages.length - 1].to = s.t;
        outages[outages.length - 1].lost = run;
      }
      continue;
    }
    run = 0;
    values.push(s.ms);
    if (before !== null) {
      change += Math.abs(s.ms - before);
      pairs++;
    }
    before = s.ms;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const limit = median === null ? Infinity : Math.max(median * 2, median + 30);
  return {
    sent,
    lost,
    loss: sent ? (lost / sent) * 100 : 0,
    last,
    min: sorted[0] ?? null,
    avg: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
    median,
    p95: quantile(sorted, 0.95),
    max: sorted[sorted.length - 1] ?? null,
    jitter: pairs ? change / pairs : null,
    outages,
    spikes: values.filter((v) => v > limit).length,
  };
}
/** Limits behind the rating. They suit calls and games, which suffer first. */
export const LIMITS = { loss: [1, 3], jitter: [10, 30], p95Extra: [40, 100] };
/** @param {Stats} s @returns {{level: 'waiting'|'stable'|'fair'|'unstable'|'offline', reasons: string[]}} */
export function rate(s) {
  if (s.sent < 10) return { level: 'waiting', reasons: ['At least 10 replies are needed'] };
  if (s.lost === s.sent)
    return { level: 'offline', reasons: ['No reply. The host may be offline or may ignore ping'] };
  const checks = /** @type {[number, number[], string][]} */ ([
    [s.loss, LIMITS.loss, `${s.loss.toFixed(1)}% of packets were lost`],
    [s.jitter ?? 0, LIMITS.jitter, `Latency changes by ${(s.jitter ?? 0).toFixed(1)} ms between packets`],
    [
      (s.p95 ?? 0) - (s.median ?? 0),
      LIMITS.p95Extra,
      `The slowest 5% take over ${((s.p95 ?? 0) - (s.median ?? 0)).toFixed(0)} ms longer than usual`,
    ],
  ]);
  const score = Math.max(...checks.map(([v, [a, b]]) => (v >= b ? 2 : v >= a ? 1 : 0)), s.outages.length ? 2 : 0);
  const reasons = checks.filter(([v, [a]]) => v >= a).map(([, , text]) => text);
  if (s.outages.length)
    reasons.unshift(
      `${s.outages.length} ${s.outages.length === 1 ? 'interruption' : 'interruptions'} of 3 or more packets`,
    );
  return {
    level: score === 2 ? 'unstable' : score ? 'fair' : 'stable',
    reasons: reasons.length ? reasons : ['Low loss and steady latency'],
  };
}
/**
 * Compare the router with hosts behind it to say where a problem starts.
 * @param {{local: boolean, level: string}[]} targets
 */
export function locate(targets) {
  const rated = targets.filter((t) => t.level !== 'waiting');
  const near = rated.filter((t) => t.local);
  const far = rated.filter((t) => !t.local);
  const bad = (/** @type {{level: string}} */ t) => t.level !== 'stable';
  if (!near.length || !far.length) return null;
  if (near.some(bad))
    return 'The router itself answers unevenly, so the problem is likely inside your network, such as Wi-Fi or a cable.';
  if (far.every(bad))
    return 'The router is fine while every remote host has problems. The cause is likely the line or the provider.';
  if (far.some(bad))
    return 'The router and at least one remote host are fine. The problem is likely limited to the affected host or its route.';
  return 'The router and every remote host answer steadily.';
}
/** Private, link-local and loopback ranges. @param {string} a */
export const isLocal = (a) =>
  /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.2\.1$|::1$|fe80:|f[cd])/i.test(a);
/** Reduce a long series to at most `max` points, keeping the slowest reply of each group so spikes stay visible. @param {(Sample|undefined)[]} samples @param {number} max */
export function thin(samples, max) {
  const step = Math.max(1, Math.ceil(samples.length / max));
  /** @type {{t: number, ms: number|null, lost: boolean}[]} */
  const out = [];
  for (let i = 0; i < samples.length; i += step) {
    const part = samples.slice(i, i + step).filter((s) => s !== undefined);
    if (!part.length) continue;
    const ok = part.filter((s) => s.ms !== null).map((s) => /** @type {number} */ (s.ms));
    out.push({ t: part[0].t, ms: ok.length ? Math.max(...ok) : null, lost: ok.length < part.length });
  }
  return out;
}
/** @typedef {{host: string, address: string, samples: (Sample|undefined)[]}} Target */
/** @param {Target[]} targets */
export function toCsv(targets) {
  const cell = (/** @type {unknown} */ v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = targets.flatMap((t) =>
    t.samples
      .filter((s) => s !== undefined)
      .map((s) => [new Date(s.t).toISOString(), t.host, t.address, s.seq, s.status, s.ms, s.osMs, s.ttl]),
  );
  return `time,host,address,seq,status,rtt_ms,windows_rtt_ms,ttl\r\n${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
/** @param {Target[]} targets @param {{interval: number, size: number, sample: boolean}} meta */
export const toJson = (targets, meta) =>
  JSON.stringify(
    {
      tool: 'DestructWar Network',
      method: 'ICMP echo',
      ...meta,
      targets: targets.map((t) => {
        const summary = summarize(t.samples);
        return {
          host: t.host,
          address: t.address,
          summary,
          rating: rate(summary),
          samples: t.samples.filter(Boolean),
        };
      }),
    },
    null,
    2,
  );
