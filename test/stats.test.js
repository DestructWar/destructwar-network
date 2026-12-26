import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, rate, locate, thin, toCsv, toJson, quantile, isLocal } from '../app/lib/stats.js';

const make = (/** @type {(number|null)[]} */ v) =>
  v.map((ms, i) => ({
    seq: i,
    t: 1000 * i,
    ms,
    osMs: ms === null ? null : Math.floor(ms),
    status: ms === null ? 'TimedOut' : 'Success',
    ttl: 50,
  }));
test('loss, jitter and percentiles', () => {
  const s = summarize(make([10, 14, null, 20, 10]));
  assert.equal(s.loss, 20);
  assert.equal(s.jitter, 7);
  assert.equal(s.median, 12);
  assert.equal(s.avg, 13.5);
  assert.equal(s.max, 20);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
});
test('a lost packet is never counted as latency', () => {
  const s = summarize(make([null, null, null]));
  assert.deepEqual([s.avg, s.jitter, s.min, s.loss], [null, null, null, 100]);
  assert.equal(rate({ ...s, sent: 12, lost: 12 }).level, 'offline');
});
test('pending packets are not losses', () => {
  const list = make([10, 10, 10]);
  /** @type {any[]} */ const holes = [list[0], undefined, list[2]];
  assert.deepEqual([summarize(holes).sent, summarize(holes).lost], [2, 0]);
});
test('interruptions need three losses in a row', () => {
  const s = summarize(make([5, null, null, 5, null, null, null, null, 5]));
  assert.deepEqual(s.outages, [{ from: 4000, to: 7000, lost: 4 }]);
});
test('ratings follow the documented limits', () => {
  const steady = summarize(make(Array(100).fill(20)));
  assert.equal(rate(steady).level, 'stable');
  assert.equal(rate(summarize(make(Array.from({ length: 100 }, (_, i) => (i % 50 ? 20 : null))))).level, 'fair');
  assert.equal(rate(summarize(make(Array.from({ length: 100 }, (_, i) => (i % 2 ? 20 : 60))))).level, 'unstable');
  assert.equal(rate(summarize(make([1]))).level, 'waiting');
});
test('the comparison names the likely side', () => {
  const t = (/** @type {boolean} */ local, /** @type {string} */ level) => ({ local, level });
  assert.match(locate([t(true, 'fair'), t(false, 'fair')]) ?? '', /inside your network/);
  assert.match(locate([t(true, 'stable'), t(false, 'unstable')]) ?? '', /provider/);
  assert.match(locate([t(true, 'stable'), t(false, 'unstable'), t(false, 'stable')]) ?? '', /limited/);
  assert.equal(locate([t(false, 'stable')]), null);
  assert.ok(isLocal('192.0.2.1') && isLocal('172.20.0.1') && !isLocal('172.32.0.1') && !isLocal('8.8.8.8'));
});
test('thinning keeps spikes and losses', () => {
  const s = make(Array.from({ length: 1000 }, (_, i) => (i === 500 ? 400 : i === 700 ? null : 10)));
  const p = thin(s, 100);
  assert.equal(p.length, 100);
  assert.equal(Math.max(...p.map((x) => x.ms ?? 0)), 400);
  assert.equal(p.filter((x) => x.lost).length, 1);
});
test('exports are complete and safe for spreadsheets', () => {
  const t = [{ host: '=cmd', address: '192.0.2.1', samples: make([1.5, null]) }];
  const csv = toCsv(t).trim().split('\r\n');
  assert.equal(csv.length, 3);
  assert.match(csv[1], /,'=cmd,192\.0\.2\.1,0,Success,1\.5,1,50$/);
  assert.match(csv[2], /TimedOut,,,50$/);
  const j = JSON.parse(toJson(t, { interval: 1000, size: 32, sample: false }));
  assert.equal(j.targets[0].samples.length, 2);
  assert.equal(j.targets[0].summary.lost, 1);
});
