/**
 * Database.gs  -  Spreadsheet access helpers plus one-time database bootstrap
 * (sheet creation, header formatting, config seeding).
 */

/**
 * Opens the configured spreadsheet **once per execution**. Before this cache a
 * single request could call SpreadsheetApp.openById() a dozen times (one per
 * getSheet(), which every read/write helper calls), and each call is a network
 * round trip of 100-400 ms.
 *
 * @return {SpreadsheetApp.Spreadsheet} The HR spreadsheet.
 */
function getSpreadsheet() {
  if (PERF_EXEC_.spreadsheet) return PERF_EXEC_.spreadsheet;
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  let ss = null;
  if (id) ss = SpreadsheetApp.openById(id);
  else ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('No spreadsheet configured. Set SPREADSHEET_ID.');
  PERF_EXEC_.spreadsheet = ss;
  return ss;
}

/**
 * Sheet object memoised by name for the execution. Auto-creates the sheet and
 * its header row exactly like before, but only on first use in the execution.
 *
 * @param {string} name Sheet name.
 * @return {Sheet} The sheet.
 */
function getSheet(name) {
  if (PERF_EXEC_.sheets[name]) return PERF_EXEC_.sheets[name];
  const ss = getSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    const headers = HEADERS[name] || [];
    if (headers.length) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
      formatHeaderRow_(sh, headers.length);
    }
    perfForgetSheet_(name);
  }
  PERF_EXEC_.sheets[name] = sh;
  return sh;
}

/**
 * Header row, read once per sheet per execution and trimmed to strings.
 * @param {string} sheetName Sheet name.
 * @return {Array<string>} Header labels.
 */
function sheetHeader_(sheetName) {
  if (PERF_EXEC_.headers[sheetName]) return PERF_EXEC_.headers[sheetName];
  const sh = getSheet(sheetName);
  const width = Math.max(sh.getLastColumn(), 1);
  const values = sh.getRange(1, 1, 1, width).getValues()[0];
  const headers = values.map(function (v) { return String(v == null ? '' : v).trim(); });
  PERF_EXEC_.headers[sheetName] = headers;
  return headers;
}

/**
 * Header -> zero-based column mapping for a sheet. Useful for ad-hoc editor
 * tools and for validating a write payload without hard-coding column numbers.
 *
 * @param {string} sheetName Sheet name.
 * @return {{ok: boolean, data?: {sheet: string, headers: Array<string>, columns: Object}, error?: string}}
 */
function getColumnMapping(sheetName) {
  try {
    const headers = sheetHeader_(sheetName);
    const columns = {};
    headers.forEach(function (header, index) {
      if (header) columns[header] = index;
    });
    return { ok: true, data: { sheet: sheetName, headers: headers.slice(), columns: columns } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Reads a whole sheet (header row included) with ONE getValues() call.
 * The old implementation read the data range and the header as two separate
 * API calls, doubling the round trips for every list and every lookup.
 *
 * @param {string} sheetName Sheet name.
 * @return {{headers: Array<string>, values: Array<Array>, lastRow: number, lastCol: number}}
 */
function readSheetBlock_(sheetName) {
  if (PERF_EXEC_.matrices[sheetName]) return PERF_EXEC_.matrices[sheetName];
  const sh = getSheet(sheetName);
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  let headers = [];
  let values = [];
  if (lastRow < 1 || lastCol < 1) {
    headers = (HEADERS[sheetName] || []).slice();
  } else {
    const block = sh.getRange(1, 1, lastRow, lastCol).getValues();
    headers = block[0].map(function (v) { return String(v == null ? '' : v).trim(); });
    values = block.length > 1 ? block.slice(1) : [];
  }
  const out = { headers: headers, values: values, lastRow: lastRow, lastCol: lastCol };
  PERF_EXEC_.matrices[sheetName] = out;
  PERF_EXEC_.headers[sheetName] = headers;
  return out;
}

/**
 * Reads one header column without pulling the rest of the sheet. Used by the
 * dashboard aggregators and by the index checks.
 *
 * @param {string} sheetName Sheet name.
 * @param {string} headerName Column header.
 * @return {Array<Array>} Column values as [[value], ...] (empty when missing).
 */
function getColumnValues_(sheetName, headerName) {
  const cacheKey = sheetName + '\u0000' + headerName;
  if (PERF_EXEC_.columns[cacheKey]) return PERF_EXEC_.columns[cacheKey];
  const sh = getSheet(sheetName);
  const headers = sheetHeader_(sheetName);
  const index = headers.indexOf(headerName);
  if (index < 0) { PERF_EXEC_.columns[cacheKey] = []; return []; }
  const lastRow = sh.getLastRow();
  const values = lastRow < 2 ? [] : sh.getRange(2, index + 1, lastRow - 1, 1).getValues();
  PERF_EXEC_.columns[cacheKey] = values;
  return values;
}

function formatHeaderRow_(sheet, numCols) {
  sheet.getRange(1, 1, 1, numCols)
    .setFontWeight('bold').setBackground(BRAND_COLOR).setFontColor('#ffffff')
    .setVerticalAlignment('middle');
  sheet.setFrozenRows(1);
}

/**
 * Makes sure the UserRoles sheet carries every column in `HEADERS` - an older
 * sheet predates the password columns, and writing them without the header would
 * put the hash under the wrong name. Existing columns keep their position.
 */
function ensureUserColumns_() {
  const sheet = getSheet(SHEETS.USERS);
  const wanted = HEADERS[SHEETS.USERS] || [];
  if (!wanted.length) return;
  const width = Math.max(sheet.getLastColumn(), 1);
  const header = sheet.getRange(1, 1, 1, width).getValues()[0].map(function (v) {
    return String(v == null ? '' : v).trim();
  });
  for (let i = 0; i < wanted.length; i++) {
    if (header.indexOf(wanted[i]) < 0) {
      sheet.getRange(1, 1, 1, wanted.length).setValues([wanted]);
      formatHeaderRow_(sheet, wanted.length);
      // The header row changed: drop the memoised header/matrix so the caller's
      // immediate write uses the new column layout (otherwise a password hash
      // could be written under the wrong header).
      perfAfterWrite_(SHEETS.USERS);
      return;
    }
  }
}

/**
 * All non-empty rows as objects keyed by header, read once per sheet per
 * execution. Callers treat the result as read-only (they filter/map into new
 * arrays); `__row` carries the physical sheet row for updates.
 *
 * @param {string} sheetName Sheet name.
 * @return {Array<Object>} Row objects.
 */
function readAllRows_(sheetName) {
  if (PERF_EXEC_.rows[sheetName]) return PERF_EXEC_.rows[sheetName];
  const block = readSheetBlock_(sheetName);
  const headers = block.headers;
  const values = block.values;
  const width = headers.length;
  const out = [];
  for (let r = 0; r < values.length; r++) {
    const valuesRow = values[r];
    let hasData = false;
    const row = {};
    for (let c = 0; c < width; c++) {
      const v = valuesRow[c];
      if (v !== '' && v !== null && v !== undefined) hasData = true;
      row[headers[c]] = v;
    }
    if (hasData) { row.__row = r + 2; out.push(row); }
  }
  PERF_EXEC_.rows[sheetName] = out;
  return out;
}

/**
 * Reads one physical row as an object (single getValues call).
 * @param {string} sheetName Sheet name.
 * @param {number} rowNumber 1-based sheet row.
 * @return {Object} Row object with __row.
 */
function readRowAsObject_(sheetName, rowNumber) {
  const sh = getSheet(sheetName);
  const headers = sheetHeader_(sheetName);
  const values = sh.getRange(rowNumber, 1, 1, headers.length).getValues()[0];
  const row = {};
  for (let i = 0; i < headers.length; i++) row[headers[i]] = values[i];
  row.__row = rowNumber;
  return row;
}

/**
 * Finds the physical row of a primary key **without reading the whole sheet**.
 * TextFinder runs the match inside Sheets; the old helper pulled every row into
 * the script to compare strings, which cost seconds on a 50K-row sheet.
 *
 * @param {string} sheetName Sheet name.
 * @param {string} pkColumn Header to search.
 * @param {string} pkValue Value to match exactly (case-insensitive).
 * @return {number} 1-based row, or 0 when not found.
 */
function findRowNumberByKey_(sheetName, pkColumn, pkValue) {
  const sh = getSheet(sheetName);
  const headers = sheetHeader_(sheetName);
  const column = headers.indexOf(pkColumn);
  const lastRow = sh.getLastRow();
  if (column < 0 || lastRow < 2) return 0;
  const range = sh.getRange(2, column + 1, lastRow - 1, 1);
  const needle = String(pkValue == null ? '' : pkValue);
  try {
    const hit = range.createTextFinder(needle).matchEntireCell(true).matchCase(false).findNext();
    return hit ? hit.getRow() : 0;
  } catch (e) {
    const values = range.getValues();
    for (let i = 0; i < values.length; i++) {
      if (String(values[i][0] == null ? '' : values[i][0]).trim().toLowerCase() === needle.trim().toLowerCase()) {
        return i + 2;
      }
    }
    return 0;
  }
}

/**
 * Row lookup by primary key.
 *
 * - If the sheet is already loaded in this execution, the lookup uses a Map
 *   built once (O(1) instead of O(n) per call).
 * - Otherwise only the key column is searched with TextFinder and then a single
 *   row is read - no full-sheet read for a profile page or a photo.
 *
 * @param {string} sheetName Sheet name.
 * @param {string} pkColumn Header of the key.
 * @param {*} pkValue Key value.
 * @return {Object|null} Row object or null.
 */
function findRowByPrimaryKey_(sheetName, pkColumn, pkValue) {
  const value = String(pkValue == null ? '' : pkValue).trim();
  if (!value) return null;
  const lookupKey = sheetName + '\u0000' + pkColumn;
  let lookup = PERF_EXEC_.rowLookups[lookupKey];
  if (lookup && lookup.has(value)) return lookup.get(value);

  if (PERF_EXEC_.rows[sheetName]) {
    lookup = lookup || new Map();
    const rows = PERF_EXEC_.rows[sheetName];
    for (let i = 0; i < rows.length; i++) {
      const key = String(rows[i][pkColumn] == null ? '' : rows[i][pkColumn]).trim();
      if (key) lookup.set(key, rows[i]);
    }
    PERF_EXEC_.rowLookups[lookupKey] = lookup;
    return lookup.has(value) ? lookup.get(value) : null;
  }

  const rowNumber = findRowNumberByKey_(sheetName, pkColumn, value);
  const row = rowNumber ? readRowAsObject_(sheetName, rowNumber) : null;
  lookup = lookup || new Map();
  lookup.set(value, row);
  PERF_EXEC_.rowLookups[lookupKey] = lookup;
  return row;
}

/**
 * Sheets that are written on almost every request and hold no business
 * invariants. They skip the script lock and only drop their own read cache.
 * @param {string} sheetName Sheet name.
 * @return {boolean} True for AuditLog / HR Dashboard.
 */
function isVolatileSheet_(sheetName) {
  return sheetName === SHEETS.AUDIT || sheetName === SHEETS.DASHBOARD;
}

/**
 * Appends one row inside the script lock (except volatile sheets).
 *
 * Uses one setValues() call on the next physical row instead of appendRow()
 * (which internally re-reads the sheet dimensions), and raises the data
 * version so every cached read/list is rebuilt on the next request. Staff
 * writes additionally keep the packed directory index in sync.
 *
 * @param {string} sheetName Sheet name.
 * @param {Object} objectValues Values keyed by header.
 * @return {number} The physical row that was written.
 */
function writeRow_(sheetName, objectValues) {
  const run = function () {
    const sh = getSheet(sheetName);
    const headers = sheetHeader_(sheetName);
    const target = Math.max(sh.getLastRow() + 1, 2);
    const values = headers.map(function (h) {
      const v = objectValues ? objectValues[h] : undefined;
      return v === undefined || v === null ? '' : v;
    });
    sh.getRange(target, 1, 1, headers.length).setValues([values]);
    perfAfterWrite_(sheetName);
    if (sheetName === SHEETS.STAFF) {
      try { staffIndexApplyStaffWrite_(objectValues || {}, target); }
      catch (e) { staffIndexMarkDirty_(); }
    }
    return target;
  };
  return isVolatileSheet_(sheetName) ? run() : withDataLock_(run, 'append to ' + sheetName);
}

/**
 * Patches one row in place (single read + single write) inside the script lock.
 *
 * The read-modify-write is the operation that absolutely must be serialised:
 * without it, two users saving the same record could overwrite each other's
 * changes.
 *
 * @param {string} sheetName Sheet name.
 * @param {number} sheetRow 1-based physical row.
 * @param {Object} patch Values keyed by header.
 */
function updateRowByIndex_(sheetName, sheetRow, patch) {
  const run = function () {
    const sh = getSheet(sheetName);
    const headers = sheetHeader_(sheetName);
    const current = sh.getRange(sheetRow, 1, 1, headers.length).getValues()[0];
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (Object.prototype.hasOwnProperty.call(patch, h)) {
        current[i] = patch[h] === undefined || patch[h] === null ? '' : patch[h];
      }
    }
    sh.getRange(sheetRow, 1, 1, headers.length).setValues([current]);
    perfAfterWrite_(sheetName);
    if (sheetName === SHEETS.STAFF) {
      const row = {};
      for (let i = 0; i < headers.length; i++) row[headers[i]] = current[i];
      try { staffIndexApplyStaffWrite_(row, sheetRow); }
      catch (e) { staffIndexMarkDirty_(); }
    }
  };
  return isVolatileSheet_(sheetName) ? run() : withDataLock_(run, 'update ' + sheetName);
}

/**
 * Invalidates caches after a write.
 *
 * AuditLog and the (legacy) HR Dashboard sheet are volatile: they are written
 * on almost every request and nothing derives cacheable state from them, so
 * they only drop their own read cache. Every other write bumps DATA_VERSION,
 * which invalidates all shared cache entries and per-execution reads.
 *
 * @param {string} sheetName Sheet that was written.
 */
function perfAfterWrite_(sheetName) {
  if (isVolatileSheet_(sheetName)) {
    perfForgetSheet_(sheetName);
    return;
  }
  bumpDataVersion_();
  if (sheetName === SHEETS.USERS) {
    try { authResetUserCache_(); } catch (e) {}
  }
}

function initializeDatabase() {
  const ss = getSpreadsheet();
  Object.keys(SHEETS).forEach(k => {
    const name = SHEETS[k];
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const headers = HEADERS[name] || [];
    if (headers.length) {
      const existing = sh.getLastColumn() > 0
        ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]
        : [];
      if (existing.length === 0) {
        sh.getRange(1, 1, 1, headers.length).setValues([headers]);
        formatHeaderRow_(sh, headers.length);
      } else {
        const toAdd = headers.filter(h => existing.indexOf(h) === -1);
        if (toAdd.length) {
          const startCol = existing.length + 1;
          sh.getRange(1, startCol, 1, toAdd.length).setValues([toAdd]);
          formatHeaderRow_(sh, existing.length + toAdd.length);
        }
      }
    }
  });
  seedConfig_();
  // Multi-template KPI: seeds/migrates the `KPI Templates` sheet.
  seedKpiTemplates_();
  const users = readAllRows_(SHEETS.USERS);
  if (!users.length) {
    const me = getEffectiveUserEmail_();
    writeRow_(SHEETS.USERS, {
      'Email': me || 'admin@example.com',
      'Display Name': 'System Administrator',
      'Role': ROLES.SYS_ADMIN,
      'Station Scope': '',
      'Active': true
    });
  }
  // The packed directory index is part of the schema. Building it here means an
  // existing database picks it up on upgrade, and the first directory request
  // never has to rebuild while a user waits.
  try { rebuildStaffIndex_(); }
  catch (e) { console.warn('Directory index rebuild failed: ' + e.message); }
  return { ok: true, data: { initialized: true } };
}

function seedConfig_() {
  const cfg = readAllRows_(SHEETS.CONFIG);
  const keys = cfg.map(r => r['Key']);
  const now = new Date();
  const me = getEffectiveUserEmail_();
  const write = (k, v) => {
    if (keys.indexOf(k) === -1) {
      writeRow_(SHEETS.CONFIG, { 'Key': k, 'Value': JSON.stringify(v), 'Updated At': now, 'Updated By': me });
    }
  };
  write('WEIGHTS', DEFAULT_WEIGHTS);
  write('THRESHOLDS', DEFAULT_THRESHOLDS);
  write('ALERT_DAYS', DEFAULT_ALERT_DAYS);
}
