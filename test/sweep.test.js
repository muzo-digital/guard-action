'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sweepPending } = require('../src/sweep');
const { retryGithub } = require('../src/retry');
const { run } = require('../src/main');
const { makeFakeGithub, makeContext } = require('./helpers/fakeGithub');
const { PR_FIXTURE } = require('./fixtures/prFixture');

const json = (status, body) => ({ status, ok: status < 400, headers: new Headers(), text: async () => JSON.stringify(body) });
function portal({ getRes, postRes = json(200, { ok: true, merged: 1, cancelled: 1, open: 1, skipped: 0 }) }) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return init.method === 'POST' ? postRes : getRes; };
  fn.calls = calls;
  return fn;
}
const prs = {
  1: { state: 'open', merged: false, merged_at: null, closed_at: null },
  2: { state: 'closed', merged: true, merged_at: '2026-12-01T10:00:00Z', closed_at: '2026-12-01T10:00:00Z' },
  3: { state: 'closed', merged: false, merged_at: null, closed_at: '2026-12-02T10:00:00Z' },
};
const ghFor = (map) => ({
  rest: { pulls: { get: async ({ pull_number }) => {
    if (!map[pull_number]) throw Object.assign(new Error('Not Found'), { status: 404 });
    return { data: map[pull_number] };
  } } },
});
const base = { context: makeContext(), ingestUrl: 'https://x.nl', token: 'tok', sleep: async () => {}, log: () => {} };
const list = (...numbers) => json(200, { pending: numbers.map((number) => ({ number })) });

test('sweep: open/merged/closed mix gives one POST, own PR dropped', async () => {
  const fetchImpl = portal({ getRes: list(1, 2, 3, 42) });
  await sweepPending({ ...base, github: ghFor(prs), fetchImpl });
  assert.equal(fetchImpl.calls.length, 2);
  assert.match(fetchImpl.calls[0].url, /\/api\/ingest\/pending\?owner=acme&repo=web$/);
  assert.equal(fetchImpl.calls[0].init.headers['x-qg-token'], 'tok');
  const body = JSON.parse(fetchImpl.calls[1].init.body);
  assert.equal(body.owner, 'acme');
  assert.deepEqual(body.states.map((s) => [s.number, s.state, s.merged]), [[1, 'open', false], [2, 'closed', true], [3, 'closed', false]]);
  assert.equal(body.states[1].mergedAt, '2026-12-01T10:00:00Z');
});

test('sweep: only open PRs means no POST', async () => {
  const fetchImpl = portal({ getRes: list(1) });
  await sweepPending({ ...base, github: ghFor(prs), fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
});

test('sweep: portal 404 or 401 skips quietly', async () => {
  for (const status of [404, 401]) {
    const fetchImpl = portal({ getRes: json(status, { error: 'x' }) });
    await sweepPending({ ...base, github: ghFor(prs), fetchImpl });
    assert.equal(fetchImpl.calls.length, 1);
  }
});

test('sweep: a PR GitHub cannot answer is left out', async () => {
  const fetchImpl = portal({ getRes: list(2, 99) });
  await sweepPending({ ...base, github: ghFor(prs), fetchImpl });
  assert.deepEqual(JSON.parse(fetchImpl.calls[1].init.body).states.map((s) => s.number), [2]);
});

test('run: a throwing sweep never fails the job', async () => {
  const warnings = [];
  const fetchImpl = async (url, init) =>
    init.method === 'GET' ? Promise.reject(new Error('boom')) : { status: 200, ok: true, text: async () => JSON.stringify({ commentMarkdown: '## Muzo Guard', pullRequestId: 'p1', status: 'skipped' }) };
  await run({
    github: makeFakeGithub(PR_FIXTURE), context: makeContext(), core: { setSecret() {}, warning: (m) => warnings.push(m) },
    env: { QG_TOKEN: 'tok', QG_INGEST_URL: 'https://x.nl' }, fetchImpl, sleep: async () => {}, log: () => {},
  });
  assert.ok(warnings.some((w) => w.includes('boom') || w.includes('Pending sweep')));
});

test('retryGithub: retries a 503 then succeeds, does not retry a 404', async () => {
  let n = 0;
  const flaky = async () => { if (++n < 2) throw Object.assign(new Error('unavailable'), { status: 503 }); return 'ok'; };
  assert.equal(await retryGithub(flaky, { sleep: async () => {}, warn: () => {} }), 'ok');
  assert.equal(n, 2);
  let m = 0;
  const missing = async () => { m++; throw Object.assign(new Error('Not Found'), { status: 404 }); };
  await assert.rejects(retryGithub(missing, { sleep: async () => {}, warn: () => {} }), /Not Found/);
  assert.equal(m, 1);
});

test('sweep: stops reading PRs once the time budget is spent', async () => {
  let t = 0;
  const gh = { rest: { pulls: { get: async ({ pull_number }) => { t += 40000; return { data: prs[pull_number] }; } } } };
  const fetchImpl = portal({ getRes: list(2, 3, 1) });
  await sweepPending({ ...base, github: gh, fetchImpl, now: () => t });
  assert.deepEqual(JSON.parse(fetchImpl.calls[1].init.body).states.map((s) => s.number), [2, 3]);
});

test('sweep: stops the GitHub loop after the first PR that still fails with 5xx', async () => {
  let gets = 0;
  const gh = { rest: { pulls: { get: async () => { gets++; throw Object.assign(new Error('unavailable'), { status: 503 }); } } } };
  const fetchImpl = portal({ getRes: list(2, 3, 1) });
  await sweepPending({ ...base, github: gh, fetchImpl });
  assert.equal(gets, 2); // one retry, then stop
  assert.equal(fetchImpl.calls.length, 1);
});

function runWith({ fetchImpl, github = makeFakeGithub(PR_FIXTURE) }) {
  const warnings = [];
  const promise = run({
    github, context: makeContext(), core: { setSecret() {}, warning: (m) => warnings.push(m) },
    env: { QG_TOKEN: 'tok', QG_INGEST_URL: 'https://x.nl' }, fetchImpl, sleep: async () => {}, log: () => {},
  });
  return { promise, warnings };
}

test('run: a failed main path still sweeps and rethrows the original error', async () => {
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(url);
    if (url.endsWith('/api/ingest/pr')) return { status: 400, ok: false, text: async () => JSON.stringify({ error: 'bad' }) };
    return json(200, { pending: [] });
  };
  const { promise } = runWith({ fetchImpl });
  await assert.rejects(promise, /Missing commentMarkdown/);
  assert.ok(urls.some((u) => u.includes('/api/ingest/pending')));
});

test('run: no sweep when the ingest itself failed after all retries', async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return { status: 503, ok: false, text: async () => 'down' }; };
  const { promise } = runWith({ fetchImpl });
  await assert.rejects(promise, /not recorded/);
  assert.ok(!urls.some((u) => u.includes('/api/ingest/pending')));
});
