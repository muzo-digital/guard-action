'use strict';

const path = require('node:path');
const { finalizePackages } = require('./packages');

const DEP_SECTIONS = new Set(['dependencies', 'devDependencies']);
const SKIPPED_VERSION = /^(link|file|workspace):/;

// Splits a `key: value` line (indentation already removed) into key and raw
// value. Keys may be single-quoted ('' escapes a quote) or double-quoted.
// Returns null for lines that are not a mapping key.
function splitKey(rest) {
  const quote = rest[0];
  if (quote === "'" || quote === '"') {
    let key = '';
    let i = 1;
    for (; i < rest.length; i++) {
      const ch = rest[i];
      if (quote === "'" && ch === "'" && rest[i + 1] === "'") { key += "'"; i++; continue; }
      if (quote === '"' && ch === '\\' && i + 1 < rest.length) { key += rest[++i]; continue; }
      if (ch === quote) break;
      key += ch;
    }
    if (i >= rest.length || rest[i + 1] !== ':') return null;
    return { key, value: rest.slice(i + 2).trim() };
  }
  let idx = rest.indexOf(': ');
  if (idx === -1 && rest.endsWith(':')) idx = rest.length - 1;
  if (idx <= 0) return null;
  return { key: rest.slice(0, idx), value: rest.slice(idx + 1).trim() };
}

function unquote(value) {
  if (value.length >= 2 && value[0] === "'" && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (value.length >= 2 && value[0] === '"' && value.endsWith('"')) return value.slice(1, -1);
  return value;
}

// '15.5.28(react@19.2.0)' (v6/v9) and '13.5.6_react@18.2.0' (v5) -> bare
// version; local links, files and workspace references give null, and so does
// anything that is not a version number (aliases, git or tarball URLs).
function cleanVersion(raw) {
  const value = unquote(raw);
  if (SKIPPED_VERSION.test(value)) return null;
  const version = value.split(/[(_]/, 1)[0].trim();
  return /^\d/.test(version) ? version : null;
}

/**
 * Direct dependencies per importer from a pnpm-lock.yaml (v5, v6 and v9), with
 * the resolved version. Line-based: only the importers section (or the
 * top-level dependencies of a single-project v5/v6 lockfile) is read, so
 * packages/snapshots (transitive packages) are never reported.
 * `lockfileDir` is the lockfile's directory relative to the repo root ('' for
 * the root). Throws 'unparseable_lockfile' without a lockfileVersion line.
 */
function parsePnpmLock(text, lockfileDir) {
  const source = String(text).replace(/^\uFEFF/, '');
  if (!/^lockfileVersion:/m.test(source)) throw new Error('unparseable_lockfile');

  const stack = []; // { indent, key } of the enclosing mapping keys
  const out = [];
  for (const rawLine of source.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    const rest = line.trimStart();
    if (rest === '' || rest[0] === '#' || rest[0] === '-') continue;
    const parsed = splitKey(rest);
    if (!parsed) continue;
    const indent = line.length - rest.length;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ indent, key: parsed.key });

    const keys = stack.map((e) => e.key);
    let importer;
    let section;
    if (keys[0] === 'importers' && keys.length >= 4) [importer, section] = [keys[1], keys.slice(2)];
    else if (DEP_SECTIONS.has(keys[0])) [importer, section] = ['.', keys];
    else continue;
    if (!DEP_SECTIONS.has(section[0]) || parsed.value === '') continue;

    // v5: `name: version` inline; v6/v9: `name:` then a nested `version:` line.
    const isInline = section.length === 2;
    const isNested = section.length === 3 && section[2] === 'version';
    if (!isInline && !isNested) continue;
    const version = cleanVersion(parsed.value);
    if (version === null) continue;
    out.push({ name: section[1], version, workspace: path.posix.join(lockfileDir, importer) });
  }
  return finalizePackages(out);
}

module.exports = { parsePnpmLock };
