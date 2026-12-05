/**
 * StaffIndex.gs  -  The materialised directory index and every paged read the
 * browser uses for 10K-50K staff records.
 *
 * The problem
 * -----------
 * The Staff Master Profile sheet has 29 columns. At 50K records it holds about
 * 1.5M cells; reading it takes several seconds, and sending it to the browser
 * (the old `getAllStaff` flow) produced a 20 MB+ payload that no phone can
 * filter smoothly. Filtering or sorting it in JavaScript made it worse, because
 * the cost was paid again on every keystroke.
 *
 * The design
 * ----------
 * A second sheet, `Staff Directory Index`, keeps one row per ACTIVE staff record
 * and only three columns:
 *
 *     Staff ID | Packed | Updated At
 *
 * `Packed` is the display record - every field the directory, the pickers and
 * the report tables need - joined with tabs:
 *
 *     0 Staff ID          5 Position          10 Hire Date (yyyy-MM-dd)
 *     1 Employee Code     6 Shift             11 Profile Photo URL
 *     2 Full Name         7 Employment Type   12 Supervisor
 *     3 Station Name      8 Status            13 Email
 *     4 Department        9 Gender            14 Phone
 *                                            15 Active (index holds active rows)
 *                                            16 Contract End Date
 *                                            17 Probation End Date
 *                                            18 Termination Date
 *
 * The index is kept sorted by full name, which makes the common case - "show me
 * page 1, sorted by name" - a single read of 24 cells. Search / filters /
 * alternative sorts read the one packed column (50K cells, not 1.5M) and do the
 * matching in memory.
 *
 * Consistency
 * -----------
 * `writeRow_` / `updateRowByIndex_` call `staffIndexApplyStaffWrite_`, so every
 * write made by the app keeps the index in sync (insert in name order, move on
 * a rename, remove on deactivation). `getStaffPage` compares a cheap signature
 * (the Staff sheet's last row + column count) with the signature stored after
 * the last build; a mismatch - a row added by hand, a column inserted, a
 * restore - triggers one rebuild. `rebuildStaffIndex_` can also be run from
 * System Settings or the editor after a manual edit of existing cells.
 */

const STAFF_INDEX_SCHEMA           = '3';
const STAFF_INDEX_VERSION_PROP     = 'STAFF_INDEX_VERSION';
const STAFF_INDEX_SIGNATURE_PROP   = 'STAFF_INDEX_SIGNATURE';
const STAFF_INDEX_BUILT_PROP       = 'STAFF_INDEX_BUILT_AT';
const STAFF_INDEX_FACETS_PROP      = 'STAFF_INDEX_FACETS';
const STAFF_PACK_DELIM             = '\t';

/** Packed field order - keep in sync with the field index comments above. */
const STAFF_PACK_FIELDS = Object.freeze([
  'Staff ID', 'Employee Code', 'Full Name', 'Station Name', 'Department',
  'Position', 'Shift', 'Employment Type', 'Employment Status', 'Gender',
  'Hire Date', 'Profile Photo URL', 'Supervisor', 'Email Address',
  'Phone Number', 'Active', 'Contract End Date', 'Probation End Date',
  'Resignation or Termination Date'
]);

/** Packed fields that hold a date and must be normalised to yyyy-MM-dd. */
const STAFF_PACK_DATE_FIELDS = Object.freeze([
  'Hire Date', 'Contract End Date', 'Probation End Date', 'Resignation or Termination Date'
]);

/**
 * Packs one staff row into the index representation.
 * Dates are stored as yyyy-MM-dd so the browser can compare/sort them as
 * strings and the server never has to send Date objects over the bridge.
 *
 * @param {Object} row Staff sheet row (or a values object).
 * @return {string} Tab separated pack.
 */
function packStaffRow_(row) {
  const parts = new Array(STAFF_PACK_FIELDS.length);
  for (let i = 0; i < STAFF_PACK_FIELDS.length; i++) {
    const field = STAFF_PACK_FIELDS[i];
    let value = row ? row[field] : '';
    if (field === 'Active') value = String(value).toLowerCase() === 'false' ? '0' : '1';
    else if (STAFF_PACK_DATE_FIELDS.indexOf(field) >= 0) value = fastDateStr_(value);
    parts[i] = String(value == null ? '' : value).replace(/[\t\r\n]+/g, ' ').trim();
  }
  return parts.join(STAFF_PACK_DELIM);
}

/**
 * @param {string} pack Index pack.
 * @return {Array<string>} The 16 fields.
 */
function staffPackParts_(pack) {
  const parts = String(pack == null ? '' : pack).split(STAFF_PACK_DELIM);
  while (parts.length < STAFF_PACK_FIELDS.length) parts.push('');
  return parts;
}

/**
 * @param {string} pack Index pack.
 * @return {string} Lower-cased full name, used as the sort key.
 */
function staffPackNameKey_(pack) {
  const parts = String(pack == null ? '' : pack).split(STAFF_PACK_DELIM);
  return String(parts[2] || '').toLowerCase();
}

/**
 * Converts a pack into the object the browser receives.
 * @param {string} pack Index pack.
 * @return {Object} Directory row.
 */
function staffPackToRow_(pack) {
  const p = staffPackParts_(pack);
  return {
    staffId: p[0],
    employeeCode: p[1],
    fullName: p[2],
    stationName: p[3],
    department: p[4],
    position: p[5],
    shift: p[6],
    employmentType: p[7],
    employmentStatus: p[8],
    gender: p[9],
    hireDate: p[10],
    profilePhotoUrl: p[11],
    supervisor: p[12],
    email: p[13],
    phone: p[14],
    active: p[15] !== '0',
    contractEndDate: p[16],
    probationEndDate: p[17],
    terminationDate: p[18],
    lengthOfService: fastLengthOfService_(p[10])
  };
}

/**
 * Cheap consistency signature of the Staff sheet (rows:columns).
 * @return {string} Signature.
 */
function staffSheetSignature_() {
  if (PERF_EXEC_.staffSignature) return PERF_EXEC_.staffSignature;
  const sheet = getSheet(SHEETS.STAFF);
  const signature = String(sheet.getLastRow()) + ':' + String(sheet.getLastColumn());
  PERF_EXEC_.staffSignature = signature;
  return signature;
}

/**
 * Forces the next directory request to rebuild the index.
 */
function staffIndexMarkDirty_() {
  try {
    const props = perfScriptProperties_();
    props.deleteProperty(STAFF_INDEX_VERSION_PROP);
    props.deleteProperty(STAFF_INDEX_SIGNATURE_PROP);
  } catch (e) {}
}

/**
 * @return {string} Timestamp of the last index build (cache generation).
 */
function staffIndexGeneration_() {
  try { return perfScriptProperties_().getProperty(STAFF_INDEX_BUILT_PROP) || '0'; }
  catch (e) { return '0'; }
}

/**
 * Ensures the directory index matches the Staff sheet, rebuilding it when the
 * schema version or the sheet signature changed.
 *
 * @param {boolean=} force Rebuild even when the signature matches.
 * @return {Sheet} The index sheet.
 */
function staffIndexEnsure_(force) {
  const props = perfScriptProperties_();
  const sheet = getSheet(SHEETS.STAFF_INDEX);
  if (!force) {
    const version = props.getProperty(STAFF_INDEX_VERSION_PROP);
    const signature = props.getProperty(STAFF_INDEX_SIGNATURE_PROP);
    if (version === STAFF_INDEX_SCHEMA && signature === staffSheetSignature_()) return sheet;
  }
  rebuildStaffIndex_();
  return getSheet(SHEETS.STAFF_INDEX);
}

/**
 * Rebuilds the whole index from the Staff sheet.
 *
 * Cost is one read of the Staff sheet + one write of the index; it runs on
 * first use, after a schema upgrade, after a manual row/column change and when
 * System Settings asks for it - never on a normal request.
 *
 * @return {{rows: number, tookMs: number}} Build summary.
 */
function rebuildStaffIndex_() {
  const started = Date.now();
  const rows = readAllRows_(SHEETS.STAFF);
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const staffId = String(row['Staff ID'] == null ? '' : row['Staff ID']).trim();
    if (!staffId) continue;
    if (String(row['Active']).toLowerCase() === 'false') continue;
    items.push({
      id: staffId,
      key: String(row['Full Name'] == null ? '' : row['Full Name']).toLowerCase(),
      pack: packStaffRow_(row)
    });
  }
  items.sort(function (a, b) {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });

  const sheet = getSheet(SHEETS.STAFF_INDEX);
  const headers = HEADERS[SHEETS.STAFF_INDEX];
  const now = new Date();
  const values = new Array(items.length + 1);
  values[0] = headers;
  for (let i = 0; i < items.length; i++) values[i + 1] = [items[i].id, items[i].pack, now];

  sheet.clearContents();
  sheet.getRange(1, 1, values.length, headers.length).setValues(values);
  formatHeaderRow_(sheet, headers.length);
  perfForgetSheet_(SHEETS.STAFF_INDEX);

  try {
    const props = perfScriptProperties_();
    props.setProperty(STAFF_INDEX_VERSION_PROP, STAFF_INDEX_SCHEMA);
    props.setProperty(STAFF_INDEX_SIGNATURE_PROP, staffSheetSignature_());
    props.setProperty(STAFF_INDEX_BUILT_PROP, String(Date.now()));
    props.deleteProperty(STAFF_INDEX_FACETS_PROP);
  } catch (e) {}

  const summary = { rows: items.length, tookMs: Date.now() - started };
  perfLog_('rebuildStaffIndex', started, summary.rows + ' rows');
  return summary;
}

/**
 * Inserts one pack into the index at its sorted position (binary search over
 * the packed column). Only called for creates and renames.
 *
 * @param {Sheet} sheet Index sheet.
 * @param {string} staffId Staff ID.
 * @param {string} pack Packed row.
 * @param {string} nameKey Lower-cased full name.
 */
function staffIndexInsert_(sheet, staffId, pack, nameKey) {
  const lastRow = sheet.getLastRow();
  let insertAt = Math.max(lastRow + 1, 2);
  if (lastRow >= 2) {
    const packs = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
    let low = 0;
    let high = packs.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (staffPackNameKey_(packs[mid][0]) <= nameKey) low = mid + 1;
      else high = mid;
    }
    insertAt = low + 2;
  }
  if (insertAt <= lastRow) sheet.insertRowBefore(insertAt);
  sheet.getRange(insertAt, 1, 1, 3).setValues([[staffId, pack, new Date()]]);
}

/**
 * Applies one staff write to the index.
 *
 * Called by `writeRow_` / `updateRowByIndex_` after the Staff row was written,
 * with the values that were written - so it never has to re-read the row.
 * Deactivating a record removes it from the directory; renaming moves it.
 *
 * @param {Object} values Staff values keyed by header.
 * @param {number} staffRow Physical row in the Staff sheet (diagnostics).
 */
function staffIndexApplyStaffWrite_(values, staffRow) {
  const props = perfScriptProperties_();
  if (props.getProperty(STAFF_INDEX_VERSION_PROP) !== STAFF_INDEX_SCHEMA) {
    props.deleteProperty(STAFF_INDEX_SIGNATURE_PROP);
    return;
  }
  const staffId = String(values['Staff ID'] == null ? '' : values['Staff ID']).trim();
  if (!staffId) { props.deleteProperty(STAFF_INDEX_SIGNATURE_PROP); return; }

  const sheet = getSheet(SHEETS.STAFF_INDEX);
  const active = String(values['Active']).toLowerCase() !== 'false';
  const lastRow = sheet.getLastRow();
  let foundRow = 0;
  if (lastRow >= 2) {
    try {
      const hit = sheet.getRange(2, 1, lastRow - 1, 1)
        .createTextFinder(staffId).matchEntireCell(true).matchCase(false).findNext();
      foundRow = hit ? hit.getRow() : 0;
    } catch (e) { foundRow = 0; }
  }

  if (!active) {
    if (foundRow) sheet.deleteRow(foundRow);
  } else {
    const pack = packStaffRow_(values);
    const nameKey = String(values['Full Name'] == null ? '' : values['Full Name']).toLowerCase();
    if (foundRow) {
      const oldPack = String(sheet.getRange(foundRow, 2, 1, 1).getValue() || '');
      if (staffPackNameKey_(oldPack) === nameKey) {
        sheet.getRange(foundRow, 2, 1, 2).setValues([[pack, new Date()]]);
      } else {
        sheet.deleteRow(foundRow);
        staffIndexInsert_(sheet, staffId, pack, nameKey);
      }
    } else {
      staffIndexInsert_(sheet, staffId, pack, nameKey);
    }
  }

  try {
    props.setProperty(STAFF_INDEX_SIGNATURE_PROP, staffSheetSignature_());
    props.setProperty(STAFF_INDEX_BUILT_PROP, String(Date.now()));
    props.deleteProperty(STAFF_INDEX_FACETS_PROP);
  } catch (e) {}
  perfForgetSheet_(SHEETS.STAFF_INDEX);
}

/**
 * Reads the packed column of the index.
 *
 * One range read for the whole column (50K cells instead of 1.5M). The joined
 * text is cached in CacheService when it fits under DATA_CACHE_MAX_CHARS, which
 * covers small and medium databases; at 50K records the read is repeated per
 * request (about half a second) and that is still an order of magnitude cheaper
 * than reading the master sheet.
 *
 * @return {Array<string>} Packs, in name order.
 */
function staffIndexPacks_() {
  // One execution can need the packs several times (bootstrap -> facets +
  // dashboard, reports -> multiple queries). Read the column once.
  if (PERF_EXEC_.staffPacks) return PERF_EXEC_.staffPacks;
  const sheet = staffIndexEnsure_(false);
  const count = Math.max(0, sheet.getLastRow() - 1);
  if (!count) { PERF_EXEC_.staffPacks = []; return PERF_EXEC_.staffPacks; }
  const generation = staffIndexGeneration_();
  const cached = cacheTextGet_('staffPacks', generation);
  if (cached !== null) {
    const parts = cached.split('\n');
    if (parts.length === count) {
      PERF_EXEC_.staffPacks = parts;
      return parts;
    }
  }
  const values = sheet.getRange(2, 2, count, 1).getValues();
  const packs = new Array(count);
  for (let i = 0; i < count; i++) {
    packs[i] = String(values[i][0] == null ? '' : values[i][0]);
  }
  cacheTextPut_('staffPacks', packs.join('\n'), 600, generation);
  PERF_EXEC_.staffPacks = packs;
  return packs;
}

/**
 * @param {*} value Raw filter value.
 * @return {string} Trimmed lower-case value.
 */
function staffFilterNorm_(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/**
 * One page of the staff directory, filtered and sorted **on the server**.
 *
 * Request:  {q, gender, stationName, department, position, shift,
 *            employmentStatus, employmentType, sort, dir, page, pageSize,
 *            rebuild}
 * Response: {rows, total, page, pages, pageSize, sort, dir, tookMs, indexRows}
 *
 * `rows` is at most `pageSize` (max 100) display records - a few KB instead of
 * the multi-megabyte `getAllStaff` payload. The common unfiltered, name-sorted
 * request reads exactly one page of the index sheet.
 *
 * @param {Object=} query Query object.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
/**
 * Normalises and validates a directory query.
 *
 * Everything the client sends is untrusted. Page size is restricted to the
 * offered sizes (50/100/200), page to a positive integer, sort to the supported
 * columns, free text to 120 characters and dates to `yyyy-MM-dd`. Unknown
 * values fall back to safe defaults instead of reaching the sheet layer.
 *
 * @param {Object=} query Raw query.
 * @return {{pageSize: number, page: number, sort: string, dir: string,
 *           q: string, tokens: Array<string>, filters: Object,
 *           dateFrom: string, dateTo: string}}
 */
function validatePageQuery_(query) {
  query = query || {};
  const requestedSize = Number(query.pageSize);
  let pageSize = STAFF_PAGE_DEFAULT_SIZE;
  if (STAFF_PAGE_SIZES.indexOf(requestedSize) >= 0) pageSize = requestedSize;
  else if (requestedSize > 0) pageSize = Math.min(STAFF_PAGE_MAX_SIZE, Math.max(1, Math.floor(requestedSize)));

  const requestedPage = Number(query.page);
  const page = isNaN(requestedPage) ? 1 : Math.max(1, Math.min(1000000, Math.floor(requestedPage)));

  const requestedSort = String(query.sort || 'fullName');
  const sort = ['fullName', 'hireDate', 'lengthOfService', 'stationName'].indexOf(requestedSort) >= 0
    ? requestedSort : 'fullName';
  const dir = String(query.dir || '') === 'desc' ? 'desc' : 'asc';

  const q = staffFilterNorm_(query.q).slice(0, 120);
  const text = function (value) { return staffFilterNorm_(value).slice(0, 80); };
  const date = function (value) {
    const text = String(value == null ? '' : value).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
  };
  return {
    pageSize: pageSize,
    page: page,
    sort: sort,
    dir: dir,
    q: q,
    tokens: q ? q.split(/\s+/).filter(Boolean) : [],
    filters: {
      gender: text(query.gender),
      stationName: text(query.stationName),
      department: text(query.department),
      position: text(query.position),
      shift: text(query.shift),
      employmentStatus: text(query.employmentStatus),
      employmentType: text(query.employmentType)
    },
    dateFrom: date(query.dateFrom),
    dateTo: date(query.dateTo)
  };
}

function getStaffPage(query) {
  try {
    assertPermission_('viewStaff');
    const started = Date.now();
    const params = validatePageQuery_(query);
    const pageSize = params.pageSize;
    const q = params.q;
    const tokens = params.tokens;
    const filters = params.filters;
    const dateFrom = params.dateFrom;
    const dateTo = params.dateTo;
    const hasFilters = !!(filters.gender || filters.stationName || filters.department ||
      filters.position || filters.shift || filters.employmentStatus || filters.employmentType ||
      dateFrom || dateTo);
    const sort = params.sort;
    const dir = params.dir;
    const scope = staffFilterNorm_(currentStationScope_());

    const indexSheet = staffIndexEnsure_(!!query.rebuild);
    const indexRows = Math.max(0, indexSheet.getLastRow() - 1);

    /* ---------- fast path: no filter, name order, global role ---------- */
    if (!tokens.length && !hasFilters && !scope && sort === 'fullName' && dir === 'asc') {
      const pages = Math.max(1, Math.ceil(indexRows / pageSize));
      const page = Math.min(params.page, pages);
      const start = (page - 1) * pageSize;
      const count = Math.max(0, Math.min(pageSize, indexRows - start));
      const values = count ? indexSheet.getRange(start + 2, 2, count, 1).getValues() : [];
      const rows = values.map(function (row) { return staffPackToRow_(row[0]); });
      perfLog_('getStaffPage(fast)', started, indexRows + ' rows');
      return { ok: true, data: {
        rows: rows, total: indexRows, page: page, pages: pages, pageSize: pageSize,
        sort: sort, dir: dir, tookMs: Date.now() - started, filtered: false, indexRows: indexRows
      } };
    }

    /* ---------- filtered path: one column read + in-memory match ---------- */
    const packs = staffIndexPacks_();
    const matched = [];
    for (let i = 0; i < packs.length; i++) {
      const p = staffPackParts_(packs[i]);
      if (scope && staffFilterNorm_(p[3]) !== scope) continue;
      if (dateFrom && (!p[10] || p[10] < dateFrom)) continue;
      if (dateTo && (!p[10] || p[10] > dateTo)) continue;
      if (filters.gender && staffFilterNorm_(p[9]) !== filters.gender) continue;
      if (filters.stationName && staffFilterNorm_(p[3]) !== filters.stationName) continue;
      if (filters.department && staffFilterNorm_(p[4]) !== filters.department) continue;
      if (filters.position && staffFilterNorm_(p[5]) !== filters.position) continue;
      if (filters.shift && staffFilterNorm_(p[6]) !== filters.shift) continue;
      if (filters.employmentStatus && staffFilterNorm_(p[8]) !== filters.employmentStatus) continue;
      if (filters.employmentType && staffFilterNorm_(p[7]) !== filters.employmentType) continue;
      if (tokens.length) {
        const hay = (p[0] + ' ' + p[1] + ' ' + p[2] + ' ' + p[3] + ' ' + p[4] + ' ' +
          p[5] + ' ' + p[12] + ' ' + p[13] + ' ' + p[14]).toLowerCase();
        let match = true;
        for (let t = 0; t < tokens.length; t++) {
          if (hay.indexOf(tokens[t]) < 0) { match = false; break; }
        }
        if (!match) continue;
      }
      matched.push(p);
    }

    const textSort = sort === 'fullName' || sort === 'stationName';
    const sortIndex = sort === 'stationName' ? 3 : (sort === 'hireDate' || sort === 'lengthOfService') ? 10 : 2;
    matched.sort(function (a, b) {
      const x = textSort ? staffFilterNorm_(a[sortIndex]) : String(a[10] || '');
      const y = textSort ? staffFilterNorm_(b[sortIndex]) : String(b[10] || '');
      let compare = x < y ? -1 : (x > y ? 1 : 0);
      if (!compare) {
        const ax = String(a[0] || '');
        const by = String(b[0] || '');
        compare = ax < by ? -1 : (ax > by ? 1 : 0);
      }
      return dir === 'desc' ? -compare : compare;
    });

    const total = matched.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(params.page, pages);
    const start = (page - 1) * pageSize;
    const rows = [];
    for (let i = start; i < Math.min(start + pageSize, total); i++) {
      rows.push(staffPackToRow_(matched[i].join(STAFF_PACK_DELIM)));
    }
    perfLog_('getStaffPage(filtered)', started, total + '/' + packs.length + ' matched');
    return { ok: true, data: {
      rows: rows, total: total, page: page, pages: pages, pageSize: pageSize,
      sort: sort, dir: dir, tookMs: Date.now() - started, filtered: true, indexRows: indexRows
    } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * JSON-text twin of `getStaffPage` (the object channel can drop nested
 * payloads; a string always survives).
 * @param {Object=} query Query object.
 * @return {string} JSON text.
 */
function getStaffPageJson(query) {
  try { return JSON.stringify(getStaffPage(query)); }
  catch (e) { return JSON.stringify({ ok: false, error: 'Directory response could not be serialised: ' + e.message }); }
}

/**
 * Adds a value to a set-like object when it is not blank.
 * @param {Object} bucket Accumulator.
 * @param {*} value Value.
 */
function staffFacetAdd_(bucket, value) {
  const key = String(value == null ? '' : value).trim();
  if (key) bucket[key] = (bucket[key] || 0) + 1;
}

/**
 * @param {Object} bucket Accumulator.
 * @param {number} limit Maximum entries.
 * @return {Array<string>} Sorted keys.
 */
function staffFacetKeys_(bucket, limit) {
  const list = Object.keys(bucket);
  list.sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); });
  return list.slice(0, limit || list.length);
}

/**
 * Distinct stations / departments / positions / shifts / statuses / types for
 * the filter bars and pickers, computed once from the packed index and cached
 * for 10 minutes per station scope.
 *
 * Replaces the old pattern of downloading every staff record just to build a
 * dropdown.
 *
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function getStaffFacets() {
  try {
    assertPermission_('viewStaff');
    const scope = currentStationScope_();
    const scopeKey = staffFilterNorm_(scope);
    const cached = cacheJsonGet_('staffFacets', scopeKey);
    if (cached) return { ok: true, data: cached };

    const packs = staffIndexPacks_();
    const stations = {}, departments = {}, positions = {}, shifts = {}, statuses = {}, types = {};
    let total = 0;
    for (let i = 0; i < packs.length; i++) {
      const p = staffPackParts_(packs[i]);
      if (scopeKey && staffFilterNorm_(p[3]) !== scopeKey) continue;
      total++;
      staffFacetAdd_(stations, p[3]);
      staffFacetAdd_(departments, p[4]);
      staffFacetAdd_(positions, p[5]);
      staffFacetAdd_(shifts, p[6]);
      staffFacetAdd_(statuses, p[8]);
      staffFacetAdd_(types, p[7]);
    }
    const allPositions = Object.keys(positions).length;
    const data = {
      scope: scope,
      total: total,
      stations: staffFacetKeys_(stations),
      departments: staffFacetKeys_(departments),
      positions: staffFacetKeys_(positions, 800),
      positionsTruncated: allPositions > 800,
      shifts: staffFacetKeys_(shifts),
      statuses: staffFacetKeys_(statuses),
      employmentTypes: staffFacetKeys_(types),
      generatedAt: Date.now()
    };
    cacheJsonPut_('staffFacets', data, 600, scopeKey);
    return { ok: true, data: data };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Compact staff records for selects, datalists and the org chart side panel.
 *
 * Unlike `getAllStaff` this returns only seven fields, is filtered server-side
 * and is capped (`STAFF_OPTIONS_MAX`), so a 50K-row database cannot produce a
 * multi-megabyte response.
 *
 * @param {{q: string, stationName: string, department: string, limit: number}=} query
 * @return {{ok: boolean, data?: {rows: Array, total: number, truncated: boolean}, error?: string}}
 */
function getStaffOptions(query) {
  try {
    assertPermission_('viewStaff');
    const opts = query || {};
    const limit = Math.min(STAFF_OPTIONS_MAX, Math.max(1, Number(opts.limit) || 500));
    const station = staffFilterNorm_(opts.stationName);
    const department = staffFilterNorm_(opts.department);
    const q = staffFilterNorm_(opts.q);
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const scope = staffFilterNorm_(currentStationScope_());

    const packs = staffIndexPacks_();
    const matched = [];
    for (let i = 0; i < packs.length; i++) {
      const p = staffPackParts_(packs[i]);
      if (scope && staffFilterNorm_(p[3]) !== scope) continue;
      if (station && staffFilterNorm_(p[3]) !== station) continue;
      if (department && staffFilterNorm_(p[4]) !== department) continue;
      if (tokens.length) {
        const hay = (p[0] + ' ' + p[1] + ' ' + p[2] + ' ' + p[5] + ' ' + p[13]).toLowerCase();
        let match = true;
        for (let t = 0; t < tokens.length; t++) {
          if (hay.indexOf(tokens[t]) < 0) { match = false; break; }
        }
        if (!match) continue;
      }
      matched.push(p);
    }
    matched.sort(function (a, b) {
      const x = staffFilterNorm_(a[2]);
      const y = staffFilterNorm_(b[2]);
      if (x < y) return -1;
      if (x > y) return 1;
      return String(a[0]) < String(b[0]) ? -1 : 1;
    });
    const total = matched.length;
    const rows = [];
    for (let i = 0; i < Math.min(total, limit); i++) {
      const row = staffPackToRow_(matched[i].join(STAFF_PACK_DELIM));
      rows.push({
        staffId: row.staffId, fullName: row.fullName, employeeCode: row.employeeCode,
        stationName: row.stationName, department: row.department, position: row.position,
        supervisor: row.supervisor, employmentStatus: row.employmentStatus,
        profilePhotoUrl: row.profilePhotoUrl
      });
    }
    return { ok: true, data: { rows: rows, total: total, truncated: total > limit, limit: limit } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Everything the shell needs after sign-in, in **one** round trip.
 *
 * Before this endpoint the boot sequence made 4-6 sequential server calls
 * (permissions, settings, station list, dashboard, staff cache). Each call is
 * a separate execution with its own spreadsheet open; folding them into one
 * execution removes most of the first-paint delay.
 *
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function getBootstrap() {
  try {
    assertPermission_('viewStaff');
    const started = Date.now();
    const me = currentUser_();

    let settings = null;
    try { const res = getApplicationSettings(); if (res && res.ok) settings = res.data; } catch (e) {}

    let facets = null;
    try { const res = getStaffFacets(); if (res && res.ok) facets = res.data; } catch (e) {}

    let directory = null;
    try {
      const res = getStaffPage({ page: 1, pageSize: STAFF_PAGE_DEFAULT_SIZE });
      if (res && res.ok) directory = res.data;
    } catch (e) {}

    // Only attach a CACHED dashboard. Computing the analytics here would delay
    // the first paint at 50K rows; the client calls getDashboardData right
    // after the shell is visible, and paints it progressively.
    let dashboard = null;
    try { dashboard = cacheJsonGet_('dashboard', dashboardFilterKey_({})); } catch (e) {}

    perfLog_('getBootstrap', started, 'directory=' + (directory ? directory.total : 0));
    return { ok: true, data: {
      user: me, settings: settings, facets: facets, directory: directory, dashboard: dashboard
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * JSON-text twin of `getBootstrap`.
 * @return {string} JSON text.
 */
function getBootstrapJson() {
  try { return JSON.stringify(getBootstrap()); }
  catch (e) { return JSON.stringify({ ok: false, error: 'Bootstrap could not be serialised: ' + e.message }); }
}

/**
 * Diagnostics for System Settings -> Run Health Check.
 * @return {Object} Index status.
 */
function staffIndexStatus_() {
  const props = perfScriptProperties_();
  const sheet = getSheet(SHEETS.STAFF_INDEX);
  const version = props.getProperty(STAFF_INDEX_VERSION_PROP) || '';
  const signature = props.getProperty(STAFF_INDEX_SIGNATURE_PROP) || '';
  const current = staffSheetSignature_();
  return {
    schema: STAFF_INDEX_SCHEMA,
    version: version,
    rows: Math.max(0, sheet.getLastRow() - 1),
    signature: signature,
    currentSignature: current,
    builtAt: Number(props.getProperty(STAFF_INDEX_BUILT_PROP) || 0),
    stale: version !== STAFF_INDEX_SCHEMA || signature !== current
  };
}

/**
 * Rebuilds the packed directory index. Available from System Settings and the
 * editor; run it after editing existing staff cells directly in the sheet.
 *
 * @return {{ok: boolean, data?: {rows: number, tookMs: number}, error?: string}}
 */
function rebuildStaffIndex() {
  try {
    assertPermission_('manageSettings');
    return { ok: true, data: rebuildStaffIndex_() };
  } catch (e) { return { ok: false, error: e.message }; }
}

