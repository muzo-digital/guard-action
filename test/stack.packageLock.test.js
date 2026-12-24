'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parsePackageLock } = require('../src/stack/packageLock');
const { clip, MAX_PACKAGES, MAX_LOCKFILE_BYTES, MAX_NESTED_LOCKFILES } = require('../src/stack/limits');

const read = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'stack', name), 'utf8');

test('direct deps per workspace with lockfile version', () => {
  const out = parsePackageLock(read('package-lock-workspaces.json'), '');
  assert.deepEqual(out.find((p) => p.name === 'next' && p.workspace === 'apps/web'), { name: 'next', version: '16.4.5', workspace: 'apps/web' });
});

test('resolves hoisted versions for workspaces', () => {
  const out = parsePackageLock(read('package-lock-workspaces.json'), '');
  // apps/web depends on react, which only exists at the root node_modules/react
  assert.deepEqual(out.find((p) => p.name === 'react' && p.workspace === 'apps/web'), { name: 'react', version: '19.2.0', workspace: 'apps/web' });
  // apps/api gets the hoisted next, apps/web its own nested copy
  assert.deepEqual(out.find((p) => p.name === 'next' && p.workspace === 'apps/api'), { name: 'next', version: '15.5.2', workspace: 'apps/api' });
});

test('transitive duplicate is not reported (SOR case)', () => {
  const out = parsePackageLock(read('package-lock-sor.json'), '');
  assert.deepEqual(out.filter((p) => p.name === 'next').map((p) => p.version), ['16.4.6']);
  // fixture: root dep next 16.4.6; node_modules/@react-email/preview-server/node_modules/next 15.5.2
});

test('nested lockfile prefixes the workspace', () => {
  const out = parsePackageLock(read('package-lock-workspaces.json'), 'apps/api/widget');
  assert.ok(out.length > 0);
  assert.ok(out.every((p) => p.workspace.startsWith('apps/api/widget')));
  assert.ok(out.some((p) => p.workspace === 'apps/api/widget' && p.name === 'typescript'));
  assert.ok(out.some((p) => p.workspace === 'apps/api/widget/apps/web' && p.name === 'next'));
});

test('lockfileVersion 1 is unsupported', () => {
  assert.throws(() => parsePackageLock('{"lockfileVersion":1,"dependencies":{}}', ''), /unsupported_lockfile_version/);
});

test('missing lockfileVersion is unsupported', () => {
  assert.throws(() => parsePackageLock('{"packages":{}}', ''), /unsupported_lockfile_version/);
});

test('invalid JSON propagates the parse error', () => {
  assert.throws(() => parsePackageLock('{not json', ''), SyntaxError);
});

test('full output: links followed, missing skipped, deduplicated, sorted by workspace then name', () => {
  const out = parsePackageLock(read('package-lock-workspaces.json'), '');
  assert.deepEqual(out, [
    { name: 'typescript', version: '5.9.3', workspace: '.' },
    { name: 'next', version: '15.5.2', workspace: 'apps/api' },
    { name: 'zod', version: '4.1.12', workspace: 'apps/api' },
    { name: '@acme/ui', version: '0.3.1', workspace: 'apps/web' },
    { name: 'next', version: '16.4.5', workspace: 'apps/web' },
    { name: 'react', version: '19.2.0', workspace: 'apps/web' },
  ]);
});

test('walks up intermediate node_modules directories', () => {
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { workspaces: ['apps/web/sub'] },
      'apps/web/sub': { dependencies: { left: '*' } },
      'apps/web/node_modules/left': { version: '2.0.0' },
      'node_modules/left': { version: '1.0.0' },
    },
  });
  assert.deepEqual(parsePackageLock(lock, ''), [{ name: 'left', version: '2.0.0', workspace: 'apps/web/sub' }]);
});

test('npm aliases are skipped (installed entry has another name)', () => {
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { next: 'npm:@acme/next-fork@99.0.0', react: '^19.0.0', util: '*' } },
      'node_modules/next': { name: '@acme/next-fork', version: '99.0.0' },
      'node_modules/react': { name: 'react', version: '19.2.0' },
      'node_modules/util': { resolved: 'packages/util', link: true },
      'packages/util': { name: '@acme/util', version: '1.0.0' },
    },
  });
  assert.deepEqual(parsePackageLock(lock, ''), [
    { name: 'react', version: '19.2.0', workspace: '.' },
    { name: 'util', version: '1.0.0', workspace: '.' },
  ]);
});

test('clips long names, versions and workspaces', () => {
  const long = 'x'.repeat(300);
  const lock = JSON.stringify({
    lockfileVersion: 2,
    packages: { '': { dependencies: { [long]: '*' } }, [`node_modules/${long}`]: { version: long } },
  });
  const [p] = parsePackageLock(lock, long);
  assert.equal(p.name.length, 200);
  assert.equal(p.version.length, 200);
  assert.equal(p.workspace.length, 200);
});

test('limits', () => {
  assert.equal(clip('a'.repeat(201)), 'a'.repeat(200));
  assert.equal(clip('abc'), 'abc');
  assert.equal(MAX_PACKAGES, 500);
  assert.equal(MAX_LOCKFILE_BYTES, 5 * 1024 * 1024);
  assert.equal(MAX_NESTED_LOCKFILES, 5);
});
