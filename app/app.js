import { $, h, fill, icon, toast, download, group, int, ms, pct, clock, duration, stamp } from './ds/ds.js';
import { lineChart } from './ds/charts.js';
import { api, connect, stream } from './ds/local.js';
import { summarize, rate, locate, isLocal, thin, toCsv, toJson } from './lib/stats.js';

const LEVEL = {
  waiting: ['', 'Measuring'],
  stable: ['ok', 'Stable'],
  fair: ['warn', 'Uneven'],
  unstable: ['bad', 'Unstable'],
  offline: ['bad', 'No reply'],
};
const STATUS = {
  TimedOut: 'Timed out',
  DestinationHostUnreachable: 'Host unreachable',
  DestinationNetworkUnreachable: 'Network unreachable',
  NetworkUnreachable: 'No network',
  SendFailed: 'Not sent',
};
const state = { targets: [], running: null, started: 0, sample: false, dirty: new Set() };

/* Latency --------------------------------------------------------------- */
function add(host) {
  host = host.trim().toLowerCase();
  if (!host) return;
  if (state.targets.length >= 6) {
    toast('Up to 6 targets can be measured together', 'warn');
    return;
  }
  if (state.targets.some((t) => t.host === host)) {
    toast(`${host} is already in the list`, 'warn');
    return;
  }
  const t = { host, address: '', samples: [], message: '' };
  const chartHost = h('div');
  t.el = h(
    'article.target',
    { 'aria-label': host },
    h(
      'header.who',
      null,
      (t.dot = h('span.dot')),
      h('h2.truncate', null, host),
      (t.addr = h('span.small.muted.mono')),
      (t.tag = h('span.tagline', { hidden: true })),
      h(
        'button.btn.sm.ghost.square',
        { tip: 'Remove target', 'aria-label': `Remove ${host}`, onclick: () => remove(t) },
        icon('close', 's'),
      ),
    ),
    (t.now = h('div.now', null, h('b', null, '-'))),
    chartHost,
    (t.facts = h('dl.facts')),
  );
  t.chart = lineChart(chartHost, {
    label: `Latency of ${host}`,
    format: (v) => ms(v).replace('.00', ''),
    xFormat: clock,
    floorMax: 5,
    area: true,
    slots: 200,
  });
  state.targets.push(t);
  $('#targets').append(t.el);
  refresh();
  if (state.running) restart();
}
function remove(t) {
  t.el.remove();
  state.targets = state.targets.filter((x) => x !== t);
  refresh();
  if (state.running) {
    if (state.targets.length) restart();
    else stop();
  }
}
function refresh() {
  const none = !state.targets.length;
  $('#empty').hidden = !none;
  $('#toggle').disabled = none;
  $('#export').disabled = !state.targets.some((t) => t.samples.length);
  if (none) $('#verdict').hidden = true;
}
function draw(t) {
  const s = summarize(t.samples);
  const r = rate(s);
  t.level = r.level;
  const last = t.samples.findLast(Boolean);
  const [cls, label] = LEVEL[r.level];
  t.addr.textContent = t.address && t.address !== t.host ? t.address : '';
  t.dot.className = `dot ${last ? (last.ms === null ? 'bad' : 'ok') : ''} ${state.running ? 'live' : ''}`;
  t.tag.hidden = !s.sent;
  t.tag.className = `tagline ${cls}`;
  t.tag.textContent = label;
  t.tag.dataset.tip = r.reasons.join('. ');
  fill(
    t.now,
    !last
      ? [
          h('b', null, '-'),
          h('p', null, t.message || (state.running ? 'Waiting for the first reply' : 'Not started')),
        ]
      : last.ms === null
        ? [h('b.lost', null, STATUS[last.status] || 'No reply'), h('p', null, `Packet ${int(last.seq + 1)}`)]
        : [
            h('b', null, last.ms >= 100 ? last.ms.toFixed(0) : last.ms.toFixed(1), h('small', null, 'ms')),
            h('p', null, s.avg === null ? '' : `Average ${ms(s.avg)}`),
          ],
  );
  const grade = (v, a, b) => (v >= b ? 'bad' : v >= a ? 'warn' : '');
  fill(
    t.facts,
    [
      ['Lost', s.sent ? `${pct(s.loss, 1)} (${int(s.lost)} of ${int(s.sent)})` : '-', grade(s.loss, 1, 3)],
      ['Jitter', ms(s.jitter), grade(s.jitter ?? 0, 10, 30)],
      ['Median', ms(s.median)],
      ['95% under', ms(s.p95)],
      ['Lowest', ms(s.min)],
      ['Highest', ms(s.max)],
      ['Interruptions', int(s.outages.length), s.outages.length ? 'bad' : ''],
    ].map(([k, v, c]) => h('div', null, h('dt', null, k), h('dd', { class: c || '' }, v))),
  );
  const size = Number($('#window').value);
  const points = thin(size ? t.samples.slice(-size) : t.samples, 800);
  t.chart.set(
    points.map((p) => p.t),
    [{ label: host(t), color: '#ffffff', values: points.map((p) => p.ms) }],
    points.flatMap((p, i) => (p.lost ? [i] : [])),
  );
}
const host = (t) => (t.samples.length > 800 && $('#window').value !== '200' ? 'slowest in group' : 'round trip');
let painted = 0;
function paint() {
  if (performance.now() - painted < 200) {
    requestAnimationFrame(paint);
    return;
  }
  painted = performance.now();
  queued = false;
  for (const t of state.dirty) if (t.el.isConnected) draw(t);
  state.dirty.clear();
  $('#export').disabled = false;
  const text = locate(state.targets.map((t) => ({ local: isLocal(t.address), level: t.level || 'waiting' })));
  $('#verdict').hidden = !text;
  if (text) fill($('#verdict'), icon('lightbulb'), h('span', null, text));
}
let queued = false;
function mark(t) {
  state.dirty.add(t);
  if (!queued) {
    queued = true;
    requestAnimationFrame(paint);
  }
}

async function run() {
  const abort = new AbortController();
  state.running = abort;
  const list = [...state.targets];
  const interval = Number($('#interval').value);
  for (const t of list) {
    t.samples = [];
    t.message = '';
    mark(t);
  }
  state.started = Date.now();
  button();
  try {
    await stream(
      'monitor',
      { hosts: list.map((t) => t.host), interval, timeout: 2000, size: Number($('#size').value) },
      (e) => {
        const t = list[e.target];
        if (e.type === 'resolved') t.address = e.address;
        else if (e.type === 'ping')
          t.samples[e.seq] = {
            seq: e.seq,
            t: e.t,
            ms: e.status === 'Success' ? e.rttMs : null,
            osMs: e.osRttMs,
            status: e.status,
            ttl: e.ttl,
          };
        else t.message = e.message;
        mark(t);
      },
      abort.signal,
    );
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message, 'bad');
  }
  if (state.running === abort) stop();
}
function stop() {
  state.running?.abort();
  state.running = null;
  button();
  for (const t of state.targets) mark(t);
}
function restart() {
  state.running?.abort();
  state.running = null;
  run();
}
function button() {
  const on = Boolean(state.running);
  fill($('#toggle'), icon(on ? 'stop' : 'play'), on ? 'Stop' : 'Start');
  $('#toggle').classList.toggle('primary', !on);
}
$('#toggle').addEventListener('click', () => (state.running ? stop() : run()));
for (const id of ['#interval', '#size'])
  $(id).addEventListener('change', () => {
    if (state.running) restart();
  });
$('#window').addEventListener('change', () => state.targets.forEach(mark));
$('#add').addEventListener('submit', (e) => {
  e.preventDefault();
  add($('#host').value);
  $('#host').value = '';
});
$('#export').addEventListener('click', () => {
  const s = Date.now() - state.started;
  const meta = { interval: Number($('#interval').value), size: Number($('#size').value), sample: state.sample };
  const dialog = h(
    'dialog',
    { 'aria-label': 'Export' },
    h(
      'div.body',
      null,
      h('h2', null, 'Export this session'),
      h(
        'p',
        null,
        `${duration(s / 1000)} of measurements. The file contains the hosts and addresses you measured, including your router.`,
      ),
      h(
        'button.btn',
        {
          id: 'export-json',
          onclick: () => {
            download(`network-${stamp()}.json`, toJson(state.targets, meta), 'application/json');
            dialog.close();
          },
        },
        icon('braces'),
        'JSON with statistics',
      ),
      h(
        'button.btn',
        {
          id: 'export-csv',
          onclick: () => {
            download(`network-${stamp()}.csv`, toCsv(state.targets), 'text/csv');
            dialog.close();
          },
        },
        icon('table'),
        'CSV, one row per packet',
      ),
    ),
    h('footer', null, h('button.btn', { onclick: () => dialog.close() }, 'Close')),
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
});

/* Trace route ----------------------------------------------------------- */
let tracing = null;
$('#trace-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (tracing) {
    tracing.abort();
    return;
  }
  const abort = (tracing = new AbortController());
  fill($('#trace-go'), icon('stop'), 'Stop');
  const hops = [];
  const box = $('#hops');
  fill(box);
  const render = () => {
    const top = Math.max(1, ...hops.flatMap((x) => x.times.filter((v) => v !== null)));
    fill(
      box,
      hops.map((x) => {
        const ok = x.times.filter((v) => v !== null);
        const best = ok.length ? Math.min(...ok) : null;
        return h(
          `div.hop${best === null ? '.quiet' : ''}${x.reached ? '.end' : ''}`,
          null,
          h('div.n', null, h('span', null, x.ttl)),
          h(
            'div',
            null,
            x.addresses.length
              ? x.addresses.map((a) => h('code', null, a))
              : h('span.muted', null, x.failure ? STATUS[x.failure] || x.failure : 'No reply'),
            x.name && h('small.truncate', null, x.name),
          ),
          h('div', null, best !== null && h('div.bar-line', { style: { width: `${(best / top) * 100}%` } })),
          h(
            'div.ms',
            null,
            x.times.map((v) => h('span', null, v === null ? 'none' : ms(v))),
          ),
        );
      }),
    );
  };
  try {
    await stream(
      'trace',
      { host: $('#trace-host').value, maxHops: 30, probes: 3, timeout: 1500, names: $('#trace-names').checked },
      (x) => {
        if (x.type === 'hop') {
          hops.push(x);
          render();
        } else if (x.type === 'end')
          toast(
            x.reached
              ? `Reached in ${x.hops} ${x.hops === 1 ? 'hop' : 'hops'}`
              : 'The target did not answer within 30 hops',
            x.reached ? 'ok' : 'warn',
          );
      },
      abort.signal,
    );
  } catch (err) {
    if (err.name !== 'AbortError') toast(err.message, 'bad');
  }
  tracing = null;
  fill($('#trace-go'), icon('route'), 'Trace');
});

/* DNS ------------------------------------------------------------------- */
const PUBLIC = [
  ['Cloudflare', '1.1.1.1'],
  ['Google', '8.8.8.8'],
  ['Quad9', '9.9.9.9'],
];
$('#dns-note').textContent =
  `The lookup goes to your configured server and to ${PUBLIC.map(([n, a]) => `${n} (${a})`).join(', ')}. Each server is asked 3 times and the median is shown.`;
$('#dns-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#dns-name').value;
  const type = $('#dns-type').value;
  const out = $('#dns-out');
  let own = [];
  try {
    own = await api('system-dns');
  } catch (err) {
    toast(err.message, 'bad');
    return;
  }
  const servers = [...own.map((a) => ['Configured server', a]), ...PUBLIC.filter(([, a]) => !own.includes(a))];
  const rows = servers.map(([label, address]) =>
    h('div.dns-row', null, h('div', null, label, h('small.mono', null, address)), h('b', null, '...'), h('ul')),
  );
  fill(out, rows);
  await Promise.all(
    servers.map(async ([, server], i) => {
      try {
        const runs = [];
        for (let k = 0; k < 3; k++) runs.push(await api('dns', { name, type, server, timeout: 2000 }));
        const good = runs.filter((r) => r.ms !== null).sort((a, b) => a.ms - b.ms);
        const r = good[good.length >> 1] || runs[0];
        rows[i].children[1].textContent = r.ms === null ? '-' : ms(r.ms);
        fill(
          rows[i].children[2],
          r.answers.length
            ? r.answers.map((a) =>
                h('li', null, h('code', null, a.data), h('span.muted.small', null, `${a.type}, ${duration(a.ttl)}`)),
              )
            : h('li.muted', null, r.status === 'No error' ? `No ${type} records` : r.status),
        );
      } catch (err) {
        fill(rows[i].children[2], h('li.muted', null, err.message));
      }
    }),
  );
});

group($('#nav'), 'aria-selected', (v) => {
  for (const id of ['monitor', 'trace', 'dns']) $(`#${id}`).hidden = id !== v;
  $('#monitor-actions').hidden = v !== 'monitor';
})('monitor', true);
const info = await connect();
state.sample = info.sample;
const [gateways, suggested] = await Promise.all([
  api('gateways').catch((e) => {
    toast(e.message, 'bad');
    return [];
  }),
  api('suggestions'),
]);
fill(
  $('#quick'),
  gateways
    .slice(0, 2)
    .map((g) =>
      h('button.btn.sm', { type: 'button', tip: g, onclick: () => add(g) }, icon('router', 's'), 'My router'),
    ),
  h(
    'button.btn.sm',
    { type: 'button', tip: '1.1.1.1', onclick: () => add('1.1.1.1') },
    icon('globe', 's'),
    'Cloudflare',
  ),
  h('button.btn.sm', { type: 'button', tip: '8.8.8.8', onclick: () => add('8.8.8.8') }, icon('globe', 's'), 'Google'),
);
if (state.sample) for (const t of suggested) add(t);
document.body.dataset.ready = 'true';
