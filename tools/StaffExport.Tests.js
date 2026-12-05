#!/usr/bin/env node
/**
 * StaffExport.Tests.js  -  dependency-free tests for the staff master list
 * export (Excel / CSV / PDF).
 *
 * Loads the real src/Config.gs, src/Utils.gs, src/StaffIndex.gs, src/Reports.gs
 * and src/Export.gs into a Node VM and checks:
 *
 *   - the exported columns are exactly the staff master fields HR asked for,
 *     in the requested order
 *   - dates / timestamps / Active are formatted for a spreadsheet
 *   - station scope and the Directory filters (search, gender, station, shift,
 *     status, type, hire-date range, activeOnly) are applied server-side
 *   - sorting (name ascending, hire date descending)
 *   - CSV is UTF-8 with a BOM and a .csv name; Excel receives the table plan;
 *     PDF receives the letterhead HTML
 *   - the HR Reports page's Staff Master List report returns the same columns
 *     and filters (capped at REPORT_MAX_ROWS) and needs viewReports
 *   - permission and empty-result errors are returned, not thrown
 *
 * Usage:  node tools/StaffExport.Tests.js     (or: npm run test:staffexport)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const FILES = ['Config.gs', 'Utils.gs', 'StaffIndex.gs', 'Reports.gs', 'Export.gs'];

const context = vm.createContext({ console: console, Buffer: Buffer });
vm.runInContext(
  FILES.map(function (name) { return fs.readFileSync(path.join(SRC, name), 'utf8'); }).join('\n') + `
let ROWS_ = [];
let SCOPE_ = '';
let EXPORT_ALLOWED_ = true;
let REPORT_ALLOWED_ = true;
let XLSX_CALL_ = null;
let PDF_CALL_ = null;
readAllRows_ = function () { return ROWS_; };
currentStationScope_ = function () { return SCOPE_; };
currentUser_ = function () { return { permissions: { exportCsv: EXPORT_ALLOWED_, viewReports: REPORT_ALLOWED_ } }; };
assertPermission_ = function (permission) {
  if (!currentUser_().permissions[permission]) throw new Error('Permission denied: ' + permission);
  return currentUser_();
};
getEffectiveUserEmail_ = function () { return 'hr@example.com'; };
logAudit_ = function () {};
logoLetterheadHtml_ = function () { return '<div class="lh">letterhead</div>'; };
LOGO_GOLD = '#C9A227';
LOGO_TEAL = '#007B5F';
exportXlsx_ = function (baseName, plan, sheetName, widths, options) {
  XLSX_CALL_ = { baseName: baseName, plan: plan, sheetName: sheetName, widths: widths, options: options };
  return { filename: baseName + '.xlsx', mimeType: 'xlsx', base64: 'WA==', size: 1 };
};
exportPdf_ = function (baseName, html) {
  PDF_CALL_ = { baseName: baseName, html: html };
  return { filename: baseName + '.pdf', mimeType: 'pdf', base64: 'WA==', size: 1 };
};
Utilities = {
  formatDate: function () { return '20260102-0304'; },
  base64Encode: function (text) { return Buffer.from(String(text), 'utf8').toString('base64'); }
};
Session = { getScriptTimeZone: function () { return 'Asia/Bangkok'; } };
globalThis.TEST = {
  exportStaffList: exportStaffList,
  getStaffMasterReport: getStaffMasterReport,
  headers: STAFF_EXPORT_COLUMNS.map(function (c) { return c.header; }),
  makeDate: function (y, m, d, h, min) { return new Date(y, m, d, h || 0, min || 0); },
  setRows: function (rows) { ROWS_ = rows || []; },
  setScope: function (scope) { SCOPE_ = scope || ''; },
  setPermission: function (allowed) { EXPORT_ALLOWED_ = allowed !== false; },
  setReportPermission: function (allowed) { REPORT_ALLOWED_ = allowed !== false; },
  resetCalls: function () { XLSX_CALL_ = null; PDF_CALL_ = null; },
  xlsxCall: function () { return XLSX_CALL_; },
  pdfCall: function () { return PDF_CALL_; }
};
`,
  context,
  { filename: 'staff-export-bundle.gs' }
);
const T = context.TEST;

/* ------------------------------------------------------------------ *
 * Fixtures and helpers
 * ------------------------------------------------------------------ */

/**
 * @param {Object} spec Staff row spec.
 * @return {Object} A `Staff Master Profile` row.
 */
function staffRow(spec) {
  return {
    'Staff ID': spec.id,
    'Employee Code': spec.code || ('EMP-' + spec.id),
    'Full Name': spec.name,
    'Gender': spec.gender || 'Female',
    'Date of Birth': spec.dob || '1995-04-12',
    'Phone Number': spec.phone || '012345678',
    'Station Name': spec.station || 'S1',
    'Position': spec.position || 'Cashier',
    'Shift': spec.shift || 'Day',
    'Employment Type': spec.type || 'Full-Time',
    'Hire Date': spec.hire || '2021-03-01',
    'Employment Status': spec.status || 'Active',
    'Supervisor': spec.supervisor || '',
    'Work Location': spec.location || 'Main road',
    'Emergency Contact Phone': spec.emergency || '098765432',
    'Resignation or Termination Date': spec.termination || '',
    'Created At': spec.created || '2020-01-02 03:04',
    'Updated At': spec.updated || '2021-06-07 08:09',
    'Active': spec.active === false ? 'FALSE' : 'TRUE',
    'Department': spec.dept || 'Retail',
    'Email Address': spec.email || ''
  };
}

/**
 * @param {string} text CSV text.
 * @return {Array<Array<string>>} Parsed rows (quotes supported).
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { row.push(cell); cell = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/**
 * @param {Object} payload Export request.
 * @return {Object} Parsed envelope.
 */
function run(payload) {
  return JSON.parse(T.exportStaffList(payload));
}

/** @param {Object} envelope Successful envelope. @return {Array<Array<string>>} CSV rows. */
function csvRows(envelope) {
  const text = Buffer.from(envelope.data.base64, 'base64').toString('utf8').replace(/^\uFEFF/, '');
  return parseCsv(text);
}

/* ------------------------------------------------------------------ *
 * Tiny runner (same style as the other suites)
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
 * Columns and values
 * ------------------------------------------------------------------ */

console.log('\n[1] Columns and cell values');

test('the export carries the requested columns in this order', function () {
  eq(T.headers.join('|'),
    'Staff ID|Employee Code|Full Name|Gender|Date of Birth|Phone Number|Station Name|' +
    'Position|Shift|Hire Date|Employment Status|Supervisor|Work Location|' +
    'Emergency Phone|Exit Date|Created At|Updated At|Active');
  T.setRows([staffRow({ id: 'STF-1', name: 'Rita Retail' })]);
  const rows = csvRows(run({ format: 'csv', filters: {} }));
  eq(rows.length, 2, 'header + one row');
  eq(rows[0].join('|'), T.headers.join('|'), 'CSV header must match the column list');
});

test('row values are taken from the staff master fields', function () {
  T.setRows([staffRow({
    id: 'STF-1', name: 'Rita Retail', gender: 'Female', dob: '1990-02-03',
    phone: '012 345 678', station: 'S1', position: 'Cashier', shift: 'Night',
    hire: '2021-03-01', status: 'Active',
    supervisor: 'Retail Oil Business Operations Manager', location: 'Main road',
    emergency: '098 765 432', created: T.makeDate(2020, 0, 2, 3, 4),
    updated: T.makeDate(2021, 5, 7, 8, 9), active: true
  })]);
  const row = csvRows(run({ format: 'csv', filters: {} }))[1];
  eq(row[0], 'STF-1'); eq(row[1], 'EMP-STF-1'); eq(row[2], 'Rita Retail');
  eq(row[3], 'Female'); eq(row[4], '1990-02-03'); eq(row[5], '012 345 678');
  eq(row[6], 'S1'); eq(row[7], 'Cashier'); eq(row[8], 'Night'); eq(row[9], '2021-03-01');
  eq(row[10], 'Active'); eq(row[11], 'Retail Oil Business Operations Manager');
  eq(row[12], 'Main road'); eq(row[13], '098 765 432'); eq(row[14], '');
  eq(row[15], '2020-01-02 03:04'); eq(row[16], '2021-06-07 08:09'); eq(row[17], 'Yes');
});

test('an inactive record is exported with Active = No', function () {
  T.setRows([staffRow({ id: 'STF-2', name: 'Ivan Inactive', active: false, termination: '2024-01-31' })]);
  const row = csvRows(run({ format: 'csv', filters: {} }))[1];
  eq(row[17], 'No');
  eq(row[14], '2024-01-31');
});

/* ------------------------------------------------------------------ *
 * Filters
 * ------------------------------------------------------------------ */

console.log('\n[2] Station scope and Directory filters');

/** Four rows used by the filter tests. */
function filterFixture() {
  T.setRows([
    staffRow({ id: 'STF-A', name: 'Anna A', station: 'S1', gender: 'Female', shift: 'Day', hire: '2020-01-10' }),
    staffRow({ id: 'STF-B', name: 'Ben B', station: 'S1', gender: 'Male', shift: 'Night', hire: '2022-05-01' }),
    staffRow({ id: 'STF-C', name: 'Cara C', station: 'S2', gender: 'Female', shift: 'Day', hire: '2023-01-01' }),
    staffRow({ id: 'STF-D', name: 'Dara D', station: 'S1', gender: 'Female', shift: 'Day', hire: '2019-01-01',
      status: 'Inactive', type: 'Part-Time', active: false })
  ]);
}

test('the caller station scope is always applied', function () {
  filterFixture();
  T.setScope('S1');
  try {
    const ids = csvRows(run({ format: 'csv', filters: {} })).slice(1).map(function (r) { return r[0]; });
    eq(ids.join(','), 'STF-A,STF-B,STF-D', 'S2 must be excluded (name order)');
  } finally { T.setScope(''); }
});

test('directory filters narrow the rows', function () {
  filterFixture();
  const ids = function (filters) {
    return csvRows(run({ format: 'csv', filters: filters })).slice(1).map(function (r) { return r[0]; });
  };
  eq(ids({ stationName: 'S1', gender: 'female', shift: 'day', activeOnly: true }).join(','), 'STF-A');
  eq(ids({ employmentStatus: 'Inactive' }).join(','), 'STF-D');
  eq(ids({ employmentType: 'Part-Time' }).join(','), 'STF-D');
  eq(ids({ q: 'dara' }).join(','), 'STF-D');
  eq(ids({ q: 'S1 day' }).join(','), 'STF-A,STF-D');
  eq(ids({ startDate: '2020-01-01', endDate: '2021-12-31' }).join(','), 'STF-A');
});

/* ------------------------------------------------------------------ *
 * Sorting
 * ------------------------------------------------------------------ */

console.log('\n[3] Sorting');

test('the default order is by name and hireDate can be descending', function () {
  T.setRows([
    staffRow({ id: 'STF-Z', name: 'Zoe Z', hire: '2019-01-01' }),
    staffRow({ id: 'STF-M', name: 'Mike M', hire: '2023-01-01' }),
    staffRow({ id: 'STF-A', name: 'Anna A', hire: '2021-01-01' })
  ]);
  const ids = function (filters) {
    return csvRows(run({ format: 'csv', filters: filters })).slice(1).map(function (r) { return r[0]; });
  };
  eq(ids({}).join(','), 'STF-A,STF-M,STF-Z');
  eq(ids({ sort: 'hireDate', dir: 'desc' }).join(','), 'STF-M,STF-A,STF-Z');
});

/* ------------------------------------------------------------------ *
 * Formats
 * ------------------------------------------------------------------ */

console.log('\n[4] Excel / CSV / PDF');

test('CSV is UTF-8 with a BOM and a .csv file name', function () {
  T.setRows([staffRow({ id: 'STF-1', name: 'Rita Retail' })]);
  const res = run({ format: 'csv', filters: {} });
  eq(res.ok, true);
  eq(res.data.format, 'csv');
  eq(res.data.filename, 'Staff-Master-List_20260102-0304.csv');
  eq(res.data.mimeType, 'text/csv;charset=utf-8');
  eq(res.data.count, 1);
  eq(res.data.total, 1);
  eq(res.data.truncated, false);
  eq(res.data.limit, 0);
  const text = Buffer.from(res.data.base64, 'base64').toString('utf8');
  eq(text.charCodeAt(0), 0xFEFF, 'UTF-8 BOM missing');
  eq(text.split('\r\n').length, 2, 'header + one row expected');
});

test('a value containing a comma is quoted in the CSV', function () {
  T.setRows([staffRow({ id: 'STF-1', name: 'Rita Retail', supervisor: 'Sok, Dara' })]);
  const row = csvRows(run({ format: 'csv', filters: {} }))[1];
  eq(row[11], 'Sok, Dara');
});

test('Excel receives the report plan with a frozen filtered header', function () {
  T.resetCalls();
  T.setRows([
    staffRow({ id: 'STF-1', name: 'Rita Retail' }),
    staffRow({ id: 'STF-2', name: 'Ben Worker' })
  ]);
  const res = run({ format: 'xlsx', filters: {} });
  eq(res.ok, true);
  eq(res.data.filename, 'Staff-Master-List_20260102-0304.xlsx');
  const call = T.xlsxCall();
  check(!!call, 'exportXlsx_ was not called');
  eq(call.sheetName, 'Staff Master List');
  eq(call.widths.length, T.headers.length);
  const head = call.plan.filter(function (row) { return row.type === 'head'; })[0];
  check(!!head, 'the plan has no header row');
  eq(head.cells.join('|'), T.headers.join('|'));
  eq(call.plan.filter(function (row) { return row.type === 'row'; }).length, 2);
  eq(call.options.freezeRow, true);
  eq(call.options.autoFilter, true);
  eq(call.options.zebra, true);
  eq(call.options.title, 'Staff Master List');
});

test('PDF receives the letterhead document with every column', function () {
  T.resetCalls();
  T.setRows([staffRow({ id: 'STF-1', name: 'Rita Retail' })]);
  const res = run({ format: 'pdf', filters: {} });
  check(res.ok, 'PDF export failed: ' + res.error);
  eq(res.data.filename, 'Staff-Master-List_20260102-0304.pdf');
  const call = T.pdfCall();
  check(!!call, 'exportPdf_ was not called');
  check(call.html.indexOf('<th>Staff ID</th>') >= 0, 'missing header cell');
  check(call.html.indexOf('<th>Active</th>') >= 0, 'missing Active column');
  check(call.html.indexOf('Rita Retail') >= 0, 'missing row value');
  check(call.html.indexOf('letterhead') >= 0, 'letterhead missing');
});

test('an unknown format falls back to Excel', function () {
  T.resetCalls();
  T.setRows([staffRow({ id: 'STF-1', name: 'Rita Retail' })]);
  const res = run({ format: 'docx', filters: {} });
  eq(res.data.format, 'xlsx');
  check(!!T.xlsxCall(), 'Excel fallback did not run');
});

/* ------------------------------------------------------------------ *
 * Reports page
 * ------------------------------------------------------------------ */

console.log('\n[5] HR Reports page');

test('the staff master report uses the same columns and filters as the export', function () {
  filterFixture();
  const res = T.getStaffMasterReport({ stationName: 'S1', status: 'Active' });
  eq(res.ok, true);
  eq(res.data.columns.join('|'), T.headers.join('|'));
  eq(res.data.total, 2, 'Anna A and Ben B are active on S1');
  eq(res.data.rows.length, 2);
  eq(res.data.rows[0].length, T.headers.length);
  eq(res.data.truncated, false);
  eq(res.data.limit, 2000);
});

test('the staff master report needs the viewReports permission', function () {
  T.setReportPermission(false);
  try {
    filterFixture();
    const res = T.getStaffMasterReport({});
    eq(res.ok, false);
    eq(res.error, 'Permission denied: viewReports');
  } finally { T.setReportPermission(true); }
});

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

console.log('\n[6] Errors');

test('no matching record is a friendly error, not a file', function () {
  T.setRows([]);
  const res = run({ format: 'csv', filters: {} });
  eq(res.ok, false);
  eq(res.error, 'No staff records match these filters.');
});

test('exporting needs the exportCsv permission', function () {
  T.setPermission(false);
  try {
    T.setRows([staffRow({ id: 'STF-1', name: 'Rita Retail' })]);
    const res = run({ format: 'xlsx', filters: {} });
    eq(res.ok, false);
    eq(res.error, 'Permission denied: exportCsv');
  } finally { T.setPermission(true); }
});

/* ------------------------------------------------------------------ *
 * Summary
 * ------------------------------------------------------------------ */

const failed = results.filter(function (r) { return !r.ok; });
console.log('\n' + results.length + ' test(s), ' + failed.length + ' failed.');
if (failed.length) process.exit(1);
console.log('StaffExport-Tests PASSED - columns, filters, sorting and file formats behave as designed.');

