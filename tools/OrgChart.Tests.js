#!/usr/bin/env node
/**
 * OrgChart.Tests.js  -  dependency-free tests for the Org Chart supervisor matcher.
 *
 * Loads the real src/OrgChart.gs into a Node VM (the same functions Apps Script
 * runs) and checks:
 *
 *   - the lookup tiers: Staff ID, employee code, exact name, position title,
 *     unique name prefix
 *   - Acting / Interim position aliases in both directions
 *   - one extra / missing word titles ("Retail Oil ..." vs "Retail ...") and the
 *     rank-word guard (Assistant / Deputy / Head ...)
 *   - same-station, then shift / department narrowing; a tie stays unmatched
 *   - the data-quality diagnostics: ambiguous vs outside scope vs unknown,
 *     affected rows and "likely match" suggestions
 *   - head-office (QH) managers above a station-scoped chart, an HQ chain,
 *     configured all-station titles resolving to HQ holders first, a station
 *     filter that keeps the all-station manager above the filtered station, an
 *     all-station holder based at a regular station, plural / abbreviated title
 *     spellings, and a vacant all-station role being reported as such
 *   - supervisor loops: a self-reference and a two-person loop are cut, reported
 *     with the exact record, its peer and its Supervisor value
 *
 * Usage:  node tools/OrgChart.Tests.js      (or: npm run test:orgchart)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'src', 'OrgChart.gs');

const context = vm.createContext({ console: console });
vm.runInContext(
  // Config.gs supplies SHEETS and the ORG_* keys/defaults OrgChart.gs reads.
  fs.readFileSync(path.join(ROOT, 'src', 'Config.gs'), 'utf8') + '\n' +
  fs.readFileSync(SOURCE, 'utf8') + `
let SHEET_ROWS_ = [];
let SCOPE_ = '';
let MAP_ = {};
let CONFIG_ = {};
let ALLOWED_ = function () { return true; };
readAllRows_ = function () { return SHEET_ROWS_; };
currentStationScope_ = function () { return SCOPE_; };
orgSupervisorMap_ = function () { return MAP_; };
getConfigValue_ = function (key) {
  return Object.prototype.hasOwnProperty.call(CONFIG_, key) ? CONFIG_[key] : null;
};
findRowByPrimaryKey_ = function (sheet, key, value) {
  const rows = SHEET_ROWS_ || [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][key]) === String(value)) return rows[i];
  }
  return null;
};
stationAllowed_ = function (station) { return ALLOWED_(station); };
assertStation_ = function (station, what) {
  if (!stationAllowed_(station)) {
    throw new Error('Permission denied: ' + (what || 'record') + ' belongs to another station (' +
      (station || '-') + ').');
  }
};
globalThis.TEST = {
  orgRecord_: orgRecord_, orgIndexRecords_: orgIndexRecords_,
  orgResolveManagerIds_: orgResolveManagerIds_, orgFindSupervisor_: orgFindSupervisor_,
  orgExplainUnmatched_: orgExplainUnmatched_, orgSupervisorExists_: orgSupervisorExists_,
  orgUnmatchedDetails_: orgUnmatchedDetails_, orgSuggestStaff_: orgSuggestStaff_,
  orgNormLabel_: orgNormLabel_, orgLabelKeys_: orgLabelKeys_,
  orgSimilarPositionCandidates_: orgSimilarPositionCandidates_,
  orgTitlesSimilar_: orgTitlesSimilar_, orgChartData_: orgChartData_,
  orgHqStations_: orgHqStations_, orgAllStationPositions_: orgAllStationPositions_,
  orgIsHqStation_: orgIsHqStation_, orgPositionOverseesAll_: orgPositionOverseesAll_,
  orgCleanList_: orgCleanList_, orgLinkTarget_: orgLinkTarget_,
  orgAddHqManagers_: orgAddHqManagers_,
  setSheetData: function (rows, scope, map) {
    SHEET_ROWS_ = rows || [];
    SCOPE_ = scope || '';
    MAP_ = map || {};
  },
  setConfig: function (map) { CONFIG_ = map || {}; },
  setStationAllowed: function (fn) { ALLOWED_ = fn || function () { return true; }; }
};
`,
  context,
  { filename: 'OrgChart.gs' }
);
const T = context.TEST;

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

/**
 * @param {Object} spec `{id, name, position, station, dept, shift, supervisor, code}`
 * @return {Object} Chart record as `orgRecord_` builds it from a sheet row.
 */
function staff(spec) {
  return T.orgRecord_({
    'Staff ID': spec.id,
    'Employee Code': spec.code || ('EMP-' + spec.id),
    'Full Name': spec.name,
    'Position': spec.position || '',
    'Department': spec.dept || 'Retail',
    'Station Name': spec.station || 'S1',
    'Shift': spec.shift || 'Day',
    'Supervisor': spec.supervisor || '',
    'Employment Status': 'Active',
    'Email Address': '',
    'Profile Photo URL': ''
  });
}

/**
 * @param {Array<Object>} specs Staff specs.
 * @return {{records: Array<Object>, index: Object, resolved: Object}} Matcher state.
 */
function chart(specs) {
  const records = specs.map(staff);
  const index = T.orgIndexRecords_(records);
  return { records: records, index: index, resolved: T.orgResolveManagerIds_(records, index, {}) };
}

function managerOf(built, staffId) {
  const id = built.resolved.links[staffId] || '';
  if (!id) return null;
  const hit = built.records.filter(function (rec) { return rec.staffId === id; })[0];
  return hit || null;
}

function sourceOf(built, staffId) {
  return built.resolved.sources[staffId] || '';
}

/* ------------------------------------------------------------------ *
 * Tiny test runner (same style as tools/Perf-Test.js)
 * ------------------------------------------------------------------ */

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name: name, ok: true });
    console.log('  ok   ' + name);
  } catch (e) {
    results.push({ name: name, ok: false, error: e });
    console.log('  FAIL ' + name);
    console.log('       ' + (e && e.message ? e.message : e));
  }
}
function check(condition, message) {
  if (!condition) throw new Error(message || 'assertion failed');
}
function eq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message || 'value mismatch') + ': expected ' + JSON.stringify(expected) +
      ', got ' + JSON.stringify(actual));
  }
}

/* ------------------------------------------------------------------ *
 * Lookup tiers
 * ------------------------------------------------------------------ */

console.log('\n[1] Lookup tiers');

test('Staff ID and employee code resolve', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Manager', position: 'Station Manager' },
    { id: 'STF-2', name: 'Ben Worker', supervisor: 'STF-1' },
    { id: 'STF-3', name: 'Cara Worker', supervisor: 'emp-STF-1' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'id');
  eq(managerOf(built, 'STF-3').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-3'), 'code');
});

test('exact name, case and spacing are tolerated', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Manager' },
    { id: 'STF-2', name: 'Ben Worker', supervisor: '  anna   MANAGER ' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'name');
});

test('a shortened name wins only when it is unique', function () {
  const unique = chart([
    { id: 'STF-1', name: 'Dara Sok' },
    { id: 'STF-2', name: 'Ben Worker', supervisor: 'Dara' }
  ]);
  eq(managerOf(unique, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(unique, 'STF-2'), 'prefix');

  const ambiguous = chart([
    { id: 'STF-1', name: 'Dara Sok' },
    { id: 'STF-2', name: 'Dara Meas' },
    { id: 'STF-3', name: 'Ben Worker', supervisor: 'Dara' }
  ]);
  eq(managerOf(ambiguous, 'STF-3'), null, 'ambiguous prefix must stay unmatched');
  eq(ambiguous.resolved.unmatched.join(','), 'Dara');
});

/* ------------------------------------------------------------------ *
 * Position titles
 * ------------------------------------------------------------------ */

console.log('\n[2] Position titles and Acting / Interim aliases');

test('a position title in the same station wins', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'position');
});

test('"Acting Station Manager" finds the substantive title holder', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Acting Station Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
});

test('"Station Manager" finds the person titled "Acting Station Manager"', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Acting', position: 'Acting Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'position-alias');
});

test('"Interim" behaves like "Acting"', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Interim', position: 'Interim Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'position-alias');
});

test('the exact acting title beats the substantive one', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Permanent', position: 'Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Bea Acting', position: 'Acting Station Manager', station: 'S1' },
    { id: 'STF-3', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Acting Station Manager' }
  ]);
  eq(managerOf(built, 'STF-3').staffId, 'STF-2');
  eq(sourceOf(built, 'STF-3'), 'position');
});

test('a title that is unique across stations still resolves', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S2' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
});

test('two holders in the same station are narrowed by shift, then department', function () {
  const shift = chart([
    { id: 'STF-1', name: 'Anna Day', position: 'Station Manager', station: 'S1', shift: 'Day' },
    { id: 'STF-2', name: 'Bea Night', position: 'Station Manager', station: 'S1', shift: 'Night' },
    { id: 'STF-3', name: 'Ben Worker', position: 'Cashier', station: 'S1', shift: 'Night', supervisor: 'Station Manager' }
  ]);
  eq(managerOf(shift, 'STF-3').staffId, 'STF-2');

  const department = chart([
    { id: 'STF-1', name: 'Anna Retail', position: 'Shift Leader', station: 'S1', shift: 'Day', dept: 'Retail' },
    { id: 'STF-2', name: 'Bea Finance', position: 'Shift Leader', station: 'S1', shift: 'Day', dept: 'Finance' },
    { id: 'STF-3', name: 'Ben Worker', position: 'Cashier', station: 'S1', shift: 'Day', dept: 'Finance', supervisor: 'Shift Leader' }
  ]);
  eq(managerOf(department, 'STF-3').staffId, 'STF-2');
});

test('a real tie inside the station stays unmatched instead of guessing', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna One', position: 'Station Manager', station: 'S1', shift: 'Day', dept: 'Retail' },
    { id: 'STF-2', name: 'Bea Two', position: 'Station Manager', station: 'S1', shift: 'Day', dept: 'Retail' },
    { id: 'STF-3', name: 'Ben Worker', position: 'Cashier', station: 'S1', shift: 'Day', dept: 'Retail', supervisor: 'Acting Station Manager' }
  ]);
  eq(managerOf(built, 'STF-3'), null);
  eq(built.resolved.unmatched.join(','), 'Acting Station Manager');
});

/* ------------------------------------------------------------------ *
 * One extra / missing word
 * ------------------------------------------------------------------ */

console.log('\n[3] Titles that differ by one word');

test('"Retail Oil Business Operations Manager" finds "Retail Business Operations Manager"', function () {
  const built = chart([
    { id: 'STF-1', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'HQ' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'position-similar');
});

test('a missing word is tolerated too ("Retail Operations Manager")', function () {
  const built = chart([
    { id: 'STF-1', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'HQ' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Retail Operations Manager' }
  ]);
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'position-similar');
});

test('two similar titles and no local holder stay unmatched', function () {
  const built = chart([
    { id: 'STF-1', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'S2' },
    { id: 'STF-2', name: 'Rex Retail', position: 'Retail Business Operations Manager', station: 'S3' },
    { id: 'STF-3', name: 'Ben Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' }
  ]);
  eq(managerOf(built, 'STF-3'), null);
});

test('rank words block a similar-title match', function () {
  const assistant = chart([
    { id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Assistant Station Manager' }
  ]);
  eq(managerOf(assistant, 'STF-2'), null, 'Assistant must not inherit the Station Manager');

  const head = chart([
    { id: 'STF-1', name: 'Anna Head', position: 'Head Cashier', station: 'S1' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Cashier' }
  ]);
  eq(managerOf(head, 'STF-2'), null, 'Cashier must not inherit the Head Cashier');

  const guardedIndex = T.orgIndexRecords_([staff({ id: 'STF-9', name: 'X', position: 'Station Manager' })]);
  eq(T.orgSimilarPositionCandidates_('Assistant Station Manager', null, guardedIndex).length, 0,
    'guard token was not honoured');
});

test('single-word titles never use the similar-title tier', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna Cashier', position: 'Cashier', station: 'S2' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cleaner', station: 'S1', supervisor: 'Cashier' }
  ]);
  // The exact title still resolves (unchanged behaviour) ...
  eq(managerOf(built, 'STF-2').staffId, 'STF-1');
  eq(sourceOf(built, 'STF-2'), 'position');
  // ... but the one-word tier must never invent a match for short titles.
  eq(T.orgSimilarPositionCandidates_('Cashier', null, built.index).length, 0,
    'single-word titles must not use the similar-title tier');
});

test('a two-word substitution is not tolerated', function () {
  const built = chart([
    { id: 'STF-1', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'S2' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Retail Fuel Operations Manager' }
  ]);
  eq(managerOf(built, 'STF-2'), null);
});

/* ------------------------------------------------------------------ *
 * Diagnostics
 * ------------------------------------------------------------------ */

console.log('\n[4] Data-quality diagnostics');

test('ambiguous titles are explained with the candidate count', function () {
  const built = chart([
    { id: 'STF-1', name: 'Anna One', position: 'Station Manager', station: 'S1' },
    { id: 'STF-2', name: 'Bea Two', position: 'Station Manager', station: 'S1' },
    { id: 'STF-3', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Acting Station Manager' }
  ]);
  const why = T.orgExplainUnmatched_('Acting Station Manager', built.records[2], built.index);
  eq(why.reason, 'ambiguous');
  eq(why.field, 'position');
  eq(why.count, 2);
});

test('unknown values are reported as unknown', function () {
  const built = chart([
    { id: 'STF-1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Nobody At All' }
  ]);
  const why = T.orgExplainUnmatched_('Nobody At All', built.records[0], built.index);
  eq(why.reason, 'unknown');
});

test('a value found only outside the station scope is flagged, without naming it', function () {
  const scoped = chart([
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' }
  ]);
  const full = chart([
    { id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S2' },
    { id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' }
  ]);
  eq(T.orgSupervisorExists_('Station Manager', scoped.index), false);
  eq(T.orgSupervisorExists_('Station Manager', full.index), true);

  const details = T.orgUnmatchedDetails_(['Station Manager'], scoped.records, scoped.index, full.index);
  eq(details.length, 1);
  eq(details[0].reason, 'outOfScope');
  eq(details[0].outOfScope, true);
  eq(details[0].suggestions.length, 0);
  eq(details[0].rowCount, 1);
  eq(details[0].rows[0].name, 'Ben Worker');
});

test('details list the affected rows and suggest the closest titles', function () {
  const built = chart([
    { id: 'STF-1', name: 'Ben Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Area Operations Manager' },
    { id: 'STF-2', name: 'Bea Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Area Operations Manager' },
    { id: 'STF-3', name: 'Cara Coordinator', position: 'Area Operations Coordinator', station: 'S1' }
  ]);
  const details = T.orgUnmatchedDetails_(['Area Operations Manager'], built.records.slice(0, 2), built.index, null);
  eq(details.length, 1);
  eq(details[0].label, 'Area Operations Manager');
  eq(details[0].rowCount, 2);
  eq(details[0].rows.map(function (r) { return r.name; }).join(','), 'Ben Worker,Bea Worker');
  eq(details[0].reason, 'unknown');
  eq(details[0].suggestions.length, 1);
  eq(details[0].suggestions[0].staffId, 'STF-3');
  eq(details[0].suggestions[0].position, 'Area Operations Coordinator');
});

test('suggestions need two shared words and skip the record itself', function () {
  const built = chart([
    { id: 'STF-1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Cashier' },
    { id: 'STF-2', name: 'Cara Cleaner', position: 'Cleaner', station: 'S1' }
  ]);
  eq(T.orgSuggestStaff_('Cashier', built.records[0], built.index, 3).length, 0,
    'single-word / self matches must not be suggested');
});

test('normalisation keys stay stable', function () {
  eq(T.orgNormLabel_('Retail Business Operations Manager (HQ)'), 'retail business operations manager');
  const keys = T.orgLabelKeys_('Acting Station Manager', true);
  check(keys.indexOf('acting station manager') >= 0, 'exact key missing');
  check(keys.indexOf('station manager') >= 0, 'substantive key missing');
  eq(T.orgLabelKeys_('Station Manager', true).indexOf('acting station manager'), -1);
});

/* ------------------------------------------------------------------ *
 * Full payload wiring (getOrgChart -> orgChartData_)
 * ------------------------------------------------------------------ */

console.log('\n[5] Chart payload');

/**
 * @param {Object} spec Staff row spec (`active: false` builds "FALSE").
 * @return {Object} A `Staff Master Profile` sheet row.
 */
function sheetRow(spec) {
  return {
    'Staff ID': spec.id,
    'Employee Code': spec.code || ('EMP-' + spec.id),
    'Full Name': spec.name,
    'Position': spec.position || '',
    'Department': spec.dept || 'Retail',
    'Station Name': spec.station || 'S1',
    'Shift': spec.shift || 'Day',
    'Supervisor': spec.supervisor || '',
    'Active': spec.active === false ? 'FALSE' : 'TRUE',
    'Employment Status': spec.status || 'Active',
    'Email Address': '',
    'Profile Photo URL': ''
  };
}

test('a whole chart resolves both reported values without a warning', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S1' }),
    sheetRow({ id: 'STF-2', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'HQ' }),
    sheetRow({ id: 'STF-3', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Acting Station Manager' }),
    sheetRow({ id: 'STF-4', name: 'Bea Worker', position: 'Pump Attendant', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], '', {});
  const data = T.orgChartData_({});
  eq(data.stats.unlinked, 0);
  eq(data.stats.unmatched.length, 0);
  eq(data.stats.unmatchedDetails.length, 0);
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(byId['STF-3'].managerId, 'STF-1');
  eq(byId['STF-3'].managerSource, 'position');
  eq(byId['STF-4'].managerId, 'STF-2');
  eq(byId['STF-4'].managerSource, 'position-hq');
});

test('a scoped user gets an "outside your scope" hint instead of a name', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-1', name: 'Anna Manager', position: 'Station Manager', station: 'S2' }),
    sheetRow({ id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' })
  ], 'S1', {});
  const data = T.orgChartData_({});
  eq(data.stationScope, 'S1');
  eq(data.nodes.length, 1);
  eq(data.stats.unlinked, 1);
  eq(data.stats.unmatchedDetails.length, 1);
  eq(data.stats.unmatchedDetails[0].reason, 'outOfScope');
  eq(data.stats.unmatchedDetails[0].rowCount, 1);
  eq(data.stats.unmatchedDetails[0].rows[0].name, 'Ben Worker');
  eq(data.stats.unmatchedDetails[0].rows[0].stationName, 'S1');
});

test('a manual link overrides matching and is listed for removal', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-9', name: 'Cara Actual', position: 'Cashier', station: 'S1' }),
    sheetRow({ id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Acting Station Manager' })
  ], '', { 'acting station manager': 'STF-9' });
  const data = T.orgChartData_({});
  eq(data.stats.unlinked, 0);
  eq(data.stats.manual, 1);
  eq(data.manualLinks.length, 1);
  eq(data.manualLinks[0].label, 'Acting Station Manager');
  eq(data.manualLinks[0].staffId, 'STF-9');
  const ben = data.nodes.filter(function (node) { return node.staffId === 'STF-2'; })[0];
  eq(ben.managerId, 'STF-9');
  eq(ben.managerSource, 'manual');
});

test('inactive records are kept off the chart and explained as inactive', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-1', name: 'Anna Gone', position: 'Station Manager', station: 'S1', active: false }),
    sheetRow({ id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Station Manager' })
  ], '', {});
  const data = T.orgChartData_({});
  // The deactivated manager is not charted, and the supervisor value that names
  // her is explained as "inactive" instead of the vaguer "unknown", so HR knows
  // to reactivate the record or pick another manager.
  eq(data.nodes.length, 1);
  eq(data.nodes[0].staffId, 'STF-2');
  eq(data.stats.inactive, 1);
  eq(data.stats.unlinked, 1);
  eq(data.stats.unmatchedDetails[0].reason, 'inactive');
  eq(data.stats.unmatchedDetails[0].inactive, true);
});

test('a leaver status keeps the record off the chart without clearing Active', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-1', name: 'Anna Resigned', position: 'Station Manager', station: 'S1', status: 'Resigned' }),
    sheetRow({ id: 'STF-2', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Anna Resigned' })
  ], '', {});
  const data = T.orgChartData_({});
  // Employment Status Resigned / Terminated / Inactive keeps a record off the
  // chart even when its boolean Active cell was never cleared.
  eq(data.nodes.length, 1);
  eq(data.nodes[0].staffId, 'STF-2');
  eq(data.stats.inactive, 1);
  eq(data.stats.unlinked, 1);
  eq(data.stats.unmatchedDetails[0].reason, 'inactive');
});

/* ------------------------------------------------------------------ *
 * Head office and all-station positions
 * ------------------------------------------------------------------ */

console.log('\n[6] Head office (QH) and all-station positions');

test('HQ stations default to QH / HQ / Head Office and are configurable', function () {
  T.setConfig({});
  const defaults = T.orgHqStations_();
  check(defaults.indexOf('QH') >= 0 && defaults.indexOf('HQ') >= 0 &&
    defaults.indexOf('Head Office') >= 0, 'default HQ list is incomplete');
  eq(T.orgIsHqStation_('QH'), true);
  eq(T.orgIsHqStation_(' qh '), true);
  eq(T.orgIsHqStation_('S1'), false);
  check(T.orgAllStationPositions_().indexOf('Retail Oil Business Operations Manager') >= 0,
    'the shipped all-station default is missing');

  T.setConfig({ ORG_HQ_STATIONS: 'QH, Head Office; HQ' });
  const parsed = T.orgHqStations_();
  eq(parsed.length, 3, 'comma/semicolon list should give three entries');
  check(parsed.indexOf('QH') >= 0 && parsed.indexOf('HQ') >= 0 &&
    parsed.indexOf('Head Office') >= 0, 'string list not parsed');

  T.setConfig({ ORG_HQ_STATIONS: [] });
  eq(T.orgHqStations_().length, 0, 'an explicit empty list disables the HQ rule');
  T.setConfig({});
});

test('an all-station title is recognised with and without the extra word', function () {
  T.setConfig({ ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  eq(T.orgPositionOverseesAll_('Retail Oil Business Operations Manager'), true);
  eq(T.orgPositionOverseesAll_('retail business operations manager'), true);
  eq(T.orgPositionOverseesAll_('Acting Retail Oil Business Operations Manager'), true);
  eq(T.orgPositionOverseesAll_('Retail Oil Business Ops Manager'), true,
    'abbreviated spelling must be folded');
  eq(T.orgPositionOverseesAll_('Retail Oil Business Operation Manager'), true,
    'singular spelling must be folded');
  eq(T.orgPositionOverseesAll_('Station Manager'), false);
  eq(T.orgPositionOverseesAll_('Assistant Retail Oil Business Operations Manager'), false,
    'a rank word must not turn a title into the all-station role');
  T.setConfig({});
});

test('a station chart shows the QH manager above the station', function () {
  T.setConfig({ ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  T.setSheetData([
    sheetRow({ id: 'STF-HQ1', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'QH' }),
    sheetRow({ id: 'STF-HQ2', name: 'Una Recruiter', position: 'Recruiter', station: 'QH' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], 'S1', {});
  const data = T.orgChartData_({});
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.nodes.length, 2, 'only the HQ manager is added, not every HQ record');
  check(!!byId['STF-HQ1'], 'HQ manager missing from the chart');
  eq(byId['STF-HQ1'].hq, true);
  eq(byId['STF-E1'].managerId, 'STF-HQ1');
  eq(byId['STF-E1'].managerSource, 'position-hq');
  eq(byId['STF-HQ1'].childCount, 1);
  eq(byId['STF-HQ1'].level, 0);
  eq(byId['STF-E1'].level, 1);
  eq(data.stats.hq, 1);
});

test('the HQ chain above the station is charted too', function () {
  T.setConfig({ ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  T.setSheetData([
    sheetRow({ id: 'STF-HQ0', name: 'Carl Chief', position: 'Chief Retail Officer', station: 'QH' }),
    sheetRow({ id: 'STF-HQ1', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'QH', supervisor: 'Chief Retail Officer' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], 'S1', {});
  const data = T.orgChartData_({});
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.nodes.length, 3);
  eq(byId['STF-E1'].managerId, 'STF-HQ1');
  eq(byId['STF-HQ1'].managerId, 'STF-HQ0');
  eq(byId['STF-HQ0'].level, 0);
  eq(byId['STF-HQ1'].level, 1);
  eq(byId['STF-E1'].level, 2);
  eq(data.stats.hq, 2);
});

test('a configured HQ title beats a same-title holder at the station', function () {
  const rows = [
    sheetRow({ id: 'STF-LOCAL', name: 'Lina Local', position: 'Retail Oil Business Operations Manager', station: 'S1' }),
    sheetRow({ id: 'STF-HQ', name: 'Rita Retail', position: 'Retail Oil Business Operations Manager', station: 'QH' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ];
  T.setConfig({ ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  T.setSheetData(rows, 'S1', {});
  const configured = T.orgChartData_({});
  const nodes = {};
  configured.nodes.forEach(function (node) { nodes[node.staffId] = node; });
  eq(nodes['STF-E1'].managerId, 'STF-HQ');
  eq(nodes['STF-E1'].managerSource, 'position-hq');

  // Clearing the list (Settings -> Organizational Chart) restores local matching.
  T.setConfig({ ORG_ALL_STATION_POSITIONS: [] });
  T.setSheetData(rows, 'S1', {});
  const plain = T.orgChartData_({});
  const plainNodes = {};
  plain.nodes.forEach(function (node) { plainNodes[node.staffId] = node; });
  eq(plainNodes['STF-E1'].managerId, 'STF-LOCAL', 'without the setting the station holder wins');
  eq(plainNodes['STF-E1'].managerSource, 'position');
});

test('a station filter keeps the all-station manager above the station', function () {
  T.setConfig({});
  T.setSheetData([
    sheetRow({ id: 'STF-HQ', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'QH' }),
    sheetRow({ id: 'STF-HQ2', name: 'Una Recruiter', position: 'Recruiter', station: 'QH' }),
    sheetRow({ id: 'STF-SM', name: 'Sam Station', position: 'Station Manager', station: 'S1' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' }),
    sheetRow({ id: 'STF-E2', name: 'Bea Worker', position: 'Cashier', station: 'S2', supervisor: 'Retail Oil Business Operations Manager' })
  ], '', {});
  const data = T.orgChartData_({ stationName: 'S1' });
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.nodes.length, 3, 'HQ manager + the two staff on S1');
  check(!byId['STF-E2'], 'another station must stay hidden');
  check(!byId['STF-HQ2'], 'unrelated HQ records must stay hidden');
  check(!!byId['STF-HQ'], 'the all-station manager must be charted above the station');
  eq(byId['STF-HQ'].hq, true);
  eq(byId['STF-HQ'].level, 0);
  eq(byId['STF-HQ'].childCount, 1);
  eq(byId['STF-E1'].managerId, 'STF-HQ');
  eq(byId['STF-E1'].managerSource, 'position-hq');
  eq(byId['STF-E1'].level, 1);
  eq(data.stats.hq, 1);
  eq(data.stats.unlinked, 0);
});

test('an all-station role is charted above a filtered station even when HQ is spelled differently', function () {
  T.setConfig({
    ORG_HQ_STATIONS: ['QH'],
    ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager']
  });
  T.setSheetData([
    sheetRow({ id: 'STF-RO', name: 'Rita Retail', position: 'Retail Oil Business Operations Manager', station: 'Phnom Penh Office' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], '', {});
  const data = T.orgChartData_({ stationName: 'S1' });
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.nodes.length, 2, 'the all-station role and the station employee');
  check(!!byId['STF-RO'], 'an all-station title holder must stay on the chart');
  eq(byId['STF-E1'].managerId, 'STF-RO');
  eq(byId['STF-RO'].level, 0);
  eq(byId['STF-E1'].level, 1);
  T.setConfig({});
});

test('an all-station manager outside the HQ list reaches a station-scoped viewer', function () {
  T.setConfig({ ORG_HQ_STATIONS: ['QH'], ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  T.setSheetData([
    sheetRow({ id: 'STF-RO', name: 'Rita Retail', position: 'Retail Oil Business Operations Manager', station: 'S9' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], 'S1', {});
  const data = T.orgChartData_({});
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.nodes.length, 2, 'the all-station manager + the station employee');
  check(!!byId['STF-RO'], 'the role holder must be charted for a station-scoped viewer');
  eq(byId['STF-E1'].managerId, 'STF-RO');
  eq(byId['STF-E1'].managerSource, 'position-all');
  eq(byId['STF-RO'].allStations, true);
  eq(byId['STF-RO'].hq, false, 'a regular station is not marked as an HQ location');
  eq(byId['STF-RO'].level, 0);
  eq(data.stats.hq, 1);
  eq(data.stats.unlinked, 0);
  T.setConfig({});
});

test('plural and abbreviated title spellings resolve to the same role', function () {
  T.setConfig({ ORG_HQ_STATIONS: ['QH'], ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  ['Retail Oil Business Operation Manager',
    'Retail Oil Business Ops Manager',
    'Retail Oil Business Operations Mgr'].forEach(function (position) {
    T.setSheetData([
      sheetRow({ id: 'STF-RO', name: 'Rita Retail', position: position, station: 'QH' }),
      sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
    ], 'S1', {});
    const data = T.orgChartData_({});
    const byId = {};
    data.nodes.forEach(function (node) { byId[node.staffId] = node; });
    eq(byId['STF-E1'].managerId, 'STF-RO', 'not resolved for "' + position + '"');
    eq(byId['STF-E1'].managerSource, 'position-hq', 'wrong source for "' + position + '"');
    eq(data.stats.unlinked, 0, 'unmatched value for "' + position + '"');
  });
  T.setConfig({});
});

test('an all-station value with no holder is explained as a vacant role', function () {
  T.setConfig({ ORG_ALL_STATION_POSITIONS: ['Retail Oil Business Operations Manager'] });
  T.setSheetData([
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], '', {});
  const data = T.orgChartData_({});
  eq(data.stats.unlinked, 1);
  eq(data.stats.unmatchedDetails.length, 1);
  eq(data.stats.unmatchedDetails[0].reason, 'allStationVacant');
  eq(data.stats.unmatchedDetails[0].allStationTitle, true);
  T.setConfig({});
});

test('a manual link may target a QH manager but not another station', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-HQ', name: 'Rita Retail', position: 'Retail Business Operations Manager', station: 'QH' }),
    sheetRow({ id: 'STF-S2', name: 'Sam Other', position: 'Cashier', station: 'S2' }),
    sheetRow({ id: 'STF-S1', name: 'Ben Worker', position: 'Cashier', station: 'S1' })
  ], 'S1', {});
  T.setStationAllowed(function (station) { return String(station).toLowerCase() === 's1'; });
  eq(T.orgLinkTarget_('STF-HQ')['Full Name'], 'Rita Retail');
  eq(T.orgLinkTarget_('STF-S1')['Full Name'], 'Ben Worker');
  let blocked = false;
  try { T.orgLinkTarget_('STF-S2'); } catch (e) { blocked = true; }
  eq(blocked, true, 'another station must stay blocked');
  T.setStationAllowed(null);
});

/* ------------------------------------------------------------------ *
 * Supervisor loops
 * ------------------------------------------------------------------ */

console.log('\n[7] Supervisor loops');

test('a record that lists itself as supervisor is flagged with its own details', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-RO', name: 'Rita Retail', position: 'Retail Oil Business Operations Manager', station: 'QH', supervisor: 'STF-RO' }),
    sheetRow({ id: 'STF-E1', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Retail Oil Business Operations Manager' })
  ], 'S1', {});
  const data = T.orgChartData_({});
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.stats.cycle, 1);
  eq(byId['STF-RO'].cycleSelf, true);
  eq(byId['STF-RO'].managerId, '');
  eq(byId['STF-E1'].managerId, 'STF-RO', 'direct reports must stay attached');
  eq(data.stats.cycleDetails.length, 1);
  eq(data.stats.cycleDetails[0].name, 'Rita Retail');
  eq(data.stats.cycleDetails[0].self, true);
  eq(data.stats.cycleDetails[0].supervisor, 'STF-RO');
  eq(data.stats.cycleDetails[0].peerName, '');
});

test('a two-person supervisor loop names both records and their peer', function () {
  T.setSheetData([
    sheetRow({ id: 'STF-A', name: 'Anna Manager', position: 'Station Manager', station: 'S1', supervisor: 'Ben Worker' }),
    sheetRow({ id: 'STF-B', name: 'Ben Worker', position: 'Cashier', station: 'S1', supervisor: 'Anna Manager' }),
    sheetRow({ id: 'STF-C', name: 'Cara Worker', position: 'Cashier', station: 'S1', supervisor: 'Ben Worker' })
  ], '', {});
  const data = T.orgChartData_({});
  const byId = {};
  data.nodes.forEach(function (node) { byId[node.staffId] = node; });
  eq(data.stats.cycle, 2);
  eq(data.stats.cycleDetails.length, 2);
  eq(byId['STF-A'].managerId, '', 'the loop link is cut');
  eq(byId['STF-B'].managerId, '', 'the loop link is cut');
  eq(byId['STF-C'].managerId, 'STF-B', 'a valid edge into the loop is kept');
  const byName = {};
  data.stats.cycleDetails.forEach(function (detail) { byName[detail.name] = detail; });
  eq(byName['Anna Manager'].peerName, 'Ben Worker');
  eq(byName['Ben Worker'].peerName, 'Anna Manager');
  eq(byName['Anna Manager'].self, false);
  eq(byName['Anna Manager'].peerSupervisor, 'Anna Manager');
});

/* ------------------------------------------------------------------ *
 * Summary
 * ------------------------------------------------------------------ */

const failed = results.filter(function (r) { return !r.ok; });
console.log('\n' + results.length + ' test(s), ' + failed.length + ' failed.');
if (failed.length) {
  process.exit(1);
}
console.log('OrgChart-Tests PASSED - supervisor tiers, title aliases and diagnostics behave as designed.');
