'use strict';
const { collectPayload } = require('./collect');
const { collectMergeDiff } = require('./mergeDiff');
const { collectCommitCommitterEmails } = require('./commitCommitters');
const { postIngest, ingestEndpoint } = require('./ingest');
const { upsertComment } = require('./comment');
const { pollAnalysis } = require('./poll');
const { sweepPending } = require('./sweep');
const { collectStack } = require('./stack/collectStack');

const DEFAULT_INGEST_URL = 'https://portal.muzo.digital';
// Vercel weigert request bodies boven 4,5 MB nog vóór de route draait; dan gaat de merge verloren.
const MAX_BODY_BYTES = 4_000_000;

async function run({ github, context, core, env = process.env, fetchImpl = fetch, sleep, log = console.log, maxBodyBytes = MAX_BODY_BYTES }) {
  const token = env.QG_TOKEN;
  if (!token) {
    throw new Error(
      'Het secret QG_INGEST_TOKEN is leeg. Voeg het toe onder Settings → Secrets and variables → Actions. ' +
        'PR\'s vanuit een fork krijgen geen secrets; die worden niet door Muzo Guard verwerkt.'
    );
  }
  core.setSecret(token);
  const ingestUrl = env.QG_INGEST_URL || DEFAULT_INGEST_URL;

  const warn = (message) => (typeof core.warning === 'function' ? core.warning(message) : log(message));
  let sweepAllowed = true;
  let initial;
  try {
    const { payload, commits, commitsOk } = await collectPayload({ github, context, log, ...(sleep ? { sleep } : {}) });

    const commitCommitterEmails = collectCommitCommitterEmails(commits, commitsOk);
    if (commitCommitterEmails) payload.commitCommitterEmails = commitCommitterEmails;

    if (context.payload.action === 'closed' && payload.merged) {
      payload.mergeDiff = await collectMergeDiff({ github, context, commits, commitsOk, log, ...(sleep ? { sleep } : {}) });
      // The server's closed path reads no files; dropping the content keeps the
      // body well under the limit now that the merge diff is added.
      // The patches too: the closed path does not read them; additions/deletions stay.
      for (const file of payload.filesWithDiff) {
        delete file.content;
        file.patch = '';
      }
      const stack = await collectStack({ github, context, log });
      if (stack) payload.stack = stack;
      const bodyBytes = Buffer.byteLength(JSON.stringify(payload));
      if (bodyBytes > maxBodyBytes) {
        payload.mergeDiff = { error: 'body_too_large' };
        log(`Merge diff dropped: body of ${bodyBytes} bytes exceeds ${maxBodyBytes} (body_too_large)`);
      }
      if (payload.mergeDiff.error) log(`Merge diff unavailable: ${payload.mergeDiff.error}`);
    }

    log(`Calling: ${ingestEndpoint(ingestUrl, '/api/ingest/pr')}`);
    let response;
    try {
      response = await postIngest({ ingestUrl, token, payload, fetchImpl, ...(sleep ? { sleep } : {}), log, warn });
    } catch (error) {
      sweepAllowed = false; // portal down after all retries: a sweep would only repeat the failures
      throw error;
    }
    log(`Raw response: HTTP ${response.status} ${response.raw}`);

    initial = response.body;
    if (!initial || !initial.commentMarkdown) {
      throw new Error('Missing commentMarkdown in API response');
    }
    await upsertComment({ github, context, body: initial.commentMarkdown });

  } finally {
    // Best effort, also after a failed main path (the original error still propagates): the sweep must never fail the job.
    if (sweepAllowed) {
      try {
        await sweepPending({ github, context, ingestUrl, token, fetchImpl, ...(sleep ? { sleep } : {}), log, warn });
      } catch (error) {
        warn(`Pending sweep failed: ${error.message}`);
      }
    }
  }

  const shouldPoll =
    env.QG_POLL !== 'false' &&
    context.payload.action !== 'closed' &&
    Boolean(initial.pullRequestId) &&
    initial.status !== 'skipped';
  if (!shouldPoll) {
    log('PR not tracked, skipped or closed — nothing to poll for.');
    return;
  }

  // Pollen mag de job nooit laten falen: de volgende push of de merge vult de comment alsnog aan.
  try {
    const markdown = await pollAnalysis({ ingestUrl, token, context, fetchImpl, ...(sleep ? { sleep } : {}), log });
    if (!markdown) {
      log('Analysis not finished within the polling window — the comment will be updated on the next push or merge.');
      return;
    }
    await upsertComment({ github, context, body: markdown });
  } catch (error) {
    log(`Updating the comment with the analysis failed: ${error.message}`);
  }
}

module.exports = { run, DEFAULT_INGEST_URL, MAX_BODY_BYTES };
