'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { collectStack } = require('../src/stack/collectStack');
const { makeFakeGithub, makeContext } = require('./helpers/fakeGithub');

const SHA = 'm'.repeat(40);
const mergedContext = (over = {}) => makeContext({ action: 'closed', merged: true, mergeCommitSha: SHA, ...over });
const npmLock = (deps) => {
  const packages = { '': { dependencies: {} } };
  for (const [name, version] of Object.entries(deps)) {
    packages[''].dependencies[name] = version;
    packages[`node_modules/${name}`] = { version };
  }
  return JSON.stringify({ lockfileVersion: 3, packages });
};
const file = (path, sha = path, size = 100) => ({ path, type: 'blob', size, sha });

async function collect(fixture, context = mergedContext()) {
  const github = makeFakeGithub(fixture);
  const result = await collectStack({ github, context, log: () => {} });
  collect.calls = github.calls;
  return result;
}
const blobCalls = () => collect.calls.filter(([n]) => n === 'git.getBlob').map(([, p]) => p.file_sha);

test('no lockfile → scanned with empty lists', async () => {
  assert.deepEqual(await collect({ tree: [{ path: 'README.md', type: 'blob', size: 10 }] }), { scanned: true, lockfiles: [], packages: [] });
});

test('root package-lock is read at the merge commit', async () => {
  const out = await collect({ tree: [file('package-lock.json', 's1')], blobs: { s1: npmLock({ next: '14.0.3' }) } });
  assert.deepEqual(out, { scanned: true, lockfiles: ['package-lock.json'], packages: [{ name: 'next', version: '14.0.3', workspace: '.' }] });
  assert.deepEqual(collect.calls[0], ['git.getTree', { owner: 'acme', repo: 'web', tree_sha: SHA, recursive: '1' }]);
  assert.deepEqual(collect.calls[1], ['git.getBlob', { owner: 'acme', repo: 'web', file_sha: 's1' }]);
});

test('root first, then nested by path; pnpm lockfiles and nested workspaces', async () => {
  const pnpm = "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      react:\n        specifier: '19'\n        version: 19.2.0\n";
  const out = await collect({
    tree: [file('tools/b/pnpm-lock.yaml', 'p'), file('a/package-lock.json', 'n'), file('pnpm-lock.yaml', 'p'), { path: 'c/package-lock.json', type: 'tree', sha: 't' }, file('d/my-package-lock.json')],
    blobs: { p: pnpm, n: npmLock({ next: '14.0.3' }) },
  });
  assert.deepEqual(out.lockfiles, ['pnpm-lock.yaml', 'a/package-lock.json', 'tools/b/pnpm-lock.yaml']);
  assert.deepEqual(out.packages.map((p) => [p.name, p.workspace]), [['react', '.'], ['next', 'a'], ['react', 'tools/b']]);
});

test('ignores lockfiles inside node_modules and caps nested at 5', async () => {
  const nested = ['g', 'f', 'e', 'd', 'c', 'b', 'a'].map((d) => file(`${d}/package-lock.json`, d));
  const blobs = Object.fromEntries(['root', 'a', 'b', 'c', 'd', 'e'].map((s) => [s, npmLock({})]));
  const out = await collect({
    tree: [...nested, file('node_modules/x/package-lock.json'), file('0/node_modules/y/pnpm-lock.yaml'), file('package-lock.json', 'root')],
    blobs,
  });
  assert.deepEqual(out.lockfiles, ['package-lock.json', 'a', 'b', 'c', 'd', 'e'].map((d, i) => (i === 0 ? d : `${d}/package-lock.json`)));
  assert.deepEqual(blobCalls(), ['root', 'a', 'b', 'c', 'd', 'e']);
});

test('too large → scanned:false', async () => {
  const out = await collect({ tree: [file('package-lock.json', 's1'), file('a/package-lock.json', 's2', 5 * 1024 * 1024 + 1)], blobs: { s1: npmLock({}) } });
  assert.deepEqual(out, { scanned: false, reason: 'lockfile_too_large' });
  assert.deepEqual(blobCalls(), []);
});

test('unparseable → scanned:false', async () => {
  for (const path of ['package-lock.json', 'pnpm-lock.yaml']) {
    assert.deepEqual(await collect({ tree: [file(path, 's1')], blobs: { s1: 'not json' } }), { scanned: false, reason: 'lockfile_unparseable' }, path);
  }
});

test('package-lock v1 → lockfile_unsupported', async () => {
  const out = await collect({ tree: [file('package-lock.json', 's1')], blobs: { s1: '{"lockfileVersion":1}' } });
  assert.deepEqual(out, { scanned: false, reason: 'lockfile_unsupported' });
});

test('500 package cap and 200 char clip', async () => {
  const deps = { ['a'.repeat(300)]: '1.0.0' };
  for (let i = 0; i < 600; i++) deps[`dep-${String(i).padStart(3, '0')}`] = '1.0.0';
  const dir = 'd'.repeat(300);
  const out = await collect({ tree: [file(`${dir}/package-lock.json`, 's1')], blobs: { s1: npmLock(deps) } });
  assert.equal(out.packages.length, 500);
  assert.equal(out.packages[0].name.length, 200);
  assert.equal(out.packages[0].workspace.length, 200);
  assert.equal(out.packages[499].name, 'dep-498');
  assert.equal(out.lockfiles[0].length, 200);
});

test('merge into a non-default branch → null', async () => {
  assert.equal(await collect({ tree: [] }, mergedContext({ baseRef: 'develop' })), null);
  assert.deepEqual(collect.calls, []);
});

test('no merge_commit_sha → null', async () => {
  assert.equal(await collect({ tree: [] }, mergedContext({ mergeCommitSha: null })), null);
  assert.deepEqual(collect.calls, []);
});

test('truncated tree → tree_truncated', async () => {
  assert.deepEqual(await collect({ tree: [], truncated: true }), { scanned: false, reason: 'tree_truncated' });
});

test('API error → scanned:false github_error', async () => {
  assert.deepEqual(await collect({ treeError: 'boom' }), { scanned: false, reason: 'github_error' });
  assert.deepEqual(await collect({ tree: [file('package-lock.json', 'missing')] }), { scanned: false, reason: 'github_error' });
});
