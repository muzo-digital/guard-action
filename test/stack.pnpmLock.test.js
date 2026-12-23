'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parsePnpmLock } = require('../src/stack/pnpmLock');

const read = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'stack', name), 'utf8');

test('v9 importers with workspaces', () => {
  assert.deepEqual(parsePnpmLock(read('pnpm-lock-v9.yaml'), '').find((p) => p.name === 'next'), { name: 'next', version: '15.5.28', workspace: 'apps/web' });
});

test('strips peer suffixes and skips links', () => {
  const out = parsePnpmLock(read('pnpm-lock-v9.yaml'), '');
  assert.ok(out.every((p) => !/[(_]/.test(p.version)));
  assert.equal(out.find((p) => p.name === '@acme/ui'), undefined); // version: link:../../packages/ui
});

test('v9 full output: direct deps only, no optional or snapshot entries, sorted', () => {
  assert.deepEqual(parsePnpmLock(read('pnpm-lock-v9.yaml'), ''), [
    { name: 'typescript', version: '5.9.3', workspace: '.' },
    { name: '@supabase/supabase-js', version: '2.58.0', workspace: 'apps/web' },
    { name: '@types/react', version: '19.2.2', workspace: 'apps/web' },
    { name: 'next', version: '15.5.28', workspace: 'apps/web' },
    { name: 'react', version: '19.2.0', workspace: 'apps/web' },
    { name: 'react', version: '19.2.0', workspace: 'packages/ui' },
  ]);
});

test('v6 format', () => {
  const out = parsePnpmLock(read('pnpm-lock-v6.yaml'), '');
  assert.deepEqual(out.find((p) => p.name === 'next'), { name: 'next', version: '14.0.3', workspace: 'apps/web' });
  assert.ok(out.every((p) => !/[(_]/.test(p.version)));
  assert.equal(out.find((p) => p.name === '@acme/ui'), undefined); // link:
  assert.equal(out.find((p) => p.name === 'local-thing'), undefined); // file:
  // quoted importer key 'packages/ui'
  assert.deepEqual(out.find((p) => p.name === 'typescript'), { name: 'typescript', version: '5.3.2', workspace: 'packages/ui' });
  assert.equal(out.length, 5);
});

test('v5 single project without importers', () => {
  assert.deepEqual(parsePnpmLock(read('pnpm-lock-v5.yaml'), ''), [
    { name: '@supabase/supabase-js', version: '2.38.0', workspace: '.' },
    { name: 'next', version: '13.5.6', workspace: '.' },
    { name: 'react', version: '18.2.0', workspace: '.' },
    { name: 'typescript', version: '5.2.2', workspace: '.' },
  ]);
});

test('v5 importers with inline versions', () => {
  const lock = [
    'lockfileVersion: 5.4',
    '',
    'importers:',
    '',
    '  .:',
    '    specifiers:',
    '      turbo: ^1.10.0',
    '    devDependencies:',
    '      turbo: 1.10.16',
    '',
    '  apps/web:',
    '    specifiers:',
    '      next: ^13.5.0',
    '    dependencies:',
    '      next: 13.5.6_react@18.2.0',
    "      '@acme/ui': link:../../packages/ui",
    '',
  ].join('\n');
  assert.deepEqual(parsePnpmLock(lock, ''), [
    { name: 'turbo', version: '1.10.16', workspace: '.' },
    { name: 'next', version: '13.5.6', workspace: 'apps/web' },
  ]);
});

test('v6 single project without importers', () => {
  const lock = [
    "lockfileVersion: '6.0'",
    '',
    'dependencies:',
    '  next:',
    '    specifier: ^14.0.0',
    '    version: 14.0.3(react@18.2.0)',
    '',
    'devDependencies:',
    '  local:',
    '    specifier: workspace:*',
    '    version: workspace:*',
    '',
  ].join('\n');
  assert.deepEqual(parsePnpmLock(lock, ''), [{ name: 'next', version: '14.0.3', workspace: '.' }]);
});

test('quoted scoped names', () => {
  for (const file of ['pnpm-lock-v9.yaml', 'pnpm-lock-v6.yaml', 'pnpm-lock-v5.yaml']) {
    const out = parsePnpmLock(read(file), '');
    assert.ok(out.some((p) => p.name === '@supabase/supabase-js'), file);
  }
  const lock = 'lockfileVersion: "9.0"\nimporters:\n  "apps/x":\n    dependencies:\n      "@a/b":\n        specifier: "1"\n        version: "1.2.3"\n';
  assert.deepEqual(parsePnpmLock(lock, ''), [{ name: '@a/b', version: '1.2.3', workspace: 'apps/x' }]);
});

test('nested lockfile prefixes the workspace', () => {
  const out = parsePnpmLock(read('pnpm-lock-v9.yaml'), 'tools/site');
  assert.ok(out.every((p) => p.workspace.startsWith('tools/site')));
  assert.ok(out.some((p) => p.workspace === 'tools/site' && p.name === 'typescript'));
  assert.ok(out.some((p) => p.workspace === 'tools/site/apps/web' && p.name === 'next'));
});

test('CRLF line endings', () => {
  const out = parsePnpmLock(read('pnpm-lock-v9.yaml').replace(/\n/g, '\r\n'), '');
  assert.deepEqual(out, parsePnpmLock(read('pnpm-lock-v9.yaml'), ''));
});

test('clips long names, versions and workspaces', () => {
  const long = 'x'.repeat(300);
  const lock = `lockfileVersion: '9.0'\nimporters:\n  ${long}:\n    dependencies:\n      ${long}:\n        specifier: '*'\n        version: 1${long}\n`;
  const [p] = parsePnpmLock(lock, '');
  assert.equal(p.name.length, 200);
  assert.equal(p.version.length, 200);
  assert.equal(p.workspace.length, 200);
});

test('garbage input', () => {
  assert.throws(() => parsePnpmLock('hello: [', ''), /unparseable_lockfile/);
});

test('lockfileVersion without importers or dependencies gives nothing', () => {
  assert.deepEqual(parsePnpmLock("lockfileVersion: '9.0'\n", ''), []);
});

test('skips aliases and non-registry versions', () => {
  const dep = (name, version) => `      ${name}:\n        specifier: '*'\n        version: ${version}\n`;
  const lock = `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n` +
    dep('string-width-cjs', 'string-width@4.2.3') +
    dep('next-alias', '/next@14.0.0') +
    dep('from-git', 'https://codeload.github.com/acme/x/tar.gz/abc123') +
    dep('from-ssh', 'git+ssh://git@github.com/acme/y.git#abc123') +
    dep('next', '14.0.3');
  assert.deepEqual(parsePnpmLock(lock, ''), [{ name: 'next', version: '14.0.3', workspace: '.' }]);
});
