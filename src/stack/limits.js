'use strict';

const MAX_PACKAGES = 500; // per merged PR, across all lockfiles; more gives scanned: false
const MAX_LOCKFILE_BYTES = 5 * 1024 * 1024; // larger lockfiles are skipped
const MAX_NESTED_LOCKFILES = 5; // lockfiles outside the repo root; more gives scanned: false
const MAX_FIELD_CHARS = 200; // name, version and workspace are clipped to this

function clip(value) {
  return String(value).slice(0, MAX_FIELD_CHARS);
}

module.exports = { clip, MAX_PACKAGES, MAX_LOCKFILE_BYTES, MAX_NESTED_LOCKFILES };
