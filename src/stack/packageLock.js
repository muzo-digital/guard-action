'use strict';

const path = require('node:path');
const { clip } = require('./limits');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInstalled = (key) => key.startsWith('node_modules/') || key.includes('/node_modules/');

/**
 * Direct dependencies per workspace from a package-lock.json (v2/v3), with the
 * version npm actually installed. Transitive packages are not reported.
 * `lockfileDir` is the lockfile's directory relative to the repo root ('' for
 * the root). Throws 'unsupported_lockfile_version' for v1; JSON errors propagate.
 */
function parsePackageLock(text, lockfileDir) {
  const data = JSON.parse(text);
  if (!isObject(data) || !(data.lockfileVersion >= 2)) throw new Error('unsupported_lockfile_version');
  const packages = isObject(data.packages) ? data.packages : {};
  const entry = (key) => (Object.hasOwn(packages, key) && isObject(packages[key]) ? packages[key] : null);

  // Nearest node_modules/<name> from the workspace up to the root, links followed.
  const resolveVersion = (wsKey, name) => {
    const segments = wsKey === '' ? [] : wsKey.split('/');
    for (let i = segments.length; i >= 0; i--) {
      const prefix = segments.slice(0, i).join('/');
      let found = entry(prefix === '' ? `node_modules/${name}` : `${prefix}/node_modules/${name}`);
      if (!found) continue;
      if (found.link === true) found = typeof found.resolved === 'string' ? entry(found.resolved) : null;
      return found && typeof found.version === 'string' ? found.version : null;
    }
    return null;
  };

  const seen = new Set();
  const out = [];
  for (const wsKey of Object.keys(packages)) {
    const ws = entry(wsKey);
    if (!ws || ws.link === true || (wsKey !== '' && isInstalled(wsKey))) continue;
    const workspace = clip(path.posix.join(lockfileDir, wsKey));
    const names = [ws.dependencies, ws.devDependencies].flatMap((deps) => (isObject(deps) ? Object.keys(deps) : []));
    for (const rawName of names) {
      const version = resolveVersion(wsKey, rawName);
      if (version === null) continue;
      const pkg = { name: clip(rawName), version: clip(version), workspace };
      const id = JSON.stringify([pkg.name, pkg.version, pkg.workspace]);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(pkg);
    }
  }
  // Code-unit order, so the result does not depend on the runner's locale.
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort((a, b) => cmp(a.workspace, b.workspace) || cmp(a.name, b.name) || cmp(a.version, b.version));
}

module.exports = { parsePackageLock };
