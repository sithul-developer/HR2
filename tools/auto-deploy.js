#!/usr/bin/env node
/**
 * auto-deploy.js  -  One-shot / watch / scheduled deployment for this project.
 *
 * Pipeline (only when src/ actually changed):
 *   1. optional project verification (tools/Verify-Project.ps1)
 *   2. optional mocked-service tests (tools/Perf-Test.js, OrgChart.Tests.js,
 *      StaffExport.Tests.js)
 *   3. clasp push --force
 *   4. clasp create-version "<description>"
 *   5. clasp update-deployment <deploymentId> -V <version>
 *
 * The deployment URL is preserved because the existing deployment is updated
 * in place. A SHA-256 of src/ is stored in .deploy-state.json, so scheduled
 * runs are no-ops when nothing changed.
 *
 * Usage:
 *   node tools/auto-deploy.js                  # watch src/ and deploy on change
 *   node tools/auto-deploy.js --once           # deploy now, exit
 *   node tools/auto-deploy.js --once --force   # deploy even if unchanged
 *   node tools/auto-deploy.js --once --tests   # run the test suite first
 *   node tools/auto-deploy.js --once --no-verify
 *
 * Requires `npx clasp login` once. No secrets are stored here: clasp reads
 * ~/.clasprc.json. The deployment ID in tools/deploy.config.json is public
 * (it is part of the /exec URL).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

// clasp 3.x compares fs/promises.realpath(contentDir) with path.resolve() as
// strings. On Windows fs/promises.realpath canonicalises the drive letter to
// uppercase (D:), while a cwd of "d:\..." makes path.resolve() lowercase, so
// clasp reports a bogus "Content directory is a symlink" error. realpathSync
// .native returns the same canonical form as fs/promises.realpath.
const ROOT = fs.realpathSync.native
  ? fs.realpathSync.native(path.resolve(__dirname, '..'))
  : fs.realpathSync(path.resolve(__dirname, '..'));
const SRC = path.join(ROOT, 'src');
const CONFIG_PATH = path.join(__dirname, 'deploy.config.json');
const STATE_PATH = path.join(ROOT, '.deploy-state.json');
const LOG_PATH = path.join(ROOT, '.deploy.log');
const CLASP = path.join(ROOT, 'node_modules', '@google', 'clasp', 'build', 'src', 'index.js');
const VERIFY_SCRIPT = path.join(__dirname, 'Verify-Project.ps1');
const TEST_SCRIPT = path.join(__dirname, 'Perf-Test.js');
const ORG_TEST_SCRIPT = path.join(__dirname, 'OrgChart.Tests.js');
const STAFF_EXPORT_TEST_SCRIPT = path.join(__dirname, 'StaffExport.Tests.js');
const RUN_URL = 'https://script.google.com/macros/s/';

const args = process.argv.slice(2);
const has = flag => args.indexOf(flag) >= 0;
const ONCE = has('--once');
const FORCE = has('--force');
const NO_VERIFY = has('--no-verify');

/** Appends a timestamped line to the console and .deploy.log. */
function log(message) {
  const line = '[' + new Date().toISOString() + '] ' + message;
  console.log(line);
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch (e) {}
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function must(condition, message) {
  if (!condition) throw new Error(message);
}

/** Local (not UTC) timestamp for the version description. */
function localStamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) +
    ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());
}

const config = readJson(CONFIG_PATH, null);
if (!config) throw new Error('Missing tools/deploy.config.json');
if (!config.deploymentId) throw new Error('deploymentId is missing in tools/deploy.config.json');
if (!fs.existsSync(CLASP)) throw new Error('clasp is not installed. Run: npm install');
if (!fs.existsSync(path.join(ROOT, '.clasp.json'))) throw new Error('Missing .clasp.json in the project root');
const TESTS = has('--tests') || config.tests === true;
const VERIFY = !NO_VERIFY && config.verify !== false;

/* ------------------------------------------------------------------ *
 * Source hashing (detects real changes, so scheduled runs are no-ops)
 * ------------------------------------------------------------------ */

function collectFiles(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (entry.isFile()) out.push(full);
  });
  return out;
}

/** @return {string} SHA-256 over every file under src/ (path + bytes). */
function sourceHash() {
  const files = collectFiles(SRC, []).sort();
  const hash = crypto.createHash('sha256');
  files.forEach(function (file) {
    hash.update(path.relative(ROOT, file).replace(/\\/g, '/'));
    hash.update('\u0000');
    hash.update(fs.readFileSync(file));
    hash.update('\u0000');
  });
  return hash.digest('hex');
}

/* ------------------------------------------------------------------ *
 * Commands
 * ------------------------------------------------------------------ */

function runClasp(claspArgs, label) {
  const result = spawnSync(process.execPath, [CLASP].concat(claspArgs, ['--json']), {
    cwd: ROOT,
    encoding: 'utf8'
  });
  if (result.error) throw new Error(label + ': ' + result.error.message);
  const output = String(result.stdout || '') + String(result.stderr || '');
  if (result.status !== 0) throw new Error(label + ' failed:\n' + output.trim());

  // clasp may print ANSI spinner fragments on stderr; keep only the JSON body.
  const clean = output.replace(/\u001b\[[0-9;]*m/g, '').trim();
  const objectAt = clean.indexOf('{');
  const arrayAt = clean.indexOf('[');
  const start = (objectAt >= 0 && arrayAt >= 0) ? Math.min(objectAt, arrayAt)
    : Math.max(objectAt, arrayAt);
  try {
    return JSON.parse(start >= 0 ? clean.slice(start) : clean);
  } catch (e) {
    throw new Error(label + ' returned unreadable JSON:\n' + clean);
  }
}

function runVisible(command, commandArgs, label) {
  log('Running ' + label + '...');
  const result = spawnSync(command, commandArgs, { cwd: ROOT, stdio: 'inherit' });
  if (result.error) throw new Error(label + ': ' + result.error.message);
  if (result.status !== 0) throw new Error(label + ' failed (exit ' + result.status + ').');
}

function verifyProject() {
  if (!VERIFY) { log('Verification skipped.'); return; }
  if (process.platform !== 'win32') {
    log('Verification skipped (Verify-Project.ps1 is Windows PowerShell).');
    return;
  }
  runVisible('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VERIFY_SCRIPT],
    'project verification');
}

function verifyTests() {
  if (!TESTS) return;
  runVisible(process.execPath, [TEST_SCRIPT], 'performance tests');
  runVisible(process.execPath, [ORG_TEST_SCRIPT], 'org chart matcher tests');
  runVisible(process.execPath, [STAFF_EXPORT_TEST_SCRIPT], 'staff export tests');
}

/**
 * Pushes, versions and updates the deployment in place.
 * @param {boolean} force Deploy even when the source hash is unchanged.
 * @return {boolean|string} The deployed source hash, or false when skipped.
 */
function deploy(force) {
  const hash = sourceHash();
  const state = readJson(STATE_PATH, {});
  if (!force && state.hash === hash) {
    log('No source changes since version ' + (state.version || '?') + ' - nothing to deploy.');
    return false;
  }

  verifyProject();
  verifyTests();

  const push = runClasp(['push', '--force'], 'clasp push');
  log('Pushed ' + (Array.isArray(push) ? push.length : '?') + ' file(s).');

  const description = (config.descriptionPrefix || 'Auto deploy') + ' ' + localStamp();
  const version = runClasp(['create-version', description], 'clasp create-version');
  const versionNumber = Number(version && version.versionNumber);
  must(versionNumber > 0, 'Could not read the new version number.');

  runClasp(
    ['update-deployment', config.deploymentId, '-V', String(versionNumber), '-d', description],
    'clasp update-deployment'
  );

  const url = RUN_URL + config.deploymentId + '/exec';
  writeJson(STATE_PATH, {
    hash: hash,
    version: versionNumber,
    deploymentId: config.deploymentId,
    url: url,
    at: new Date().toISOString()
  });
  log('Deployed version ' + versionNumber + ' -> ' + url);
  log('Description: ' + description);
  return hash;
}

/* ------------------------------------------------------------------ *
 * Entry points
 * ------------------------------------------------------------------ */

if (ONCE) {
  try {
    deploy(FORCE);
    process.exit(0);
  } catch (error) {
    log('ERROR: ' + error.message);
    process.exit(1);
  }
}

/* ---------- watch mode ---------- */
const pollMs = Math.max(750, Number(config.pollMs) || 1500);
const debounceMs = Math.max(0, Number(config.debounceMs) || 2500);
let lastHash = sourceHash();
let pendingAt = 0;
let running = false;
let queued = false;

log('Watching ' + SRC + ' (poll ' + pollMs + ' ms, debounce ' + debounceMs + ' ms). Ctrl+C stops.');
if (config.deployOnStart !== false) {
  try {
    const initial = deploy(FORCE);
    // Track the hash that was actually deployed. Files edited while the push
    // was in flight are therefore detected (and deployed) on the next tick.
    lastHash = initial || sourceHash();
  } catch (error) {
    log('ERROR: ' + error.message);
  }
}

const timer = setInterval(function () {
  const hash = sourceHash();
  if (hash !== lastHash) {
    lastHash = hash;
    pendingAt = Date.now() + debounceMs;
    log('Change detected; deployment scheduled.');
  }
  if (!pendingAt || Date.now() < pendingAt) return;
  if (running) { queued = true; return; }
  pendingAt = 0;
  running = true;
  let deployedHash = null;
  try {
    deployedHash = deploy(FORCE);
  } catch (error) {
    log('ERROR: ' + error.message + ' - still watching.');
  } finally {
    running = false;
    if (queued) { queued = false; pendingAt = Date.now() + debounceMs; }
    lastHash = deployedHash || sourceHash();
  }
}, pollMs);

process.on('SIGINT', function () {
  clearInterval(timer);
  log('Auto-deploy stopped.');
  process.exit(0);
});
