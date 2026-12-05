#!/usr/bin/env node
/**
 * tools/push-github.js - Publish this project to GitHub without git.exe.
 *
 * This machine has no `git`, no GitHub CLI and no admin rights, so the push is
 * done straight through the GitHub REST API with Node's built-in https module:
 * blobs -> tree -> commit -> ref. Nothing to install, no global changes, and the
 * token is never written to disk (it is not stored in .git/config either).
 *
 * Usage (PowerShell):
 *   $env:GITHUB_TOKEN = '<fine-grained PAT: Contents = Read and write>'
 *   node tools/push-github.js
 *
 * Read-only dry run (no token needed):
 *   node tools/push-github.js --check
 *
 * Environment:
 *   GITHUB_REPO     default https://github.com/sithul-developer/HR2.git
 *   GIT_BRANCH      default the repository default branch (main)
 *   COMMIT_MESSAGE  default 'Update from the HR Staff Profile workspace'
 *   GIT_AUTHOR_NAME / GIT_AUTHOR_EMAIL
 *
 * The SKIP lists below mirror .gitignore (node_modules, *.log, .clasprc.json,
 * package-lock.json, .deploy-state.json, preview/, OS noise) so nothing private
 * or generated is published. Keep them in step when .gitignore changes.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const REPO_URL = process.env.GITHUB_REPO || 'https://github.com/sithul-developer/HR2.git';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const MESSAGE = process.env.COMMIT_MESSAGE || 'Update from the HR Staff Profile workspace';
const AUTHOR = {
  name: process.env.GIT_AUTHOR_NAME || 'sithul-developer',
  email: process.env.GIT_AUTHOR_EMAIL || 'sithul-developer@users.noreply.github.com'
};
const CHECK_ONLY = process.argv.indexOf('--check') > -1;

/**
 * Parses owner/repo out of a GitHub clone URL.
 * @param {string} url Clone or browse URL.
 * @return {{owner: string, repo: string}}
 */
function parseRepo(url) {
  let text = String(url || '').trim();
  if (text.slice(-4).toLowerCase() === '.git') text = text.slice(0, -4);
  while (text.charAt(text.length - 1) === '/') text = text.slice(0, -1);
  const marker = 'github.com/';
  const at = text.toLowerCase().lastIndexOf(marker);
  if (at === -1) throw new Error('GITHUB_REPO is not a GitHub URL: ' + url);
  const parts = text.slice(at + marker.length).split('/');
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    throw new Error('GITHUB_REPO must look like https://github.com/<owner>/<repo>.git');
  }
  return { owner: parts[0], repo: parts[1] };
}

const coords = parseRepo(REPO_URL);
const owner = coords.owner;
const repo = coords.repo;

/**
 * One HTTPS request to api.github.com, JSON in / JSON out.
 * @param {string} method HTTP verb.
 * @param {string} endpoint Path under https://api.github.com.
 * @param {Object=} body Request payload.
 * @return {Promise<{status: number, data: *}>} Status + parsed body (null when empty).
 */
function api(method, endpoint, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {
      'User-Agent': 'hr-profile-publisher',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = payload.length;
    }
    const req = https.request({
      method: method,
      hostname: 'api.github.com',
      path: endpoint,
      headers: headers,
      timeout: 60000
    }, function (res) {
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = { message: text }; }
        resolve({ status: res.statusCode, data: data });
      });
    });
    req.on('timeout', function () { req.destroy(new Error('GitHub API request timed out')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Same as api() but throws a readable error unless the status is expected.
 * @param {string} method HTTP verb.
 * @param {string} endpoint API path.
 * @param {Object=} body Payload.
 * @param {number[]=} ok Accepted status codes (default 200/201).
 * @return {Promise<*>} Parsed body.
 */
async function apiOrThrow(method, endpoint, body, ok) {
  const expected = ok || [200, 201];
  const res = await api(method, endpoint, body);
  if (expected.indexOf(res.status) === -1) {
    const message = (res.data && (res.data.message || res.data.error)) || ('HTTP ' + res.status);
    const error = new Error(method + ' ' + endpoint + ' -> ' + res.status + ': ' + message);
    error.status = res.status;
    throw error;
  }
  return res.data;
}

/* ---------- files that git would publish ---------- */

/* Mirrors .gitignore - keep these lists in step when it changes. */
const SKIP_DIRS = ['.git', 'node_modules', 'preview'];
const SKIP_FILES = ['package-lock.json', '.clasprc.json', '.deploy-state.json',
  '.DS_Store', 'Thumbs.db', 'desktop.ini', 'clasp-answers.txt'];
const SKIP_EXT = ['.log', '.out', '.err'];
const KEEP_FILES = ['.vscode/settings.json', '.vscode/extensions.json'];

/**
 * @param {string} relPath POSIX path relative to the repo root.
 * @return {boolean} True when git would track the path.
 */
function shouldPublish(relPath) {
  if (KEEP_FILES.indexOf(relPath) > -1) return true;
  const parts = relPath.split('/');
  for (let i = 0; i < parts.length; i++) {
    if (SKIP_DIRS.indexOf(parts[i]) > -1) return false;
  }
  if (parts[0] === '.vscode') return false;          // only KEEP_FILES survive
  const name = parts[parts.length - 1];
  if (SKIP_FILES.indexOf(name) > -1) return false;
  const dot = name.lastIndexOf('.');
  if (dot > 0 && SKIP_EXT.indexOf(name.slice(dot).toLowerCase()) > -1) return false;
  return true;
}

/**
 * Every publishable file with its git blob SHA.
 * @return {Array<{path: string, sha: string, size: number, bytes: Buffer}>}
 */
function collectFiles() {
  const files = [];

  (function walk(rel) {
    const abs = rel ? path.join(ROOT, rel) : ROOT;
    fs.readdirSync(abs, { withFileTypes: true }).forEach(function (entry) {
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.indexOf(entry.name) > -1) return;
        walk(childRel);
        return;
      }
      if (!entry.isFile()) return;
      if (!shouldPublish(childRel)) return;
      const bytes = fs.readFileSync(path.join(abs, entry.name));
      // A git blob id is sha1("blob <byteLength>\u0000" + content).
      const sha = crypto.createHash('sha1')
        .update('blob ' + bytes.length + '\u0000')
        .update(bytes)
        .digest('hex');
      files.push({ path: childRel, sha: sha, size: bytes.length, bytes: bytes });
    });
  })('');

  return files.sort(function (a, b) {
    return a.path < b.path ? -1 : (a.path > b.path ? 1 : 0);
  });
}

/* ---------- push ---------- */

/** @return {Promise<Object>} Repository metadata (default branch, visibility). */
async function getRepo() {
  return apiOrThrow('GET', '/repos/' + owner + '/' + repo, undefined, [200]);
}

/**
 * Tip commit of a branch, or null when the branch does not exist yet.
 * @param {string} branch Branch name.
 * @return {Promise<{sha: string, tree: string}|null>}
 */
async function getBranchTip(branch) {
  const ref = await api('GET',
    '/repos/' + owner + '/' + repo + '/git/ref/heads/' + encodeURIComponent(branch));
  if (ref.status === 404 || ref.status === 409) return null;
  if (ref.status !== 200) {
    throw new Error('GET ref heads/' + branch + ' -> ' + ref.status + ': ' +
      ((ref.data && ref.data.message) || ''));
  }
  const sha = ref.data.object.sha;
  const commit = await apiOrThrow('GET',
    '/repos/' + owner + '/' + repo + '/git/commits/' + sha, undefined, [200]);
  return { sha: sha, tree: commit.tree.sha };
}

/**
 * Flat path -> blob sha map of a tree.
 * @param {string} treeSha Root tree.
 * @return {Promise<Object>} Map.
 */
async function readRemoteTree(treeSha) {
  const tree = await apiOrThrow('GET',
    '/repos/' + owner + '/' + repo + '/git/trees/' + treeSha + '?recursive=1', undefined, [200]);
  const map = {};
  (tree.tree || []).forEach(function (entry) {
    if (entry.type === 'blob') map[entry.path] = entry.sha;
  });
  return map;
}

/**
 * Creates blobs (6 at a time), the tree, the commit and the branch ref.
 * @param {Array} files Publishable files.
 * @param {Object|null} tip Current branch tip.
 * @param {string} branch Branch to write.
 * @return {Promise<{commit: string, created: number, updated: number, removed: number}>}
 */
async function publish(files, tip, branch) {
  const remote = tip ? await readRemoteTree(tip.tree) : {};
  const created = files.filter(function (f) { return !remote[f.path]; }).length;
  const updated = files.filter(function (f) {
    return remote[f.path] && remote[f.path] !== f.sha;
  }).length;
  const removedPaths = Object.keys(remote).filter(function (p) {
    return !files.some(function (f) { return f.path === p; });
  });
  const removed = removedPaths.length;

  if (!created && !updated && !removed) {
    return { commit: tip ? tip.sha : '', created: 0, updated: 0, removed: 0 };
  }

  // Blobs are content-addressed, so unchanged files reuse the remote sha.
  const entries = [];
  const queue = files.slice();
  const workers = [];
  for (let w = 0; w < 6; w++) {
    workers.push((async function () {
      while (queue.length) {
        const file = queue.shift();
        let sha = file.sha;
        if (remote[file.path] !== file.sha) {
          const blob = await apiOrThrow('POST',
            '/repos/' + owner + '/' + repo + '/git/blobs',
            { content: file.bytes.toString('base64'), encoding: 'base64' }, [201]);
          sha = blob.sha;
        }
        entries.push({ path: file.path, mode: '100644', type: 'blob', sha: sha });
      }
    })());
  }
  await Promise.all(workers);

  // A tree entry with sha=null deletes that path from the base tree, so files
  // removed locally disappear on GitHub too.
  removedPaths.forEach(function (p) {
    entries.push({ path: p, mode: '100644', type: 'blob', sha: null });
  });

  const treeBody = { tree: entries };
  if (tip) treeBody.base_tree = tip.tree;
  const tree = await apiOrThrow('POST',
    '/repos/' + owner + '/' + repo + '/git/trees', treeBody, [201]);

  const commit = await apiOrThrow('POST',
    '/repos/' + owner + '/' + repo + '/git/commits', {
      message: MESSAGE + '\n\nPublished by tools/push-github.js',
      tree: tree.sha,
      parents: tip ? [tip.sha] : [],
      author: AUTHOR,
      committer: AUTHOR
    }, [201]);

  if (tip) {
    await apiOrThrow('PATCH',
      '/repos/' + owner + '/' + repo + '/git/refs/heads/' + encodeURIComponent(branch),
      { sha: commit.sha, force: false }, [200]);
  } else {
    await apiOrThrow('POST', '/repos/' + owner + '/' + repo + '/git/refs',
      { ref: 'refs/heads/' + branch, sha: commit.sha }, [201]);
  }

  return { commit: commit.sha, created: created, updated: updated, removed: removed };
}

/* ---------- entry point ---------- */

(async function main() {
  const files = collectFiles();
  const totalBytes = files.reduce(function (sum, f) { return sum + f.size; }, 0);

  console.log('Repository : ' + owner + '/' + repo + '  (' + REPO_URL + ')');
  console.log('Files      : ' + files.length + ' (' + (totalBytes / 1024).toFixed(1) +
    ' KB, .gitignore rules applied)');

  if (process.argv.indexOf('--list') > -1) {
    files.forEach(function (f) { console.log('  ' + f.path + '  (' + f.size + ' B)'); });
    return;
  }

  // --export <dir> writes the same file set to a folder, for a browser upload.
  const exportAt = process.argv.indexOf('--export');
  if (exportAt > -1) {
    const target = process.argv[exportAt + 1];
    if (!target) throw new Error('Usage: node tools/push-github.js --export <folder>');
    let copied = 0;
    files.forEach(function (f) {
      const dest = path.join(target, f.path.split('/').join(path.sep));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.bytes);
      copied++;
    });
    console.log('Exported ' + copied + ' file(s) to ' + path.resolve(target));
    return;
  }

  const info = await getRepo();
  const branch = process.env.GIT_BRANCH || info.default_branch || 'main';
  console.log('Branch     : ' + branch + (info.private ? '  (private)' : '  (public)'));

  let tip = await getBranchTip(branch);
  console.log('Remote tip : ' + (tip ? tip.sha.slice(0, 8) : '(empty repository)'));

  if (CHECK_ONLY || !TOKEN) {
    if (tip) {
      const remote = await readRemoteTree(tip.tree);
      const changed = files.filter(function (f) { return remote[f.path] !== f.sha; }).length;
      const gone = Object.keys(remote).filter(function (p) {
        return !files.some(function (f) { return f.path === p; });
      }).length;
      console.log('Pending    : ' + changed + ' file(s) differ from GitHub, ' +
        gone + ' to delete.');
    } else {
      console.log('Pending    : ' + files.length + ' file(s) would be created.');
    }
    if (CHECK_ONLY) return;
    console.log('\nNothing was pushed: GITHUB_TOKEN is not set in this process.');
    console.log('Create a fine-grained token (Repository access: ' + owner + '/' + repo +
      ', Contents: Read and write) and run:');
    console.log("  $env:GITHUB_TOKEN = '<token>'");
    console.log('  node tools/push-github.js');
    process.exit(2);
  }

  if (!tip) {
    // GitHub refuses blob/tree writes while a repository has no commit at all
    // ("Git Repository is empty", 409), so the first commit is created through
    // the contents API - the same effect as `echo "# HR2" >> README.md`, except
    // the real README replaces that placeholder in the commit below.
    console.log('Seed       : empty repository - creating the first commit');
    await apiOrThrow('PUT', '/repos/' + owner + '/' + repo + '/contents/README.md', {
      message: 'Initialise repository',
      content: Buffer.from('# ' + repo + '\n').toString('base64'),
      branch: branch
    }, [200, 201]);
    tip = await getBranchTip(branch);
    if (!tip) throw new Error('Could not create the initial branch ' + branch);
    console.log('Seeded tip : ' + tip.sha.slice(0, 8));
  }

  const result = await publish(files, tip, branch);
  if (!result.commit) {
    console.log('\nNothing to publish - GitHub already has this exact content.');
    return;
  }
  console.log('\nPushed commit ' + result.commit.slice(0, 8) + ': ' +
    result.created + ' created, ' + result.updated + ' updated, ' +
    result.removed + ' removed.');
  console.log('Open: https://github.com/' + owner + '/' + repo);
})().catch(function (err) {
  console.error('ERROR: ' + (err && err.message ? err.message : err));
  if (err && err.status === 401) {
    console.error('The token was rejected (401). Check that it is valid and not expired.');
  } else if (err && err.status === 403) {
    console.error('Permission denied (403). The token needs Contents: Read and write on this repository.');
  } else if (err && err.status === 404) {
    console.error('Not found (404). Check the repository name and that the token can access it.');
  }
  process.exit(1);
});
