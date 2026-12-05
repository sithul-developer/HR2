/**
 * Reports.gs  -  Report queries, CSV export and saved report remarks.
 */

/**
 * Sortable report columns -> packed index positions.
 * Text columns are compared case-insensitively; dates are yyyy-MM-dd strings.
 */
const REPORT_SORT_INDEX = Object.freeze({
  fullName: 2,
  employeeCode: 1,
  stationName: 3,
  department: 4,
  position: 5,
  shift: 6,
  employmentType: 7,
  employmentStatus: 8,
  hireDate: 10,
  terminationDate: 18
});

/** Report type -> summary bucket (empty means a detail list). */
const REPORT_SUMMARY_BY = Object.freeze({
  'by-station': 'station',
  'by-status': 'status',
  'by-shift': 'shift',
  'by-position': 'position',
  'by-edu': 'education',
  'by-grade': 'grade'
});

/** Header label for each summary bucket. */
const REPORT_GROUP_LABELS = Object.freeze({
  station: 'Station',
  status: 'Status',
  shift: 'Shift',
  position: 'Position',
  education: 'Education level',
  grade: 'Performance grade'
});

/**
 * Shared report query over the packed directory index.
 *
 * Reads one column instead of the 29-column Staff sheet and supports:
 *   - station, status, shift and position filters
 *   - hire-date range (termination-date range for Turnover)
 *   - sorting by name, code, station, department, position, shift, type,
 *     status, hire date or termination date
 *   - detail reports (Staff List / New Hires / Turnover)
 *   - grouped summaries (station / status / shift / position / education /
 *     performance grade), counted over **all** matching records
 *
 * @param {Object} filters {reportType, stationName, status, shift, position,
 *                          startDate, endDate, sort, dir}
 * @param {number=} limit Maximum detail rows (0 = all).
 * @return {{rows: Array<Object>, total: number, groups: Array<Object>,
 *           groupBy: string, groupLabel: string, note: string,
 *           reportType: string, sort: string, dir: string}}
 */
function reportRows_(filters, limit) {
  filters = filters || {};
  const scope = staffFilterNorm_(currentStationScope_());
  const reportType = String(filters.reportType || 'staff-list');
  const summaryBy = REPORT_SUMMARY_BY[reportType] || '';
  const isTurnover = reportType === 'turnover';
  const station = staffFilterNorm_(filters.stationName);
  const status = staffFilterNorm_(filters.status);
  const shift = staffFilterNorm_(filters.shift);
  const position = staffFilterNorm_(filters.position);
  const start = String(filters.startDate || '').trim();
  const end = String(filters.endDate || '').trim();
  // Turnover's period is about leaving, not hiring.
  const dateIndex = isTurnover ? 18 : 10;
  const defaultTurnoverStatuses = isTurnover && !status
    ? { resigned: true, terminated: true }
    : null;

  const sortKey = Object.prototype.hasOwnProperty.call(REPORT_SORT_INDEX, String(filters.sort || ''))
    ? String(filters.sort) : 'fullName';
  const sortIndex = REPORT_SORT_INDEX[sortKey];
  const dir = String(filters.dir || '').toLowerCase() === 'desc' ? 'desc' : 'asc';
  const dateSort = sortKey === 'hireDate' || sortKey === 'terminationDate';

  const packs = staffIndexPacks_();
  const matched = [];
  const buckets = {};
  const visible = (summaryBy === 'grade' || summaryBy === 'education') ? new Set() : null;

  for (let i = 0; i < packs.length; i++) {
    const p = staffPackParts_(packs[i]);
    if (scope && staffFilterNorm_(p[3]) !== scope) continue;
    if (station && staffFilterNorm_(p[3]) !== station) continue;
    if (shift && staffFilterNorm_(p[6]) !== shift) continue;
    if (position && staffFilterNorm_(p[5]) !== position) continue;
    if (status) {
      if (staffFilterNorm_(p[8]) !== status) continue;
    } else if (defaultTurnoverStatuses && !defaultTurnoverStatuses[staffFilterNorm_(p[8])]) {
      continue;
    }
    const dateValue = String(p[dateIndex] || '');
    if (start && (!dateValue || dateValue < start)) continue;
    if (end && (!dateValue || dateValue > end)) continue;

    matched.push(p);
    if (visible) visible.add(p[0]);
    if (summaryBy && summaryBy !== 'grade' && summaryBy !== 'education') {
      const label = summaryBy === 'station' ? (p[3] || 'Unassigned')
        : summaryBy === 'status' ? (p[8] || 'Unspecified')
          : summaryBy === 'shift' ? (p[6] || 'Unassigned')
            : (p[5] || 'Unspecified');
      buckets[label] = (buckets[label] || 0) + 1;
    }
  }

  /* ---------- grouped summaries ---------- */
  let groups = [];
  let groupLabel = '';
  if (summaryBy) {
    if (summaryBy === 'grade' || summaryBy === 'education') {
      const analytics = dashboardAnalyticsCompute_(visible || new Set());
      const source = summaryBy === 'grade' ? analytics.byGrade : analytics.byEducationLevel;
      Object.keys(source || {}).forEach(function (label) { buckets[label] = source[label]; });
    }
    let groupSum = 0;
    Object.keys(buckets).forEach(function (label) { groupSum += buckets[label]; });
    groups = Object.keys(buckets).map(function (label) {
      return {
        label: label,
        count: buckets[label],
        percent: groupSum ? Math.round((buckets[label] / groupSum) * 1000) / 10 : 0
      };
    }).sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      return a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1;
    });
    groupLabel = REPORT_GROUP_LABELS[summaryBy] || 'Group';
  }

  /* ---------- detail rows ---------- */
  const rows = [];
  if (!summaryBy) {
    // Sorting is only needed for detail reports; summaries are grouped and
    // sorted by count, so this avoids an O(n log n) pass on 50K rows.
    matched.sort(function (a, b) {
      const x = dateSort ? String(a[sortIndex] || '') : staffFilterNorm_(a[sortIndex]);
      const y = dateSort ? String(b[sortIndex] || '') : staffFilterNorm_(b[sortIndex]);
      let compare = x < y ? -1 : (x > y ? 1 : 0);
      if (!compare) {
        const ax = String(a[0] || ''), by = String(b[0] || '');
        compare = ax < by ? -1 : (ax > by ? 1 : 0);
      }
      return dir === 'desc' ? -compare : compare;
    });
    const max = limit && limit > 0 ? limit : matched.length;
    const count = Math.min(matched.length, max);
    for (let i = 0; i < count; i++) {
      const row = staffPackToRow_(matched[i].join(STAFF_PACK_DELIM));
      row.hasPhoto = !!row.profilePhotoUrl;
      rows.push(row);
    }
  }

  let note = '';
  if (isTurnover) {
    note = 'Date range applies to the resignation/termination date. Without a status filter, only Resigned and Terminated records are shown.';
  } else if (reportType === 'new-hires') {
    note = 'Date range applies to the hire date.';
  }
  if (summaryBy === 'education') {
    note = 'Counts are education records - a staff member may have more than one.';
  } else if (summaryBy && !note) {
    note = 'Counts cover every matching record, not only the rows on screen.';
  }

  return {
    rows: rows,
    total: matched.length,
    groups: groups,
    groupBy: summaryBy,
    groupLabel: groupLabel,
    note: note,
    reportType: reportType,
    sort: sortKey,
    dir: dir
  };
}

/**
 * Report rows for the screen (capped at REPORT_MAX_ROWS) or for a document
 * export (`options.all`, capped at REPORT_EXPORT_MAX_ROWS).
 *
 * The screen cap keeps the table responsive; exports must not silently lose
 * rows just because only a page was rendered, so the export path fetches its
 * own rows from the server. CSV export is uncapped.
 *
 * @param {Object} filters Report filters.
 * @param {{all: boolean}=} options Export mode.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function getReports(filters, options) {
  try {
    assertPermission_('viewReports');
    const all = !!(options && options.all);
    const limit = all ? REPORT_EXPORT_MAX_ROWS : REPORT_MAX_ROWS;
    const result = reportRows_(filters, limit);
    return { ok: true, data: {
      rows: result.rows,
      total: result.total,
      returned: result.rows.length,
      truncated: !result.groupBy && result.total > result.rows.length,
      exportMode: all,
      limit: limit,
      groups: result.groups,
      groupBy: result.groupBy,
      groupLabel: result.groupLabel,
      note: result.note,
      reportType: result.reportType,
      sort: result.sort,
      dir: result.dir,
      totals: {}
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function exportStaffCsv(filters) {
  try {
    assertPermission_('exportCsv');
    const result = reportRows_(filters, 0);
    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
    const type = String((filters && filters.reportType) || 'staff-list').replace(/[^a-z0-9-]/gi, '');
    let headers;
    let lines;
    if (result.groupBy) {
      // A summary report exports its grouped counts, not an arbitrary detail list.
      headers = [result.groupLabel, 'Staff', 'Percent'];
      lines = [headers.join(',')];
      result.groups.forEach(function (group) {
        lines.push([group.label, group.count, group.percent].map(csvEscape_).join(','));
      });
    } else {
      const turnover = String((filters && filters.reportType) || '') === 'turnover';
      headers = ['Employee Code', 'Full Name', 'Station', 'Position', 'Shift', 'Type', 'Status',
        turnover ? 'Termination Date' : 'Hire Date', 'Phone', 'Email'];
      lines = [headers.join(',')];
      result.rows.forEach(function (row) {
        lines.push([row.employeeCode, row.fullName, row.stationName, row.position, row.shift,
          row.employmentType, row.employmentStatus,
          turnover ? row.terminationDate : row.hireDate, row.phone, row.email]
          .map(csvEscape_).join(','));
      });
    }
    return { ok: true, data: {
      csv: lines.join('\n'),
      filename: 'hr-report-' + type + '-' + stamp + '.csv',
      count: result.groupBy ? result.groups.length : result.rows.length,
      total: result.total
    }};
  } catch (e) { return { ok: false, error: e.message }; }
}
function csvEscape_(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function getReportRemark(reportType, filters) {
  try {
    assertPermission_('viewReports');
    const scope = scopeKey_(filters);
    const rows = readAllRows_(SHEETS.REMARKS).filter(r => r['Report Type'] === reportType && r['Scope Key'] === scope);
    return { ok: true, data: { remark: rows[0] || null } };
  } catch (e) { return { ok: false, error: e.message }; }
}
function saveReportRemark(reportType, filters, text) {
  try {
    assertPermission_('viewReports');
    const scope = scopeKey_(filters);
    const rows = readAllRows_(SHEETS.REMARKS).filter(r => r['Report Type'] === reportType && r['Scope Key'] === scope);
    const now = new Date();
    if (rows.length) {
      updateRowByIndex_(SHEETS.REMARKS, rows[0].__row, { 'Remark': text, 'Updated At': now });
      return { ok: true, data: { saved: true } };
    }
    writeRow_(SHEETS.REMARKS, {
      'Remark ID': Utilities.getUuid(), 'Report Type': reportType, 'Scope Key': scope,
      'Remark': text, 'Created At': now, 'Created By': getEffectiveUserEmail_(), 'Updated At': now
    });
    return { ok: true, data: { saved: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}
function scopeKey_(f) {
  f = f || {};
  // The first four fields match the original key, so remarks saved before the
  // shift/position filters were added still resolve.
  const parts = [f.startDate || '', f.endDate || '', f.stationName || '', f.status || ''];
  const shift = String(f.shift || '').trim();
  const position = String(f.position || '').trim();
  if (shift) parts.push('shift:' + shift);
  if (position) parts.push('position:' + position);
  return parts.join('|');
}
