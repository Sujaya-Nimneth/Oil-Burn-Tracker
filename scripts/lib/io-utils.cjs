'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Read and parse JSON strictly. Only falls back to `defaultValue` on ENOENT
 * when `allowMissing` is true; throws on EISDIR, permission errors, invalid
 * JSON, or failing shape validation so corrupt inputs never turn into empty defaults.
 */
function readJsonStrict(
  filePath,
  { allowMissing = false, defaultValue = null, assertShape = null } = {}
) {
  let raw;
  try {
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      const err = new Error(
        `EISDIR: illegal operation on a directory, read '${filePath}'`
      );
      err.code = 'EISDIR';
      throw err;
    }
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    if (err && err.code === 'ENOENT' && allowMissing) {
      return defaultValue;
    }
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (typeof assertShape === 'function') {
    const result = assertShape(parsed);
    if (result === false) {
      throw new Error(`Unexpected JSON structure in ${filePath}`);
    }
  }

  return parsed;
}

/**
 * Ensure the target path is writable (not an existing directory) and write
 * serialized JSON to a sibling staging file, re-parsing it before returning.
 */
function stageJson(
  targetPath,
  data,
  { indent = 2, trailingNewline = true } = {}
) {
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
    const err = new Error(
      `EISDIR: target output path is a directory: '${targetPath}'`
    );
    err.code = 'EISDIR';
    throw err;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const suffix = `.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${targetPath}${suffix}`;
  const serialized =
    JSON.stringify(data, null, indent) + (trailingNewline ? '\n' : '');

  try {
    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    JSON.parse(fs.readFileSync(tmpPath, 'utf-8'));
    return { targetPath, tmpPath };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure after staging failure
    }
    throw err;
  }
}

/**
 * Clean up any remaining staged temporary files.
 */
function cleanupStaged(stagedList) {
  for (const entry of stagedList) {
    if (!entry || !entry.tmpPath) continue;
    try {
      if (fs.existsSync(entry.tmpPath)) {
        fs.unlinkSync(entry.tmpPath);
      }
    } catch {
      // Ignore temporary cleanup failure
    }
  }
}

/**
 * Atomically commit a batch of staged files with backup/rollback protection so
 * either every file in the batch lands or previous files are restored intact.
 */
function commitStaged(stagedList) {
  const backups = [];
  try {
    for (const entry of stagedList) {
      if (
        fs.existsSync(entry.targetPath) &&
        fs.statSync(entry.targetPath).isDirectory()
      ) {
        const err = new Error(
          `EISDIR: target output path is a directory: '${entry.targetPath}'`
        );
        err.code = 'EISDIR';
        throw err;
      }

      let backupPath = null;
      if (fs.existsSync(entry.targetPath)) {
        backupPath = `${entry.targetPath}.bak.${process.pid}`;
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
        fs.renameSync(entry.targetPath, backupPath);
      }
      backups.push({ targetPath: entry.targetPath, backupPath });
      fs.renameSync(entry.tmpPath, entry.targetPath);
    }

    for (const b of backups) {
      if (b.backupPath && fs.existsSync(b.backupPath)) {
        fs.unlinkSync(b.backupPath);
      }
    }
  } catch (err) {
    for (let i = backups.length - 1; i >= 0; i--) {
      const b = backups[i];
      try {
        if (b.backupPath && fs.existsSync(b.backupPath)) {
          if (fs.existsSync(b.targetPath)) fs.unlinkSync(b.targetPath);
          fs.renameSync(b.backupPath, b.targetPath);
        }
      } catch {
        // Best-effort rollback
      }
    }
    cleanupStaged(stagedList);
    throw err;
  }
}

module.exports = {
  readJsonStrict,
  stageJson,
  cleanupStaged,
  commitStaged
};
