'use strict';

const path = require('node:path');
const { clip, MAX_PACKAGES, MAX_LOCKFILE_BYTES, MAX_NESTED_LOCKFILES } = require('./limits');
const { parsePackageLock } = require('./packageLock');
const { parsePnpmLock } = require('./pnpmLock');

const PARSERS = { 'package-lock.json': parsePackageLock, 'pnpm-lock.yaml': parsePnpmLock };

// Signs of a JavaScript project whose lockfile we cannot read.
const JS_MARKERS = new Set(['package.json', 'yarn.lock', 'bun.lock', 'bun.lockb', 'npm-shrinkwrap.json']);

const isRoot = (p) => !p.includes('/');
const outsideNodeModules = (e) => e.type === 'blob' && !e.path.split('/').includes('node_modules');

/** All supported lockfiles outside node_modules: root ones first, then nested, both sorted by path. */
function selectLockfiles(tree) {
  const found = tree
    .filter((e) => outsideNodeModules(e) && Object.hasOwn(PARSERS, path.posix.basename(e.path)))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { root: found.filter((e) => isRoot(e.path)), nested: found.filter((e) => !isRoot(e.path)) };
}

const hasJsProject = (tree) => tree.some((e) => outsideNodeModules(e) && JS_MARKERS.has(path.posix.basename(e.path)));

function parseLockfile(filePath, text) {
  const dir = path.posix.dirname(filePath);
  return PARSERS[path.posix.basename(filePath)](text, dir === '.' ? '' : dir);
}

/**
 * Direct dependencies from the lockfiles at the merge commit, for the `stack`
 * field of the merged-PR payload. Returns null when nothing should be sent (not
 * merged into the default branch). Never throws: a failure gives
 * { scanned: false, reason }, so the server can tell it apart from "no packages".
 * Never cuts silently: too many lockfiles or packages also give scanned: false.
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

    const { root, nested } = selectLockfiles(data.tree);
    if (nested.length > MAX_NESTED_LOCKFILES) return failed('too_many_lockfiles', `${nested.length} nested`);
    const selected = [...root, ...nested];
    if (selected.length === 0) {
      // "No packages" may only be claimed for a repo without any JavaScript project.
      return hasJsProject(data.tree) ? failed('lockfile_unsupported', 'no package-lock.json or pnpm-lock.yaml') : { scanned: true, lockfiles: [], packages: [] };
    }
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
      if (packages.length > MAX_PACKAGES) return failed('too_many_packages', `more than ${MAX_PACKAGES}`);
    }
    return { scanned: true, lockfiles, packages };
  } catch (error) {
    return failed('github_error', error.message);
  }
}

module.exports = { collectStack };
