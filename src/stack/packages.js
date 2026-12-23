'use strict';

const { clip } = require('./limits');

// Code-unit order, so the result does not depend on the runner's locale.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Shared last step of every lockfile parser: clip name, version and workspace,
 * drop duplicates of the clipped triple and sort by workspace, name, version.
 */
function finalizePackages(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const pkg = { name: clip(raw.name), version: clip(raw.version), workspace: clip(raw.workspace) };
    const id = JSON.stringify([pkg.name, pkg.version, pkg.workspace]);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(pkg);
  }
  return out.sort((a, b) => cmp(a.workspace, b.workspace) || cmp(a.name, b.name) || cmp(a.version, b.version));
}

module.exports = { finalizePackages };
