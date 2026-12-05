#!/usr/bin/env node
/**
 * WebApp-Access.js  -  Inspect or set a web app deployment's access mode.
 *
 * `clasp update-deployment` only changes the version/description: it does not
 * send entryPointConfig, so an existing deployment keeps its old "Who has
 * access" setting even when appsscript.json says ANYONE. This helper calls the
 * Apps Script API with the same credentials clasp stored in ~/.clasprc.json.
 *
 * Usage:
 *   node tools/WebApp-Access.js inspect <deploymentId>
 *   node tools/WebApp-Access.js set <deploymentId> <versionNumber> [access] [executeAs] [description]
 *
 * access:      ANYONE | ANYONE_ANONYMOUS | DOMAIN | MYSELF
 * executeAs:   USER_DEPLOYING | USER_ACCESSING
 *
 * Examples:
 *   node tools/WebApp-Access.js inspect AKfycb...
 *   node tools/WebApp-Access.js set AKfycb... 50 ANYONE USER_DEPLOYING "HR performance release"
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { google } = require('googleapis');
const { GoogleAuth } = require('google-auth-library');

const ROOT = path.resolve(__dirname, '..');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadCredentials() {
  const file = path.join(os.homedir(), '.clasprc.json');
  if (!fs.existsSync(file)) throw new Error('No clasp credentials. Run: npx clasp login');
  const raw = readJson(file);
  const tokens = raw.tokens || {};
  const keys = Object.keys(tokens);
  if (!keys.length) throw new Error('No clasp tokens in ' + file);
  // clasp stores one entry per --user key; "default" is the normal one.
  const key = tokens.default ? 'default' : keys[0];
  return tokens[key];
}

async function main() {
  const mode = process.argv[2] || 'inspect';
  const deploymentId = process.argv[3];
  if (!deploymentId) throw new Error('Missing deploymentId.');

  const clasp = readJson(path.join(ROOT, '.clasp.json'));
  const scriptId = clasp.scriptId;
  if (!scriptId) throw new Error('.clasp.json has no scriptId.');

  const credentials = loadCredentials();
  const auth = new GoogleAuth().fromJSON(credentials);
  auth.setCredentials(credentials);
  const script = google.script({ version: 'v1', auth });

  if (mode === 'inspect') {
    const res = await script.projects.deployments.get({ scriptId, deploymentId });
    console.log(JSON.stringify(res.data, null, 2));
    return;
  }

  if (mode === 'set') {
    const versionNumber = Number(process.argv[4]);
    const access = process.argv[5] || 'ANYONE';
    const executeAs = process.argv[6] || 'USER_DEPLOYING';
    const description = process.argv[7] || '';
    if (!versionNumber) throw new Error('Missing or invalid versionNumber.');
    const res = await script.projects.deployments.update({
      scriptId,
      deploymentId,
      requestBody: {
        deploymentConfig: {
          scriptId,
          versionNumber,
          manifestFileName: 'appsscript',
          description,
          entryPointConfig: {
            entryPointType: 'WEB_APP',
            webApp: { executeAs, access }
          }
        }
      }
    });
    console.log(JSON.stringify(res.data, null, 2));
    return;
  }

  throw new Error('Unknown mode: ' + mode + ' (use inspect or set)');
}

main().catch(function (error) {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
