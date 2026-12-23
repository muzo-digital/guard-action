'use strict';

const path = require('node:path');
const { clip, MAX_PACKAGES, MAX_LOCKFILE_BYTES, MAX_NESTED_LOCKFILES } = require('./limits');
const { parsePackageLock } = require('./packageLock');
const { parsePnpmLock } = require('./pnpmLock');

const PARSERS = { 'package-lock.json': parsePackageLock, 'pnpm-lock.yaml': parsePnpmLock };

const isRoot = (p) => !p.includes('/');

/** Root lockfiles first, then at most MAX_NESTED_LOCKFILES nested ones, both sorted by path. */
function selectLockfiles(tree) {
  const found = tree
    .filter((e) => e.type === 'blob' && Object.hasOwn(PARSERS, path.posix.basename(e.path)))
    .filter((e) => !e.path.split('/').includes('node_modules'))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return [...found.filter((e) => isRoot(e.path)), ...found.filter((e) => !isRoot(e.path)).slice(0, MAX_NESTED_LOCKFILES)];
}

function parseLockfile(filePath, text) {
  const dir = path.posix.dirname(filePath);
  return PARSERS[path.posix.basename(filePath)](text, dir === '.' ? '' : dir);
}

/**
 * Direct dependencies from the lockfiles at the merge commit, for the `stack`
 * field of the merged-PR payload. Returns null when nothing should be sent (not
 * merged into the default branch). Never throws: a failure gives
 * { scanned: false, reason }, so the server can tell it apart from "no packages".
 */
async function collectStack({ github, context, log = console.log }) {
  const failed = (reason, detail) => {
    log(`Stack not scanned: ${reason}${detail ? ` (${detail})` : ''}`);
    return { scanned: false, reason };
  };
  try {
    const { pull_request: pr, repository } = context.payload;
    const sha = pr.merge_commit_sha;
    if (!sha || pr.base.ref !== repository?.default_branch) return null;

    const { owner, repo } = context.repo;
    const { data } = await github.rest.git.getTree({ owner, repo, tree_sha: sha, recursive: '1' });
    if (data.truncated) return failed('tree_truncated');

    const selected = selectLockfiles(data.tree);
    const tooLarge = selected.find((e) => e.size > MAX_LOCKFILE_BYTES);
    if (tooLarge) return failed('lockfile_too_large', tooLarge.path);

    const lockfiles = [];
    const packages = [];
    for (const entry of selected) {
      const { data: blob } = await github.rest.git.getBlob({ owner, repo, file_sha: entry.sha });
      const text = Buffer.from(blob.content, 'base64').toString('utf8');
      let parsed;
      try {
        parsed = parseLockfile(entry.path, text);
      } catch (error) {
        const reason = error.message === 'unsupported_lockfile_version' ? 'lockfile_unsupported' : 'lockfile_unparseable';
        return failed(reason, entry.path);
      }
      lockfiles.push(clip(entry.path));
      for (const pkg of parsed) packages.push(pkg);
    }
    return { scanned: true, lockfiles, packages: packages.slice(0, MAX_PACKAGES) };
  } catch (error) {
    return failed('github_error', error.message);
  }
}

module.exports = { collectStack };
