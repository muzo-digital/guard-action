'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { finalizePackages } = require('../src/stack/packages');

test('finalizePackages clips, deduplicates on the clipped triple and sorts by code unit', () => {
  const long = 'x'.repeat(300);
  const out = finalizePackages([
    { name: 'b', version: '1.0.0', workspace: '.' },
    { name: 'a', version: '2.0.0', workspace: 'apps/web' },
    { name: 'B', version: '1.0.0', workspace: '.' },
    { name: 'b', version: '1.0.0', workspace: '.' },
    { name: 'a', version: '1.0.0', workspace: 'apps/web' },
    { name: `${long}a`, version: '1', workspace: '.' },
    { name: `${long}b`, version: '1', workspace: '.' },
  ]);
  assert.deepEqual(out, [
    { name: 'B', version: '1.0.0', workspace: '.' },
    { name: 'b', version: '1.0.0', workspace: '.' },
    { name: 'x'.repeat(200), version: '1', workspace: '.' },
    { name: 'a', version: '1.0.0', workspace: 'apps/web' },
    { name: 'a', version: '2.0.0', workspace: 'apps/web' },
  ]);
});
