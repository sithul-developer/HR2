#!/usr/bin/env node
/**
 * Perf-Test.js  -  dependency-free regression tests for the performance layer.
 *
 * Loads the real server modules into a Node VM with mocked Apps Script services
 * (SpreadsheetApp, CacheService, PropertiesService, TextFinder, ...) and checks:
 *
 *   - the packed directory index (build, insert, rename, deactivate)
 *   - server-side paging, search, sorting and facets
 *   - the fast TextFinder row lookup
 *   - chunked CacheService text (90 KB chunks under a 100 KB per-key limit)
 *   - the single-pass dashboard aggregation
 *   - date / length-of-service helpers
 *
 * Usage:  node tools/Perf-Test.js      (or: npm run test:perf)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

/* ------------------------------------------------------------------ *
 * Mock sheets / ranges / TextFinder
 * ------------------------------------------------------------------ */

function createSheet(name) {
  const data = [];
  const sheet = {
    _name: name,
    _data: data,
    getName() { return name; },
    getLastRow() {
      for (let r = data.length - 1; r >= 0; r--) {
        const row = data[r] || [];
        for (let c = 0; c < row.length; c++) {
          const v = row[c];
          if (v !== '' && v !== null && v !== undefined) return r + 1;
        }
      }
      return 0;
    },
    getLastColumn() {
      let last = 0;
      for (let r = 0; r < data.length; r++) {
        const row = data[r] || [];
        for (let c = 0; c < row.length; c++) {
          const v = row[c];
          if (v !== '' && v !== null && v !== undefined && c + 1 > last) last = c + 1;
        }
      }
      return last;
    },
    getRange(row, col, numRows, numCols) {
      return createRange(sheet, row, col, numRows == null ? 1 : numRows, numCols == null ? 1 : numCols);
    },
    clearContents() { data.length = 0; },
    insertRowBefore(row) {
      const at = Math.max(0, Math.min(row - 1, data.length));
      data.splice(at, 0, []);
    },
    deleteRow(row) {
      if (row >= 1 && row <= data.length) data.splice(row - 1, 1);
    },
    setFrozenRows() {}
  };
  return sheet;
}

function createRange(sheet, row, col, numRows, numCols) {
  const range = {
    _sheet: sheet,
    _row: row,
    _col: col,
    _rows: numRows,
    _cols: numCols,
    getRow() { return row; },
    getValues() {
      const out = [];
      for (let r = 0; r < numRows; r++) {
        const line = [];
        const source = sheet._data[row - 1 + r] || [];
        for (let c = 0; c < numCols; c++) {
          const v = source[col - 1 + c];
          line.push(v === undefined || v === null ? '' : v);
        }
        out.push(line);
      }
      return out;
    },
    getValue() { return this.getValues()[0][0]; },
    setValues(values) {
      for (let r = 0; r < values.length; r++) {
        const target = row - 1 + r;
        while (sheet._data.length <= target) sheet._data.push([]);
        const line = sheet._data[target];
        for (let c = 0; c < values[r].length; c++) {
          const index = col - 1 + c;
          while (line.length <= index) line.push('');
          const v = values[r][c];
          line[index] = v === undefined || v === null ? '' : v;
        }
      }
    },
    createTextFinder(needle) {
      let entire = false;
      let cases = false;
      const finder = {
        matchEntireCell(value) { entire = !!value; return finder; },
        matchCase(value) { cases = !!value; return finder; },
        findNext() {
          const rows = range.getValues();
          for (let r = 0; r < rows.length; r++) {
            for (let c = 0; c < rows[r].length; c++) {
              let cell = String(rows[r][c] == null ? '' : rows[r][c]);
              let target = String(needle);
              if (!cases) { cell = cell.toLowerCase(); target = target.toLowerCase(); }
              const hit = entire ? cell === target : cell.indexOf(target) >= 0;
              if (hit) return createRange(sheet, row + r, col + c, 1, 1);
            }
          }
          return null;
        }
      };
      return finder;
    },
    // Formatting chain used by formatHeaderRow_.
    setFontWeight() { return range; },
    setBackground() { return range; },
    setFontColor() { return range; },
    setVerticalAlignment() { return range; },
    setNumberFormat() { return range; }
  };
  return range;
}

function createSpreadsheet() {
  const sheets = new Map();
  return {
    _sheets: sheets,
    getSheetByName(name) { return sheets.get(name) || null; },
    insertSheet(name) {
      const sheet = createSheet(name);
      sheets.set(name, sheet);
      return sheet;
    },
    getId() { return 'mock-spreadsheet'; },
    getUrl() { return 'https://example.test/mock'; }
  };
}

function writeSheet(spreadsheet, name, rows) {
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) sheet = spreadsheet.insertSheet(name);
  sheet.clearContents();
  if (rows && rows.length) sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  return sheet;
}

/* ------------------------------------------------------------------ *
 * Mock services
 * ------------------------------------------------------------------ */

function createServices(spreadsheet) {
  const cacheStore = new Map();
  const propsStore = new Map();
  let uuid = 0;

  const scriptCache = {
    get(key) { return cacheStore.has(key) ? cacheStore.get(key) : null; },
    put(key, value) {
      const text = String(value);
      if (text.length > 100000) throw new Error('Cache value exceeds 100 KB');
      cacheStore.set(key, text);
    },
    remove(key) { cacheStore.delete(key); },
    getAll(keys) {
      const out = {};
      keys.forEach(k => { if (cacheStore.has(k)) out[k] = cacheStore.get(k); });
      return out;
    },
    putAll(values) {
      Object.keys(values).forEach(k => scriptCache.put(k, values[k]));
    }
  };

  const scriptProperties = {
    getProperty(key) { return propsStore.has(key) ? propsStore.get(key) : null; },
    setProperty(key, value) { propsStore.set(key, String(value)); },
    deleteProperty(key) { propsStore.delete(key); },
    getProperties() {
      const out = {};
      propsStore.forEach((v, k) => { out[k] = v; });
      return out;
    }
  };

  const lockState = { held: false, tryCount: 0, releaseCount: 0 };
  const scriptLock = {
    tryLock() {
      lockState.tryCount++;
      if (lockState.held) return false;
      lockState.held = true;
      return true;
    },
    releaseLock() {
      lockState.releaseCount++;
      lockState.held = false;
    }
  };

  const Utilities = {
    getUuid() {
      uuid++;
      return '00000000-0000-4000-8000-' + String(uuid).padStart(12, '0');
    },
    formatDate(date) {
      if (!(date instanceof Date)) return String(date);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const d = String(date.getDate()).padStart(2, '0');
      return y + '-' + m + '-' + d;
    },
    base64Encode() { return 'AAAA'; },
    base64Decode() { return []; },
    computeDigest() { return [1, 2, 3]; },
    newBlob() { return {}; }
  };

  return {
    SpreadsheetApp: {
      openById() { return spreadsheet; },
      getActiveSpreadsheet() { return spreadsheet; },
      create() { return spreadsheet; },
      getUi() { throw new Error('no UI in tests'); }
    },
    CacheService: { getScriptCache() { return scriptCache; }, getUserCache() { return scriptCache; } },
    PropertiesService: { getScriptProperties() { return scriptProperties; } },
    Utilities,
    Session: {
      getScriptTimeZone() { return 'Asia/Bangkok'; },
      getActiveUser() { return { getEmail() { return 'hr@example.com'; } }; }
    },
    LockService: { getScriptLock() { return scriptLock; } },
    DriveApp: { getFileById() { throw new Error('no Drive in tests'); } },
    Logger: { log() {} },
    console: { log() {}, warn() {}, error() {} },
    HtmlService: {},
    _cacheStore: cacheStore,
    _propsStore: propsStore,
    _lock: lockState
  };
}

/* ------------------------------------------------------------------ *
 * Load the real server modules into ONE VM script.
 * Apps Script shares a single global scope between files; Node's vm only
 * shares top-level let/const inside one script, so the files are concatenated
 * exactly like the Apps Script runtime does.
 * ------------------------------------------------------------------ */

const FILES = [
  'Config.gs', 'Utils.gs', 'Perf.gs', 'Database.gs', 'Auth.gs', 'Staff.gs',
  'StaffIndex.gs', 'Dashboard.gs', 'Settings.gs', 'OrgChart.gs', 'Reports.gs', 'Maintenance.gs'
];

const bundle = FILES.map(name =>
  '\n/* ===================== ' + name + ' ===================== */\n' +
  fs.readFileSync(path.join(SRC, name), 'utf8')
).join('\n');

const tail = `
SESSION_USER_ = {
  email: 'hr@example.com', name: 'HR Admin', role: 'SYSTEM_ADMIN', roleLabel: 'System Admin',
  stationScope: '', globalScope: true, signedIn: true,
  permissions: { viewStaff: true, viewReports: true, exportCsv: true, manageSettings: true, manageUsers: true,
    createStaff: true, updateStaff: true, deleteStaff: true, saveEvaluation: true, approveEvaluation: true }
};
globalThis.TEST = {
  SHEETS: SHEETS, HEADERS: HEADERS, ROLES: ROLES,
  getStaffPage: getStaffPage, getStaffPageJson: getStaffPageJson,
  getStaffFacets: getStaffFacets, getStaffOptions: getStaffOptions, getBootstrap: getBootstrap,
  rebuildStaffIndex_: rebuildStaffIndex_, rebuildStaffIndex: rebuildStaffIndex,
  staffIndexStatus_: staffIndexStatus_, packStaffRow_: packStaffRow_,
  staffPackToRow_: staffPackToRow_, staffPackParts_: staffPackParts_,
  fastDateStr_: fastDateStr_, fastLengthOfService_: fastLengthOfService_,
  writeRow_: writeRow_, updateRowByIndex_: updateRowByIndex_,
  findRowByPrimaryKey_: findRowByPrimaryKey_, readAllRows_: readAllRows_,
  getColumnMapping: getColumnMapping,
  createStaff: createStaff, updateStaff: updateStaff, getStaffById: getStaffById,
  validateStaffInput_: validateStaffInput_,
  getReports: getReports, clearApplicationCache: clearApplicationCache,
  getDashboardData: getDashboardData, getConfigValue_: getConfigValue_,
  getAlertDays_: getAlertDays_, cacheTextGet_: cacheTextGet_, cacheTextPut_: cacheTextPut_,
  cacheJsonGet_: cacheJsonGet_, cacheJsonPut_: cacheJsonPut_,
  dataVersion_: dataVersion_, bumpDataVersion_: bumpDataVersion_,
  perfDropReadCaches_: perfDropReadCaches_,
  setSession: function (session) { SESSION_USER_ = session; }
};
`;

const spreadsheet = createSpreadsheet();
const services = createServices(spreadsheet);
const context = vm.createContext(services);
vm.runInContext(bundle + tail, context, { filename: 'hr-bundle.gs' });

const T = context.TEST;
const SHEETS = T.SHEETS;
const HEADERS = T.HEADERS;

/* ------------------------------------------------------------------ *
 * Test data: 250 staff rows, 245 active
 * ------------------------------------------------------------------ */

function rowFrom(headers, values) {
  return headers.map(h => (values && values[h] !== undefined ? values[h] : ''));
}

function dateAfter(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

const STAFF_H = HEADERS[SHEETS.STAFF];
const SPECIAL_NAMES = ['Dara Sok', 'Alice Chan', 'Bob Lim', 'Chan Dara', 'Sokha Meas', 'Vanna Kim'];
const staffRows = [STAFF_H];
const employeeById = {};

for (let i = 1; i <= 250; i++) {
  const id = 'STF-' + String(i).padStart(4, '0');
  const active = i % 50 !== 0;
  const status = i % 10 === 0 ? 'Probation' : 'Active';
  const station = i % 3 === 0 ? 'Alpha' : (i % 3 === 1 ? 'Beta' : 'Gamma');
  const hireYear = 2010 + (i % 14);
  const hire = hireYear + '-' + String((i % 12) + 1).padStart(2, '0') + '-' +
    String((i % 27) + 1).padStart(2, '0');
  employeeById[id] = {
    'Staff ID': id,
    'Employee Code': 'EMP-' + String(i).padStart(4, '0'),
    'Full Name': i <= SPECIAL_NAMES.length ? SPECIAL_NAMES[i - 1] : 'Staff ' + String(i).padStart(3, '0'),
    'Gender': i % 2 ? 'Male' : 'Female',
    'Date of Birth': '1990-05-12',
    'Phone Number': '010' + String(100000 + i),
    'Email Address': 'emp' + i + '@example.com',
    'Residential Address': 'Street ' + i,
    'Station Name': station,
    'Position': i % 5 === 0 ? 'Manager' : (i % 2 ? 'Attendant' : 'Supervisor'),
    'Shift': i % 3 === 0 ? 'Morning' : (i % 3 === 1 ? 'Afternoon' : 'Night'),
    'Employment Type': i % 7 === 0 ? 'Contract' : 'Full-Time',
    'Hire Date': hire,
    'Employment Status': status,
    'Supervisor': '',
    'Work Location': station + ' site',
    'Emergency Contact Name': 'Contact ' + i,
    'Emergency Contact Phone': '099' + String(100000 + i),
    'Contract Start Date': hire,
    'Contract End Date': i % 10 === 0 ? dateAfter(30) : '2030-12-31',
    'Probation End Date': status === 'Probation' ? dateAfter(10) : '',
    'Resignation or Termination Date': '',
    'Created At': '2020-01-01',
    'Updated At': '2025-01-01',
    'Active': active,
    'Department': i % 4 === 0 ? 'Finance' : (i % 4 === 1 ? 'Operations' : (i % 4 === 2 ? 'Retail' : 'HR'))
  };
  staffRows.push(rowFrom(STAFF_H, employeeById[id]));
}
writeSheet(spreadsheet, SHEETS.STAFF, staffRows);

const USERS_H = HEADERS[SHEETS.USERS];
writeSheet(spreadsheet, SHEETS.USERS, [
  USERS_H,
  rowFrom(USERS_H, { 'Email': 'hr@example.com', 'Display Name': 'HR Admin', 'Role': 'SYSTEM_ADMIN', 'Active': true })
]);

const CONFIG_H = HEADERS[SHEETS.CONFIG];
writeSheet(spreadsheet, SHEETS.CONFIG, [
  CONFIG_H,
  rowFrom(CONFIG_H, { 'Key': 'WEIGHTS', 'Value': JSON.stringify({ workQuality: 1, productivity: 1, teamwork: 1, communication: 1, attendance: 1, leadership: 1 }) }),
  rowFrom(CONFIG_H, { 'Key': 'THRESHOLDS', 'Value': JSON.stringify([{ grade: 'A', min: 90 }, { grade: 'B', min: 80 }]) }),
  rowFrom(CONFIG_H, { 'Key': 'ALERT_DAYS', 'Value': JSON.stringify({ contract: 90, probation: 30, evaluation: 30, cert: 60 }) })
]);

const PERF_H = HEADERS[SHEETS.PERF];
const perfRows = [PERF_H];
Object.keys(employeeById).forEach(function (id) {
  if (employeeById[id]['Active'] === false) return;
  perfRows.push(rowFrom(PERF_H, {
    'Evaluation ID': 'EV-' + id, 'Staff ID': id, 'Evaluation Date': '2024-12-31',
    'Total Score': 75, 'Performance Grade': 'C'
  }));
  perfRows.push(rowFrom(PERF_H, {
    'Evaluation ID': 'EV2-' + id, 'Staff ID': id, 'Evaluation Date': '2025-06-30',
    'Total Score': 85, 'Performance Grade': 'B'
  }));
});
writeSheet(spreadsheet, SHEETS.PERF, perfRows);

const EDU_H = HEADERS[SHEETS.EDUCATION];
const eduRows = [EDU_H];
Object.keys(employeeById).forEach(function (id) {
  if (employeeById[id]['Active'] === false) return;
  eduRows.push(rowFrom(EDU_H, {
    'Education Record ID': 'EDU-' + id, 'Staff ID': id, 'Education Level': "Bachelor's Degree",
    'Certification Expiry Date': dateAfter(20)
  }));
});
writeSheet(spreadsheet, SHEETS.EDUCATION, eduRows);

/* ------------------------------------------------------------------ *
 * Tests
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

console.log('\n[1] Date / length-of-service helpers');
test('fastDateStr_ formats a Date without Utilities.formatDate', function () {
  const date = vm.runInContext('new Date(2020, 0, 2, 12, 0, 0)', context);
  eq(T.fastDateStr_(date), '2020-01-02');
  eq(T.fastDateStr_('2021-07-09T00:00:00.000Z'), '2021-07-09');
  eq(T.fastDateStr_(null), '');
});
test('fastLengthOfService_ returns Ny Nm', function () {
  check(/^\d+y \d+m$/.test(T.fastLengthOfService_('2015-01-15')), 'unexpected LOS format');
  eq(T.fastLengthOfService_(''), '');
});

console.log('\n[2] Packed index row');
test('packStaffRow_ sanitises tabs/newlines and normalises dates', function () {
  const pack = T.packStaffRow_({
    'Staff ID': 'X1', 'Full Name': 'A\tB\nC', 'Active': false,
    'Hire Date': vm.runInContext('new Date(2020, 0, 2, 12, 0, 0)', context)
  });
  const parts = T.staffPackParts_(pack);
  eq(parts.length, 19);
  eq(parts[2], 'A B C');
  eq(parts[15], '0');
  eq(parts[10], '2020-01-02');
  eq(parts[18], '');
  eq(T.staffPackToRow_(pack).fullName, 'A B C');
  eq(T.staffPackToRow_(pack).terminationDate, '');
});

console.log('\n[3] Chunked CacheService text');
test('a 250 KB payload round-trips through 90 KB chunks', function () {
  const big = 'x'.repeat(250000);
  check(T.cacheTextPut_('bigtext', big, 60, 'gen1'), 'should cache');
  eq(T.cacheTextGet_('bigtext', 'gen1').length, 250000);
});
test('a payload over DATA_CACHE_MAX_CHARS is refused', function () {
  eq(T.cacheTextPut_('toobig', 'x'.repeat(600000), 60, 'gen2'), false);
  eq(T.cacheTextGet_('toobig', 'gen2'), null);
});
test('JSON cache round-trips', function () {
  check(T.cacheJsonPut_('json', { a: 1, b: [2, 3] }, 60, 'k'), 'should cache JSON');
  const back = T.cacheJsonGet_('json', 'k');
  eq(back.a, 1);
  eq(back.b.length, 2);
});

console.log('\n[4] Directory index rebuild');
test('rebuildStaffIndex_ indexes only active records', function () {
  const summary = T.rebuildStaffIndex_();
  eq(summary.rows, 245);
  const status = T.staffIndexStatus_();
  eq(status.rows, 245);
  eq(status.stale, false);
});

console.log('\n[5] Server-side paging');
test('page 1 defaults to 50 rows of 245, name-sorted', function () {
  const page = T.getStaffPage({ page: 1 });
  eq(page.ok, true);
  eq(page.data.total, 245);
  eq(page.data.rows.length, 50);
  eq(page.data.pageSize, 50);
  eq(page.data.filtered, false);
  const names = page.data.rows.map(r => r.fullName.toLowerCase());
  const sorted = names.slice().sort();
  eq(JSON.stringify(names), JSON.stringify(sorted));
});
test('pageSize 50/100/200 is honoured and larger values are capped', function () {
  const p1 = T.getStaffPage({ page: 1, pageSize: 50 });
  const p2 = T.getStaffPage({ page: 2, pageSize: 50 });
  check(p1.data.rows[0].staffId !== p2.data.rows[0].staffId, 'page 2 should differ');
  eq(T.getStaffPage({ page: 1, pageSize: 100 }).data.rows.length, 100);
  eq(T.getStaffPage({ page: 1, pageSize: 200 }).data.rows.length, 200);
  eq(T.getStaffPage({ page: 1, pageSize: 1000 }).data.rows.length, 200);
  eq(T.getStaffPage({ page: 1, pageSize: 1000 }).data.pageSize, 200);
});

console.log('\n[6] Search');
test('single-token search matches name and code', function () {
  eq(T.getStaffPage({ q: 'dara' }).data.total, 2);
  eq(T.getStaffPage({ q: 'EMP-0007' }).data.total, 1);
});
test('multi-token search is AND', function () {
  eq(T.getStaffPage({ q: 'dara sok' }).data.total, 1);
  eq(T.getStaffPage({ q: 'dara nomatch' }).data.total, 0);
});

console.log('\n[7] Filters and sorting');
test('station filter returns only that station', function () {
  const page = T.getStaffPage({ stationName: 'Alpha', pageSize: 100 });
  eq(page.data.total, 82);
  check(page.data.rows.every(r => r.stationName === 'Alpha'), 'station mismatch');
});
test('position filter returns only that position', function () {
  const page = T.getStaffPage({ position: 'Manager', pageSize: 200 });
  eq(page.data.total, 45);
  check(page.data.rows.every(r => r.position === 'Manager'), 'position mismatch');
});
test('status and gender filters', function () {
  eq(T.getStaffPage({ employmentStatus: 'Probation', pageSize: 100 }).data.total, 20);
  const females = T.getStaffPage({ gender: 'Female', pageSize: 100 });
  check(females.data.total > 0 && females.data.rows.every(r => r.gender === 'Female'), 'gender mismatch');
});
test('hire-date sort is descending when asked', function () {
  const page = T.getStaffPage({ sort: 'hireDate', dir: 'desc', pageSize: 50 });
  const dates = page.data.rows.map(r => r.hireDate);
  for (let i = 1; i < dates.length; i++) check(dates[i - 1] >= dates[i], 'dates not descending');
});
test('length-of-service sort uses hire date', function () {
  const page = T.getStaffPage({ sort: 'lengthOfService', dir: 'asc', pageSize: 50 });
  const dates = page.data.rows.map(r => r.hireDate);
  for (let i = 1; i < dates.length; i++) check(dates[i - 1] <= dates[i], 'service order wrong');
});
test('hire-date range filter is inclusive', function () {
  const from = '2015-01-01', to = '2015-12-31';
  const expected = Object.keys(employeeById).filter(function (id) {
    const row = employeeById[id];
    return row['Active'] !== false && row['Hire Date'] >= from && row['Hire Date'] <= to;
  }).length;
  const page = T.getStaffPage({ dateFrom: from, dateTo: to, pageSize: 200 });
  eq(page.data.total, expected);
  check(page.data.rows.every(r => r.hireDate >= from && r.hireDate <= to), 'date range mismatch');
});
test('invalid sort/page values fall back to safe defaults', function () {
  const page = T.getStaffPage({ sort: '; DROP TABLE', dir: 'sideways', page: -5, pageSize: -1 });
  eq(page.data.sort, 'fullName');
  eq(page.data.dir, 'asc');
  eq(page.data.page, 1);
  eq(page.data.pageSize, 50);
});

console.log('\n[8] Facets and compact options');
test('facets cover every active station/department', function () {
  const facets = T.getStaffFacets();
  eq(facets.ok, true);
  eq(facets.data.total, 245);
  eq(JSON.stringify(facets.data.stations), JSON.stringify(['Alpha', 'Beta', 'Gamma']));
  check(facets.data.departments.indexOf('Finance') >= 0, 'Finance missing');
});
test('options are filtered, capped and report truncation', function () {
  const opts = T.getStaffOptions({ stationName: 'Alpha', limit: 5 });
  eq(opts.data.rows.length, 5);
  eq(opts.data.total, 82);
  eq(opts.data.truncated, true);
  eq(T.getStaffOptions({ q: 'vanna' }).data.total, 1);
});
test('a station-scoped user cannot widen the scope from the client', function () {
  const globalSession = {
    email: 'hr@example.com', name: 'HR Admin', role: 'SYSTEM_ADMIN', roleLabel: 'System Admin',
    stationScope: '', globalScope: true, signedIn: true,
    permissions: { viewStaff: true, viewReports: true, exportCsv: true, manageSettings: true, manageUsers: true,
      createStaff: true, updateStaff: true, deleteStaff: true, saveEvaluation: true, approveEvaluation: true }
  };
  T.setSession({
    email: 'alpha@example.com', name: 'Alpha Manager', role: 'DEPT_MANAGER', roleLabel: 'Department Manager',
    stationScope: 'Alpha', globalScope: false, signedIn: true,
    permissions: { viewStaff: true, viewReports: true, exportCsv: true }
  });
  eq(T.getStaffPage({ pageSize: 100 }).data.total, 82);
  eq(T.getStaffPage({ stationName: 'Beta' }).data.total, 0);
  eq(T.getStaffOptions({ stationName: 'Beta' }).data.total, 0);
  const facets = T.getStaffFacets();
  eq(JSON.stringify(facets.data.stations), JSON.stringify(['Alpha']));
  T.setSession(globalSession);
});

console.log('\n[9] Dashboard aggregation');
test('one pass over the packs produces every metric', function () {
  const dash = T.getDashboardData({});
  eq(dash.ok, true);
  eq(dash.data.metrics.totalStaff, 245);
  eq(dash.data.metrics.activeStaff, 225);
  eq(dash.data.metrics.probation, 20);
  eq(dash.data.metrics.avgPerformanceScore, 85);
  eq(dash.data.metrics.contractsExpiringSoon, 20);
  eq(dash.data.metrics.certificationsExpiring, 245);
  eq(dash.data.charts.byGrade.B, 245);
  eq(dash.data.charts.byEducationLevel["Bachelor's Degree"], 245);
  eq(dash.data.partial, false);
});
test('the second dashboard call is served from the cache', function () {
  const first = T.getDashboardData({});
  const second = T.getDashboardData({});
  eq(second.data.metrics.totalStaff, first.data.metrics.totalStaff);
  eq(second.data.tookMs, first.data.tookMs);
});
test('getStaffPageJson returns JSON text (drop-proof bridge)', function () {
  const json = T.getStaffPageJson({ page: 1, pageSize: 5 });
  eq(typeof json, 'string');
  const parsed = JSON.parse(json);
  eq(parsed.ok, true);
  eq(parsed.data.rows.length, 5);
});
test('getBootstrap returns user, facets, directory and dashboard together', function () {
  const boot = T.getBootstrap();
  eq(boot.ok, true);
  eq(boot.data.user.email, 'hr@example.com');
  eq(boot.data.directory.total, 245);
  eq(boot.data.facets.total, 245);
  eq(boot.data.dashboard.metrics.totalStaff, 245);
});

console.log('\n[10] Fast row lookup (TextFinder, no full read)');
test('findRowByPrimaryKey_ finds a row without loading the sheet', function () {
  T.perfDropReadCaches_();
  const row = T.findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', 'STF-0100');
  check(!!row, 'row not found');
  eq(row['Full Name'], 'Staff 100');
  eq(row.__row, 101);
  eq(T.findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', 'STF-9998'), null);
});

console.log('\n[11] Writes keep the index in sync');
test('creating a staff member inserts it in name order', function () {
  const values = {};
  Object.keys(employeeById['STF-0001']).forEach(function (key) { values[key] = employeeById['STF-0001'][key]; });
  values['Staff ID'] = 'STF-9999';
  values['Employee Code'] = 'EMP-9999';
  values['Full Name'] = 'Zed New';
  values['Active'] = true;
  T.writeRow_(SHEETS.STAFF, values);
  const page = T.getStaffPage({ q: 'zed new' });
  eq(page.data.total, 1);
  eq(page.data.rows[0].staffId, 'STF-9999');
  eq(T.staffIndexStatus_().rows, 246);
});
test('renaming moves the index row', function () {
  const found = T.findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', 'STF-9999');
  check(!!found, 'new row missing');
  T.updateRowByIndex_(SHEETS.STAFF, found.__row, { 'Full Name': 'Aaron Zed' });
  eq(T.getStaffPage({ q: 'aaron zed' }).data.total, 1);
  eq(T.getStaffPage({ q: 'zed new' }).data.total, 0);
  eq(T.staffIndexStatus_().rows, 246);
});
test('deactivating removes the record from the directory', function () {
  const found = T.findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', 'STF-9999');
  T.updateRowByIndex_(SHEETS.STAFF, found.__row, { 'Active': false });
  eq(T.getStaffPage({ q: 'aaron zed' }).data.total, 0);
  eq(T.staffIndexStatus_().rows, 245);
});
test('index signature stays fresh after writes', function () {
  eq(T.staffIndexStatus_().stale, false);
  eq(T.staffIndexStatus_().currentSignature, T.staffIndexStatus_().signature);
});

console.log('\n[12] Config map, column mapping and lock');
test('Config values are parsed once and reused', function () {
  eq(T.getConfigValue_('ALERT_DAYS').cert, 60);
  eq(T.getAlertDays_().contract, 90);
});
test('getColumnMapping returns header positions', function () {
  const map = T.getColumnMapping(SHEETS.STAFF);
  eq(map.ok, true);
  eq(map.data.columns['Staff ID'], 0);
  eq(map.data.columns['Full Name'], 3);
});

console.log('\n[12b] Report filters, sorting and grouped summaries');
test('shift and position filters apply to reports', function () {
  eq(T.getReports({ shift: 'Morning' }).data.total, 82);
  eq(T.getReports({ position: 'Manager' }).data.total, 45);
  const managers = T.getReports({ position: 'Manager', pageSize: 200 }).data.rows;
  check(managers.every(r => r.position === 'Manager'), 'position filter mismatch');
});
test('report sorting applies before the screen cap', function () {
  const page = T.getReports({ sort: 'hireDate', dir: 'desc' });
  const dates = page.data.rows.map(r => r.hireDate);
  for (let i = 1; i < dates.length; i++) check(dates[i - 1] >= dates[i], 'report dates not descending');
  eq(page.data.sort, 'hireDate');
  eq(page.data.dir, 'desc');
});
test('summary reports group every matching record', function () {
  const byStation = T.getReports({ reportType: 'by-station' });
  eq(byStation.data.groupBy, 'station');
  eq(byStation.data.groupLabel, 'Station');
  eq(byStation.data.rows.length, 0);
  eq(byStation.data.groups.length, 3);
  const sum = byStation.data.groups.reduce((total, group) => total + group.count, 0);
  eq(sum, 245);

  const byShift = T.getReports({ reportType: 'by-shift' });
  eq(byShift.data.groupBy, 'shift');
  eq(byShift.data.groups.reduce((total, group) => total + group.count, 0), 245);

  const byGrade = T.getReports({ reportType: 'by-grade' });
  eq(byGrade.data.groupBy, 'grade');
  eq(byGrade.data.groups.filter(g => g.label === 'B')[0].count, 245);

  const byEdu = T.getReports({ reportType: 'by-edu' });
  eq(byEdu.data.groupBy, 'education');
  eq(byEdu.data.groups.filter(g => g.label === "Bachelor's Degree")[0].count, 245);
});
test('turnover uses the termination date and defaults to Resigned/Terminated', function () {
  const turnover = T.getReports({ reportType: 'turnover' });
  eq(turnover.data.total, 0); // the fixture has no resigned/terminated rows
  check(/termination/i.test(turnover.data.note), 'missing turnover note');
});

console.log('\n[13] Server-side validation');
test('createStaff rejects a payload without required fields', function () {
  const res = T.createStaff({ fullName: '' });
  eq(res.ok, false);
  check(/Full Name is required/.test(res.error), 'unexpected error: ' + res.error);
});
test('createStaff validates enums and dates', function () {
  const base = {
    fullName: 'Valid Name', employeeCode: 'EMP-9998', stationName: 'Alpha',
    position: 'Attendant', employmentType: 'Full-Time', hireDate: '2024-01-15',
    employmentStatus: 'Active'
  };
  let res = T.createStaff(Object.assign({}, base, { employmentType: 'Bogus' }));
  eq(res.ok, false);
  check(/Employment Type/.test(res.error), 'enum not validated: ' + res.error);
  res = T.createStaff(Object.assign({}, base, { hireDate: '15/01/2024' }));
  eq(res.ok, false);
  check(/yyyy-MM-dd/.test(res.error), 'date not validated: ' + res.error);
});
test('createStaff writes the row and the directory index', function () {
  const before = T.staffIndexStatus_().rows;
  const res = T.createStaff({
    fullName: 'Valid Name', employeeCode: 'EMP-9998', stationName: 'Alpha',
    position: 'Attendant', employmentType: 'Full-Time', hireDate: '2024-01-15',
    employmentStatus: 'Active', gender: 'Male', shift: 'Morning', email: 'valid@example.com'
  });
  eq(res.ok, true);
  eq(T.staffIndexStatus_().rows, before + 1);
  eq(T.getStaffPage({ q: 'valid name' }).data.total, 1);
});
test('writes acquire and release the script lock', function () {
  const lock = services._lock;
  check(lock.tryCount > 0, 'no lock was acquired');
  eq(lock.held, false);
  eq(lock.releaseCount, lock.tryCount);
});

console.log('\n[14] Report export mode');
test('getReports export mode returns the complete row set', function () {
  const screen = T.getReports({});
  const all = T.getReports({}, { all: true });
  eq(all.ok, true);
  eq(all.data.exportMode, true);
  eq(all.data.limit, 20000);
  eq(all.data.total, T.staffIndexStatus_().rows);
  eq(all.data.rows.length, all.data.total);
  eq(screen.data.exportMode, false);
  eq(screen.data.limit, 2000);
});

console.log('\n[15] Cache administration');
test('clearApplicationCache advances DATA_VERSION', function () {
  const before = T.dataVersion_();
  const res = T.clearApplicationCache();
  eq(res.ok, true);
  check(res.data.version !== before, 'version did not change');
  eq(T.dataVersion_(), res.data.version);
});

/* ------------------------------------------------------------------ *
 * Summary
 * ------------------------------------------------------------------ */
const failed = results.filter(r => !r.ok);
console.log('\n' + results.length + ' test(s), ' + failed.length + ' failed.');
if (failed.length) {
  process.exit(1);
}
console.log('Perf-Test PASSED - directory paging, cache, dashboard and index sync behave as designed.');

