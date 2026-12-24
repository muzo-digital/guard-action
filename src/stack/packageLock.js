'use strict';

const path = require('node:path');
const { finalizePackages } = require('./packages');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInstalled = (key) => key.startsWith('node_modules/') || key.includes('/node_modules/');

/**
 * Direct dependencies per workspace from a package-lock.json (v2/v3), with the
 * version npm actually installed. Transitive packages and npm aliases are not
 * reported.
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
      // npm alias ("next": "npm:@acme/next-fork@99.0.0"): the version belongs to another package.
      else if (typeof found.name === 'string' && found.name !== name) return null;
      return found && typeof found.version === 'string' ? found.version : null;
    }
    return null;
  };

  const out = [];
  for (const wsKey of Object.keys(packages)) {
    const ws = entry(wsKey);
    if (!ws || ws.link === true || (wsKey !== '' && isInstalled(wsKey))) continue;
    const workspace = path.posix.join(lockfileDir, wsKey);
    const names = [ws.dependencies, ws.devDependencies].flatMap((deps) => (isObject(deps) ? Object.keys(deps) : []));
    for (const name of names) {
      const version = resolveVersion(wsKey, name);
      if (version !== null) out.push({ name, version, workspace });
    }
  }
  return finalizePackages(out);
}

module.exports = { parsePackageLock };
