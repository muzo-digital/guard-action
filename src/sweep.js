'use strict';
const { VERSION } = require('./version');
const { fetchWithRetry, retryGithub, isRetryableStatus } = require('./retry');
const { ingestEndpoint } = require('./ingest');

const MAX_SWEEP = 50; // gelijk aan de limiet van de portal
const BUDGET_MS = 60000; // best effort: de sweep mag de job van een klant niet merkbaar verlengen
const PORTAL_RETRY = { timeoutMs: 15000, delaysMs: [2000, 5000] };
const GITHUB_RETRY = { delaysMs: [2000] };

/**
 * Vraagt de portal welke PR's van deze repo nog pending staan, leest hun status op GitHub en meldt
 * de afgesloten terug, zodat gemiste merge-events alsnog verwerkt worden. Eigen repo, eigen tokens.
 */
async function sweepPending({ github, context, ingestUrl, token, fetchImpl = fetch, sleep, log = console.log, warn = log, budgetMs = BUDGET_MS, now = Date.now }) {
  const deadline = now() + budgetMs;
  const { owner, repo } = context.repo;
  const headers = { 'Content-Type': 'application/json', 'x-qg-token': token, 'x-guard-action-version': VERSION };
  const read = async (res) => {
    const raw = await res.text();
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    return { status: res.status, body, raw };
  };
  const call = (path, init, label) =>
    fetchWithRetry({ url: ingestEndpoint(ingestUrl, path), init, fetchImpl, read, label, log, warn, ...PORTAL_RETRY, ...(sleep ? { sleep } : {}) });

  const query = `?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`;
  const list = await call(`/api/ingest/pending${query}`, { method: 'GET', headers }, 'Pending sweep list');
  if (list.status === 401 || list.status === 404) {
    log(`Pending sweep skipped: portal answered HTTP ${list.status}.`);
    return;
  }
  if (list.status !== 200 || !list.body || !Array.isArray(list.body.pending)) {
    warn(`Pending sweep: unexpected portal answer (HTTP ${list.status}).`);
    return;
  }

  const own = context.payload.pull_request.number;
  const numbers = list.body.pending.map((p) => p.number).filter((n) => n !== own).slice(0, MAX_SWEEP);
  const states = [];
  for (const number of numbers) {
    if (now() > deadline) {
      log('Pending sweep: time budget spent, reporting what it has.');
      break;
    }
    try {
      const { data } = await retryGithub(() => github.rest.pulls.get({ owner, repo, pull_number: number }), { warn: log, ...GITHUB_RETRY, ...(sleep ? { sleep } : {}) });
      states.push({ number, state: data.state, merged: Boolean(data.merged), mergedAt: data.merged_at ?? null, closedAt: data.closed_at ?? null });
    } catch (error) {
      log(`Pending sweep: PR #${number} left out (${error.message}).`);
      if (isRetryableStatus(error.status)) break; // GitHub is unhealthy; the next run sweeps again
    }
  }

  if (!states.some((s) => s.state !== 'open')) {
    log(`Pending sweep: ${numbers.length} pending, nothing to report.`);
    return;
  }
  const res = await call(
    '/api/ingest/pending',
    { method: 'POST', headers, body: JSON.stringify({ owner, repo, states }) },
    'Pending sweep report'
  );
  const b = res.body || {};
  if (res.status !== 200) warn(`Pending sweep: portal answered HTTP ${res.status} to the report.`);
  log(`Pending sweep: HTTP ${res.status}, merged ${b.merged ?? '?'}, cancelled ${b.cancelled ?? '?'}, open ${b.open ?? '?'}, skipped ${b.skipped ?? '?'}.`);
}

module.exports = { sweepPending };
