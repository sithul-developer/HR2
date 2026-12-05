/**
 * OrgChart.gs  -  Organizational chart built from the Staff Master Profile.
 *
 * The hierarchy needs no extra sheet or column: every staff record points at its
 * manager through the free-text `Supervisor` column, which is matched against the
 * other staff records by
 *
 *   1. Staff ID          (STF-XXXXXXXX)
 *   2. Employee code     (unique only)
 *   3. Full name         (unique only)
 *   4. Position title    (same station first, then unique in the scope - HR
 *                         often stores "Station Manager" instead of a name)
 *   5. name prefix       ("Dara" -> "Dara Sok", unique only)
 *   6. Similar position  (one extra / missing word, e.g. "Retail Oil Business
 *                         Operations Manager" -> "Retail Business Operations
 *                         Manager"; rank words such as Assistant / Deputy / Head
 *                         block the match, and a tie stays unmatched)
 *
 * Position titles are also matched in both directions: a value without the
 * Acting / Interim prefix finds a record titled "Acting Station Manager", and a
 * record titled "Acting Station Manager" answers to "Station Manager".
 *
 * Rules that keep the chart drawable:
 *   - a record whose supervisor cannot be resolved becomes a top-level node and
 *     its supervisor text is reported in `stats.unmatched` so HR can fix it;
 *     `stats.unmatchedDetails` explains each value (ambiguous, outside the
 *     viewer's station scope, or unknown), lists the affected rows and offers
 *     the closest position titles as one-click links;
 *   - filtering by station / department hides records and re-attaches each
 *     remaining person to the nearest visible manager (hidden levels collapse);
 *     a station filter keeps the managers who oversee that station (head-office
 *     locations, or holders of an ORG_ALL_STATION_POSITIONS title) above it, so
 *     the Retail Oil Business Operations Manager stays on the chart;
 *   - Supervisor -> employee cycles are broken and reported (`node.cycle`), so
 *     the client always receives a finite tree;
 *   - the station scope of the signed-in user is always applied server-side,
 *     except that head-office records (ORG_HQ_STATIONS: QH, HQ, ...) are matched
 *     for every station and are charted above the station they manage; holders
 *     of a title in ORG_ALL_STATION_POSITIONS ("Retail Oil Business Operations
 *     Manager") are reached from every station even when their own Station Name
 *     is not an HQ location, and resolve before any station-local namesake.
 *
 * Position comparison ignores plural forms, common abbreviations ("Ops", "Mgr")
 * and filler words, so "Retail Oil Business Operation Manager" and
 * "Retail Oil Business Ops Manager" are the same title as the all-station role.
 *
 * Only people who are still on the payroll are charted: a record is skipped when
 * its boolean `Active` column is FALSE or its `Employment Status` reads Inactive,
 * Resigned or Terminated (see `orgIsActiveRow_`). A supervisor value that names
 * such a record is reported with reason `inactive`, so HR knows to reactivate the
 * record or pick another manager instead of hunting a "missing" name.
 */

/** Maximum affected rows / one-click suggestions sent per unmatched value. */
const ORG_DQ_MAX_ROWS_ = 8;
const ORG_DQ_MAX_SUGGESTIONS_ = 3;

/**
 * `Employment Status` values that take a staff record off the chart even when the
 * boolean `Active` column was never cleared. On Leave / Probation are still
 * employees, so they stay on the chart.
 * @type {Object}
 */
const ORG_INACTIVE_STATUSES_ = { inactive: true, resigned: true, terminated: true };

/**
 * Words that change a title's rank or scope. A supervisor value that differs
 * from a position only by one of them ("Assistant Station Manager" vs "Station
 * Manager") is never linked to that position.
 * @type {Object}
 */
const ORG_TITLE_GUARD_TOKENS_ = {
  acting: true, interim: true, assistant: true, deputy: true, associate: true,
  senior: true, junior: true, trainee: true, apprentice: true, intern: true,
  relief: true, shift: true, head: true, chief: true, lead: true, leader: true,
  primary: true, secondary: true, temporary: true
};

/**
 * Simplifications applied to every title word before titles are compared, so
 * abbreviations and plural / singular spellings of the same role line up:
 * "Operations", "Operation", "Ops" -> "operation"; "Mgr", "Managers" -> "manager".
 * @type {Object}
 */
const ORG_TITLE_TOKEN_FOLDS_ = {
  ops: 'operation', op: 'operation', oper: 'operation', operas: 'operation',
  mgr: 'manager', mgs: 'manager', mgmt: 'management', mgt: 'management',
  asst: 'assistant', snr: 'senior', jr: 'junior', dept: 'department'
};

/** Filler words ignored when building a folded title key. @type {Object} */
const ORG_TITLE_FOLD_STOP_WORDS_ = {
  and: true, the: true, of: true, for: true, a: true, an: true
};

/**
 * Full chart payload for the current user and filters.
 * @param {{stationName: (string|undefined), department: (string|undefined)}=} filters
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function getOrgChart(filters) {
  try {
    assertPermission_('viewStaff');
    return { ok: true, data: orgChartData_(filters) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * JSON-text twin of `getOrgChart()` - the sandboxed object channel can drop a
 * nested payload, a plain string always survives (same trick as Kpi.gs).
 * @param {Object=} filters Station / department filter.
 * @return {string} JSON text.
 */
function getOrgChartJson(filters) {
  try {
    return JSON.stringify(getOrgChart(filters));
  } catch (e) {
    return JSON.stringify({ ok: false, error: 'Org chart response could not be serialised: ' + e.message });
  }
}

/**
 * CSV of the chart rows (one row per visible staff record).
 * @param {Object=} filters Station / department filter.
 * @return {{ok: boolean, data?: {csv: string, filename: string, count: number}, error?: string}}
 */
function exportOrgChartCsv(filters) {
  try {
    assertPermission_('exportCsv');
    const data = orgChartData_(filters);
    const headers = ['Employee Code','Full Name','Position','Department','Station',
      'Reports To (record)','Chart Manager','Direct Reports','Level','Status','Email'];
    const lines = [headers.join(',')];
    data.nodes.forEach(function (n) {
      lines.push([
        n.employeeCode, n.name, n.position, n.department, n.stationName,
        n.supervisor, n.managerName, n.childCount, n.level + 1,
        n.employmentStatus, n.email
      ].map(csvEscape_).join(','));
    });
    return { ok: true, data: {
      csv: lines.join('\n'),
      filename: 'org-chart-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss') + '.csv',
      count: data.nodes.length
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Links a `Supervisor` value that cannot be matched automatically to a staff
 * member. The mapping is stored in the `Config` sheet and takes precedence over
 * name / position matching, so values such as "Station Attendant Team Leader 1"
 * can be resolved without editing the staff records.
 * @param {string} label Supervisor text as stored on the staff rows.
 * @param {string} staffId Target staff id (in the caller's scope, or a head-office manager).
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function saveOrgChartLink(label, staffId) {
  try {
    assertPermission_('updateStaff');
    const text = String(label == null ? '' : label).trim();
    const key = orgNormLabel_(text);
    if (!key) throw new Error('The supervisor value is empty.');
    const target = orgLinkTarget_(staffId);
    if (!orgIsActiveRow_(target)) {
      throw new Error('That staff record is not on the chart: its Status is "' +
        (String(target['Employment Status'] || '').trim() || 'Inactive') +
        '". Reactivate the record first, or link another person.');
    }
    const map = orgSupervisorMap_();
    map[key] = String(staffId);
    upsertConfigValue_(ORG_SUPERVISOR_MAP_KEY, map);
    logAudit_('UPDATE', 'OrgChart', key, 'Supervisor "' + text + '" linked to ' + target['Full Name']);
    return { ok: true, data: {
      label: text, key: key, staffId: String(staffId), staffName: target['Full Name']
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * A manual link may point at an in-scope person, a head-office manager, or the
 * holder of an all-station title - all of them are charted above the stations.
 * @param {string} staffId Target staff id.
 * @return {Object} The staff row.
 */
function orgLinkTarget_(staffId) {
  const row = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', String(staffId || ''));
  if (!row) throw new Error('Staff not found: ' + staffId);
  const station = row['Station Name'];
  if (!stationAllowed_(station) && !orgIsHqStation_(station) &&
      !orgPositionOverseesAll_(row['Position'])) {
    assertStation_(station, 'staff record');
  }
  return row;
}

/**
 * Removes a manual supervisor link created by `saveOrgChartLink()`.
 * @param {string} label Supervisor text.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function clearOrgChartLink(label) {
  try {
    assertPermission_('updateStaff');
    const text = String(label == null ? '' : label).trim();
    const key = orgNormLabel_(text);
    if (!key) throw new Error('The supervisor value is empty.');
    const map = orgSupervisorMap_();
    if (!map[key]) return { ok: true, data: { removed: false } };
    delete map[key];
    upsertConfigValue_(ORG_SUPERVISOR_MAP_KEY, map);
    logAudit_('UPDATE', 'OrgChart', key, 'Supervisor "' + text + '" link removed');
    return { ok: true, data: { removed: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Builds the whole chart model: visible nodes, root ids and statistics.
 * @param {Object=} filters Station / department filter.
 * @return {Object} Chart payload.
 */
function orgChartData_(filters) {
  filters = filters || {};
  const scope = currentStationScope_();
  // The full active set is kept so an unmatched value can be classified as
  // "outside your station scope" (on top of the scoped set used for matching).
  const staffRows = readAllRows_(SHEETS.STAFF)
    .filter(function (r) { return r['Staff ID']; });
  const activeRows = staffRows.filter(function (r) { return orgIsActiveRow_(r); });
  // Records that left (or were deactivated) are never charted, but they are kept
  // aside so an unmatched supervisor value can say "that person is inactive"
  // instead of the vaguer "unknown".
  const inactiveRows = staffRows.filter(function (r) { return !orgIsActiveRow_(r); });
  const hqStations = orgHqStations_();

  const allStationPositions = orgAllStationPositions_();
  const scopeIsHq = !!scope && orgIsHqStation_(scope, hqStations);
  const isHqRow = function (row) { return orgIsHqStation_(row['Station Name'], hqStations); };
  // Rows whose own Position is one of the ORG_ALL_STATION_POSITIONS titles
  // ("Retail Oil Business Operations Manager") oversee every station, so they
  // are matched for every viewer and are charted above the station they manage
  // even when their Station Name is not a configured head-office location.
  const allStationIds = {};
  activeRows.forEach(function (row) {
    if (orgPositionOverseesAll_(row['Position'], allStationPositions)) {
      allStationIds[String(row['Staff ID']).trim()] = true;
    }
  });

  const scopedRows = activeRows
    .filter(function (r) { return !scope || orgSame_(r['Station Name'], scope); });
  // A station-scoped viewer still needs the head-office managers and the
  // all-station role holders: they join the matching pool, and the ones who
  // manage somebody on screen become nodes. Dedupe so a row is charted once.
  const poolById = {};
  scopedRows.forEach(function (row) { poolById[String(row['Staff ID']).trim()] = row; });
  if (scope && !scopeIsHq) {
    activeRows.forEach(function (row) {
      const id = String(row['Staff ID']).trim();
      if (poolById[id]) return;
      if (isHqRow(row) || allStationIds[id]) poolById[id] = row;
    });
  }
  const records = Object.keys(poolById).map(function (id) { return orgRecord_(poolById[id]); });
  records.forEach(function (rec) {
    rec.hqStation = orgIsHqStation_(rec.stationName, hqStations);
    rec.allStationPost = !!allStationIds[rec.staffId];
    const raw = orgCleanSupervisor_(rec.supervisorRaw);
    rec.supervisorAllStations = !!raw && orgPositionOverseesAll_(raw, allStationPositions);
  });

  const index = orgIndexRecords_(records);
  const supervisorMap = orgSupervisorMap_();
  const resolved = orgResolveManagerIds_(records, index, supervisorMap);

  const stationFilter = orgNorm_(filters.stationName);
  const departmentFilter = orgNorm_(filters.department);
  // Global and head-office viewers chart every station; a station-scoped viewer
  // starts with their own station and gains the managers who oversee it.
  const baseHq = !scope || scopeIsHq;
  const scopeKey = orgNorm_(scope);
  const visible = {};
  records.forEach(function (rec) {
    const inScope = !scopeKey || orgNorm_(rec.stationName) === scopeKey;
    // Head-office rows and all-station roles from another station are only
    // charted when they manage somebody on screen (orgAddHqManagers_ below);
    // an all-station holder who works at the viewer's own station stays.
    if (!baseHq && !inScope && (rec.hqStation || rec.allStationPost)) return;
    if (stationFilter && orgNorm_(rec.stationName) !== stationFilter) return;
    if (departmentFilter && orgNorm_(rec.department) !== departmentFilter) return;
    visible[rec.staffId] = rec;
  });
  // Head-office managers join a station-scoped chart, and a station filter needs
  // them too: the filter hides every HQ row, which would otherwise drop the
  // Retail Oil Business Operations Manager from the station's chart.
  if (!baseHq || stationFilter) orgAddHqManagers_(visible, records, resolved.links);

  const children = {};
  const roots = [];
  const managerOf = {};
  Object.keys(visible).forEach(function (id) {
    let managerId = resolved.links[id] || '';
    let guard = 0;
    // A filtered-out manager collapses: keep walking up to the nearest person
    // still on screen, so a department chart still shows a proper tree.
    while (managerId && !visible[managerId] && guard++ < 200) {
      managerId = resolved.links[managerId] || '';
    }
    if (managerId && !visible[managerId]) managerId = '';
    if (managerId === id) managerId = '';
    managerOf[id] = managerId;
    if (managerId) (children[managerId] = children[managerId] || []).push(id);
    else roots.push(id);
  });

  Object.keys(children).forEach(function (id) {
    children[id].sort(function (a, b) { return orgNameCompare_(visible[a], visible[b]); });
  });

  // Breadth-first levels; a node whose chain was cut by the cycle guard is
  // promoted to a root so it can never disappear from the chart.
  const level = {};
  const visited = {};
  roots.forEach(function (id) { level[id] = 0; });
  const queue = roots.slice();
  let maxDepth = roots.length ? 1 : 0;
  while (queue.length) {
    const id = queue.shift();
    if (visited[id]) continue;
    visited[id] = true;
    (children[id] || []).forEach(function (kid) {
      level[kid] = (level[id] || 0) + 1;
      if (level[kid] + 1 > maxDepth) maxDepth = level[kid] + 1;
      queue.push(kid);
    });
  }
  Object.keys(visible).forEach(function (id) {
    if (level[id] === undefined) {
      level[id] = 0;
      roots.push(id);
    }
  });
  roots.sort(function (a, b) { return orgNameCompare_(visible[a], visible[b]); });
  if (Object.keys(visible).length) maxDepth = Math.max(maxDepth, 1);

  const unmatchedVisible = [];
  const unmatchedRecords = [];
  records.forEach(function (rec) {
    if (!visible[rec.staffId]) return;
    const raw = orgCleanSupervisor_(rec.supervisorRaw);
    if (raw && !resolved.matched[rec.staffId]) {
      unmatchedVisible.push(raw);
      unmatchedRecords.push(rec);
    }
  });
  const unmatched = orgUnique_(unmatchedVisible);
  // Diagnostics are only built when something is wrong: an "outside your scope"
  // index explains a cross-station value, the inactive index explains a value
  // that names somebody who has left.
  const unmatchedDetails = unmatched.length
    ? orgUnmatchedDetails_(unmatched, unmatchedRecords, index,
        scope ? orgIndexRecords_(activeRows.map(function (r) { return orgRecord_(r); })) : index,
        orgIndexRecords_(inactiveRows.filter(function (r) {
          return !scope || orgSame_(r['Station Name'], scope) || isHqRow(r);
        }).map(function (r) { return orgRecord_(r); })))
    : [];

  // Manual links that are actually in use on screen, so the panel can list and
  // remove them.
  const recordById = {};
  records.forEach(function (rec) { recordById[rec.staffId] = rec; });
  const manualLinks = [];
  const manualSeen = {};
  records.forEach(function (rec) {
    if (!visible[rec.staffId]) return;
    if (resolved.sources[rec.staffId] !== 'manual') return;
    const managerId = resolved.links[rec.staffId] || '';
    const manager = managerId ? recordById[managerId] : null;
    const label = orgCleanSupervisor_(rec.supervisorRaw);
    const key = orgNormLabel_(label);
    if (!key || manualSeen[key]) return;
    manualSeen[key] = true;
    manualLinks.push({
      label: label, key: key,
      staffId: managerId,
      staffName: manager ? manager.name : ''
    });
  });
  manualLinks.sort(function (a, b) { return a.label.localeCompare(b.label); });

  const nodes = Object.keys(visible).map(function (id) {
    const rec = visible[id];
    const managerId = managerOf[id] || '';
    return {
      staffId: rec.staffId,
      name: rec.name,
      employeeCode: rec.employeeCode,
      position: rec.position,
      department: rec.department,
      stationName: rec.stationName,
      hq: !!rec.hqStation,
      allStations: !!rec.allStationPost,
      employmentStatus: rec.employmentStatus,
      email: rec.email,
      photoUrl: rec.photoUrl,
      supervisor: rec.supervisorRaw,
      managerId: managerId,
      managerName: managerId && visible[managerId] ? visible[managerId].name : '',
      managerSource: managerId ? (resolved.sources[id] || '') : '',
      childCount: (children[id] || []).length,
      level: level[id] || 0,
      cycle: !!rec.cycle,
      cycleSelf: !!rec.selfSupervisor
    };
  }).sort(function (a, b) { return (a.level - b.level) || orgNameCompare_(a, b); });

  // Which records form a supervisor loop, and with whom - the data-quality
  // panel links straight to them so HR can correct the Supervisor cell.
  const cycleDetails = Object.keys(visible)
    .filter(function (id) { return visible[id].cycle; })
    .map(function (id) {
      const rec = visible[id];
      const peer = rec.cycleWith ? recordById[rec.cycleWith] : null;
      return {
        staffId: rec.staffId,
        name: rec.name,
        employeeCode: rec.employeeCode,
        position: rec.position,
        department: rec.department,
        stationName: rec.stationName,
        supervisor: rec.supervisorRaw,
        self: !!rec.selfSupervisor,
        peerId: peer ? peer.staffId : '',
        peerName: peer ? peer.name : '',
        peerSupervisor: peer ? peer.supervisorRaw : ''
      };
    })
    .sort(function (a, b) { return orgNameCompare_(a, b); });

  return {
    nodes: nodes,
    roots: roots,
    stats: {
      total: nodes.length,
      managers: nodes.filter(function (n) { return n.childCount > 0; }).length,
      topLevel: roots.length,
      maxDepth: maxDepth,
      unlinked: unmatched.length,
      unmatched: unmatched,
      unmatchedDetails: unmatchedDetails,
      manual: manualLinks.length,
      // Staff records kept off the chart because they are deactivated or have
      // left (Employment Status Inactive / Resigned / Terminated).
      inactive: inactiveRows.filter(function (r) {
        return !scope || orgSame_(r['Station Name'], scope);
      }).length,
      // "HQ / all stations" counter: head-office rows plus holders of an
      // all-station title (who may be based at a regular station).
      hq: nodes.filter(function (n) { return n.hq || n.allStations; }).length,
      cycle: nodes.filter(function (n) { return n.cycle; }).length,
      cycleDetails: cycleDetails
    },
    stationScope: scope,
    manualLinks: manualLinks,
    filters: {
      stations: orgUnique_(records.map(function (r) { return r.stationName; })),
      departments: orgUnique_(records.map(function (r) { return r.department; }))
    }
  };
}

/**
 * Adds the managers above the visible people, transitively, so a station-scoped
 * chart - and a company-wide chart filtered to one station - still shows the
 * head-office role that oversees the station. A manager qualifies when their
 * station is a head-office location or their own position is one of the
 * ORG_ALL_STATION_POSITIONS titles (the Retail Oil Business Operations Manager
 * stays above the station even if HQ is spelled differently in that row).
 * Hidden colleagues on the way up are skipped but do not stop the walk.
 * @param {Object} visible staffId -> record map, updated in place.
 * @param {Array<Object>} records Matching pool (includes every HQ record and
 *     every all-station role holder).
 * @param {Object} links Supervisor resolution map (staffId -> manager staffId).
 * @return {void}
 */
function orgAddHqManagers_(visible, records, links) {
  const byId = {};
  records.forEach(function (rec) { byId[rec.staffId] = rec; });
  const pending = Object.keys(visible);
  while (pending.length) {
    let id = pending.pop();
    let guard = 0;
    while (id && guard++ < 200) {
      const managerId = links[id] || '';
      const manager = managerId ? byId[managerId] : null;
      if (!manager || visible[managerId]) break;
      if (manager.hqStation || manager.allStationPost) {
        visible[managerId] = manager;
        pending.push(managerId);
        break;
      }
      id = managerId;   // hidden colleague: keep walking toward the head office
    }
  }
}

/**
 * Maps a Staff sheet row to the small shape the chart needs.
 * @param {Object} row Row from `readAllRows_(SHEETS.STAFF)`.
 * @return {Object} Chart record.
 */
function orgRecord_(row) {
  const name = String(row['Full Name'] || '').trim();
  return {
    staffId: String(row['Staff ID'] || '').trim(),
    name: name,
    normName: orgNorm_(name),
    employeeCode: String(row['Employee Code'] || '').trim(),
    position: String(row['Position'] || '').trim(),
    department: String(row['Department'] || '').trim(),
    stationName: String(row['Station Name'] || '').trim(),
    shift: String(row['Shift'] || '').trim(),
    employmentStatus: String(row['Employment Status'] || '').trim(),
    email: String(row['Email Address'] || '').trim(),
    photoUrl: String(row['Profile Photo URL'] || '').trim(),
    supervisorRaw: String(row['Supervisor'] || '').trim(),
    cycle: false
  };
}

/**
 * True when a `Staff Master Profile` row still belongs on the chart. The boolean
 * `Active` column is honoured (`FALSE`, `0` or `NO` means deactivated), and so is
 * `Employment Status`: a record marked Inactive, Resigned or Terminated is left
 * off even when nobody cleared its `Active` cell. A blank `Active` cell is treated
 * as active, and On Leave / Probation stay on the chart because those people are
 * still employees.
 * @param {Object} row Staff sheet row.
 * @return {boolean} True when the row may be charted and linked.
 */
function orgIsActiveRow_(row) {
  if (!row) return false;
  const flag = String(row['Active'] == null ? '' : row['Active']).trim().toLowerCase();
  if (flag === 'false' || flag === '0' || flag === 'no' || flag === 'n') return false;
  const status = String(row['Employment Status'] == null ? '' : row['Employment Status']).trim().toLowerCase();
  return !ORG_INACTIVE_STATUSES_[status];
}

/**
 * Lookup tables for supervisor matching.
 * @param {Array<Object>} records Chart records.
 * @return {{byId: Object, byIdNorm: Object, byCode: Object, byName: Object,
 *           byPosition: Object, byPositionAlias: Object, all: Array<Object>}}
 */
function orgIndexRecords_(records) {
  const byId = {};
  const byIdNorm = {};
  const byCode = {};
  const byName = {};
  const byPosition = {};
  // Positions that start with Acting / Interim, indexed under the substantive
  // title too, so "Station Manager" finds the person titled "Acting Station
  // Manager" (the exact-title index is always consulted first).
  const byPositionAlias = {};
  records.forEach(function (rec) {
    byId[rec.staffId] = rec;
    byIdNorm[orgNorm_(rec.staffId)] = rec;
    if (rec.employeeCode) {
      const code = orgNorm_(rec.employeeCode);
      (byCode[code] = byCode[code] || []).push(rec);
    }
    if (rec.normName) (byName[rec.normName] = byName[rec.normName] || []).push(rec);
    orgLabelKeys_(rec.position, false).forEach(function (key) {
      (byPosition[key] = byPosition[key] || []).push(rec);
    });
    const substantive = orgSubstantiveLabel_(rec.position);
    if (substantive) {
      orgLabelKeys_(substantive, false).forEach(function (key) {
        (byPositionAlias[key] = byPositionAlias[key] || []).push(rec);
      });
    }
  });
  return {
    byId: byId, byIdNorm: byIdNorm, byCode: byCode, byName: byName,
    byPosition: byPosition, byPositionAlias: byPositionAlias, all: records
  };
}

/**
 * Resolves every `Supervisor` string to a manager staff id.
 * @param {Array<Object>} records Chart records.
 * @param {Object} index Lookup tables from `orgIndexRecords_`.
 * @param {Object=} supervisorMap Manual label -> staff id links from Config.
 * @return {{links: Object, matched: Object, sources: Object, unmatched: Array<string>}} Id maps.
 */
function orgResolveManagerIds_(records, index, supervisorMap) {
  const links = {};
  const sources = {};
  const unmatched = [];
  const recordsById = {};
  records.forEach(function (rec) { recordsById[rec.staffId] = rec; });
  records.forEach(function (rec) {
    const raw = orgCleanSupervisor_(rec.supervisorRaw);
    if (!raw) return;
    const mappedId = supervisorMap ? String(supervisorMap[orgNormLabel_(raw)] || '') : '';
    if (mappedId && index.byId[mappedId]) {
      const target = index.byId[mappedId];
      if (target.staffId === rec.staffId) { rec.cycle = true; rec.selfSupervisor = true; return; }
      links[rec.staffId] = target.staffId;
      sources[rec.staffId] = 'manual';
      return;
    }
    const found = orgFindSupervisor_(raw, rec, index);
    if (!found) { unmatched.push(raw); return; }
    if (found.rec.staffId === rec.staffId) { rec.cycle = true; rec.selfSupervisor = true; return; }
    links[rec.staffId] = found.rec.staffId;
    sources[rec.staffId] = found.source;
  });
  const matched = {};
  Object.keys(links).forEach(function (id) { matched[id] = links[id]; });

  // Break Supervisor -> employee cycles (A reports to B, B reports to A):
  // every link on the loop is removed, so both people become top-level nodes.
  Object.keys(links).forEach(function (id) {
    const path = [];
    const seen = {};
    let cur = id;
    while (cur && links[cur]) {
      if (seen[cur]) {
        // Drop only the links that form the loop; a chain feeding into the
        // loop (A -> B, B <-> C) keeps its valid A -> B edge. Each member is
        // remembered with the peer it loops with, for the data-quality panel.
        const start = path.indexOf(cur);
        const loop = path.slice(start < 0 ? 0 : start);
        loop.forEach(function (x, i) {
          const record = recordsById[x];
          if (record) {
            record.cycle = true;
            record.cycleWith = loop[(i + 1) % loop.length];
          }
          delete links[x];
        });
        break;
      }
      seen[cur] = true;
      path.push(cur);
      cur = links[cur];
    }
  });
  records.forEach(function (rec) {
    if (matched[rec.staffId] && !links[rec.staffId]) rec.cycle = true;
  });
  return { links: links, matched: matched, sources: sources, unmatched: orgUnique_(unmatched) };
}

/**
 * @param {string} raw Supervisor text (already cleaned).
 * @param {Object} rec Record being linked (never to itself).
 * @param {Object} index Lookup tables.
 * @return {{rec: Object, source: string}|null} Manager + how it matched, or null.
 */
function orgFindSupervisor_(raw, rec, index) {
  const key = orgNorm_(raw);
  if (!key) return null;
  if (index.byId[raw]) return { rec: index.byId[raw], source: 'id' };
  if (index.byIdNorm[key]) return { rec: index.byIdNorm[key], source: 'id' };
  const codeHits = index.byCode[key];
  if (codeHits && codeHits.length === 1) return { rec: codeHits[0], source: 'code' };
  const nameHits = index.byName[key];
  if (nameHits && nameHits.length === 1) return { rec: nameHits[0], source: 'name' };
  // HR often writes the manager's job title ("Station Manager") instead of a
  // name; a same-station match disambiguates the identical titles per station.
  const positionHit = orgFindPositionManager_(raw, rec, index);
  if (positionHit) return positionHit;
  // A shortened name ("Dara" for "Dara Sok") is accepted only when it selects
  // exactly one other record - an ambiguous prefix stays unmatched.
  const prefix = index.all.filter(function (other) {
    return other.staffId !== rec.staffId && other.normName &&
      (other.normName.indexOf(key) === 0 || key.indexOf(other.normName) === 0);
  });
  if (prefix.length === 1) return { rec: prefix[0], source: 'prefix' };
  // Titles are often typed with one extra / missing word ("Retail Oil Business
  // Operations Manager" vs "Retail Business Operations Manager"). The same
  // station / shift / department narrowing applies, and a tie stays unmatched.
  const similar = orgFindSimilarPosition_(raw, rec, index);
  return similar ? { rec: similar, source: 'position-similar' } : null;
}

/**
 * Matches a supervisor value against staff position titles: the exact spellings
 * first (including the Acting / Interim alias), then records whose own position
 * carries an Acting / Interim prefix of the substantive title.
 * @param {string} raw Supervisor text.
 * @param {Object} rec Record being linked.
 * @param {Object} index Lookup tables.
 * @return {{rec: Object, source: string}|null} Manager + match source.
 */
function orgFindPositionManager_(raw, rec, index) {
  // A title configured as "oversees all stations" belongs above the stations, so
  // it is resolved against the all-station / HQ holders before any station-local
  // match (a same-named local holder must not steal the link).
  if (rec && rec.supervisorAllStations) {
    const hqExact = orgPickHqTitle_(raw, rec, index.byPosition || {});
    if (hqExact) return { rec: hqExact, source: 'position-hq' };
    const hqAlias = orgPickHqTitle_(raw, rec, index.byPositionAlias || {});
    if (hqAlias) return { rec: hqAlias, source: 'position-hq' };
    // The HQ record's own title may be spelled one word apart from the value.
    const hqSimilar = orgSimilarPositionCandidates_(raw, rec, index).filter(function (x) {
      return x.hqStation;
    });
    if (hqSimilar.length) {
      const picked = orgPickAmong_(hqSimilar, rec, function () { return true; });
      if (picked) return { rec: picked, source: 'position-hq' };
    }
    // The role may be based at a regular station (its Station Name is not one of
    // the configured HQ locations); the title itself still oversees every one.
    const allExact = orgPickAllStationTitle_(raw, rec, index.byPosition || {});
    if (allExact) return { rec: allExact, source: 'position-all' };
    const allAlias = orgPickAllStationTitle_(raw, rec, index.byPositionAlias || {});
    if (allAlias) return { rec: allAlias, source: 'position-all' };
    const allSimilar = orgSimilarPositionCandidates_(raw, rec, index).filter(function (x) {
      return x.allStationPost;
    });
    if (allSimilar.length) {
      const picked = orgPickAmong_(allSimilar, rec, function (x) {
        return orgSame_(x.stationName, rec.stationName);
      });
      if (picked) return { rec: picked, source: 'position-all' };
    }
  }
  const exact = orgPickPositionTitle_(raw, rec, index.byPosition || {});
  if (exact) return { rec: exact, source: 'position' };
  const alias = orgPickPositionTitle_(raw, rec, index.byPositionAlias || {});
  if (alias) return { rec: alias, source: 'position-alias' };
  return null;
}

/**
 * @param {string} raw Supervisor text.
 * @param {Object} rec Record being linked.
 * @param {Object} byPosition Title index (`orgNormLabel_` spelling -> records).
 * @return {Object|null} Manager record, or null when unknown / ambiguous.
 */
function orgPickPositionTitle_(raw, rec, byPosition) {
  const keys = orgLabelKeys_(raw, true);
  for (let i = 0; i < keys.length; i++) {
    const list = (byPosition[keys[i]] || []).filter(function (x) {
      return x.staffId !== rec.staffId;
    });
    if (!list.length) continue;
    const picked = orgPickPositionCandidate_(list, rec);
    if (picked) return picked;
    // This spelling was ambiguous (e.g. the title exists in another station
    // only); try the next, looser key before giving up.
  }
  return null;
}

/**
 * Head-office-only variant of `orgPickPositionTitle_`: an all-station title is
 * narrowed by shift / department among the HQ holders.
 * @param {string} raw Supervisor text.
 * @param {Object} rec Record being linked.
 * @param {Object} byPosition Title index.
 * @return {Object|null} HQ manager, or null when unknown / ambiguous.
 */
function orgPickHqTitle_(raw, rec, byPosition) {
  const keys = orgLabelKeys_(raw, true);
  for (let i = 0; i < keys.length; i++) {
    const list = (byPosition[keys[i]] || []).filter(function (x) {
      return x.staffId !== rec.staffId && x.hqStation;
    });
    if (!list.length) continue;
    const picked = orgPickAmong_(list, rec, function () { return true; });
    if (picked) return picked;
  }
  return null;
}

/**
 * All-station variant of `orgPickPositionTitle_`: only holders of a configured
 * all-station title are considered, so a station-local namesake cannot steal a
 * value such as "Retail Oil Business Operations Manager" when the role holder
 * works from a station that is not listed under ORG_HQ_STATIONS.
 * @param {string} raw Supervisor text.
 * @param {Object} rec Record being linked.
 * @param {Object} byPosition Title index.
 * @return {Object|null} All-station manager, or null when unknown / ambiguous.
 */
function orgPickAllStationTitle_(raw, rec, byPosition) {
  const keys = orgLabelKeys_(raw, true);
  for (let i = 0; i < keys.length; i++) {
    const list = (byPosition[keys[i]] || []).filter(function (x) {
      return x.staffId !== rec.staffId && x.allStationPost;
    });
    if (!list.length) continue;
    const picked = orgPickAmong_(list, rec, function (x) {
      return orgSame_(x.stationName, rec.stationName);
    });
    if (picked) return picked;
  }
  return null;
}

/**
 * Prefers the only holder of a title inside the employee's station; otherwise
 * accepts a title that is unique in the whole scope. Several holders in the
 * same station are narrowed down by the employee's shift, then department.
 * @param {Array<Object>} list Records holding the title.
 * @param {Object} rec Employee being linked.
 * @return {Object|null} Manager record, or null when ambiguous.
 */
function orgPickPositionCandidate_(list, rec) {
  return orgPickAmong_(list, rec, function (x) {
    return orgSame_(x.stationName, rec.stationName);
  });
}

/**
 * @param {Array<Object>} list Candidate records.
 * @param {Object} rec Employee being linked.
 * @param {function(Object): boolean} prefer Narrowing set inside the candidates.
 * @return {Object|null} Manager record, or null when ambiguous.
 */
function orgPickAmong_(list, rec, prefer) {
  const narrowed = list.filter(prefer);
  if (narrowed.length === 1) return narrowed[0];
  if (narrowed.length > 1) return orgNarrowByShiftDepartment_(narrowed, rec);
  return list.length === 1 ? list[0] : null;
}

/**
 * @param {Array<Object>} list Candidates that share the employee's station.
 * @param {Object} rec Employee being linked.
 * @return {Object|null} Manager record, or null when still ambiguous.
 */
function orgNarrowByShiftDepartment_(list, rec) {
  const shift = orgNorm_(rec.shift);
  if (shift) {
    const sameShift = list.filter(function (x) { return orgNorm_(x.shift) === shift; });
    if (sameShift.length === 1) return sameShift[0];
  }
  const department = orgNorm_(rec.department);
  if (department) {
    const sameDept = list.filter(function (x) { return orgNorm_(x.department) === department; });
    if (sameDept.length === 1) return sameDept[0];
  }
  return null;
}

/**
 * True when two job titles differ by exactly one extra / missing word
 * ("Retail Oil Business Operations Manager" vs "Retail Business Operations
 * Manager"). Words are folded first, so plural forms and common abbreviations
 * are equal rather than different. A differing rank word
 * (`ORG_TITLE_GUARD_TOKENS_`) or a one-word title makes them different, so
 * "Cashier" never matches "Head Cashier".
 * @param {*} a First title.
 * @param {*} b Second title.
 * @return {boolean} True when the titles are the same, one word apart.
 */
function orgTitlesSimilar_(a, b) {
  const tokensA = orgFoldTokens_(a);
  const tokensB = orgFoldTokens_(b);
  if (tokensA.length < 2 || tokensB.length < 2) return false;
  const setA = {};
  const setB = {};
  tokensA.forEach(function (token) { setA[token] = true; });
  tokensB.forEach(function (token) { setB[token] = true; });
  const missing = tokensA.filter(function (token) { return !setB[token]; });
  const extra = tokensB.filter(function (token) { return !setA[token]; });
  if (missing.length + extra.length !== 1) return false;
  return !ORG_TITLE_GUARD_TOKENS_[missing[0] || extra[0] || ''];
}

function orgSimilarPositionCandidates_(raw, rec, index) {
  if (orgFoldTokens_(raw).length < 2) return [];
  const hits = [];
  (index.all || []).forEach(function (other) {
    if (rec && other.staffId === rec.staffId) return;
    if (!orgTitlesSimilar_(raw, other.position)) return;
    hits.push(other);
  });
  return hits;
}

/**
 * @param {string} raw Supervisor text.
 * @param {Object} rec Record being linked.
 * @param {Object} index Lookup tables.
 * @return {Object|null} Manager record, or null when none / ambiguous.
 */
function orgFindSimilarPosition_(raw, rec, index) {
  const hits = orgSimilarPositionCandidates_(raw, rec, index);
  return hits.length ? orgPickPositionCandidate_(hits, rec) : null;
}

/**
 * Explains why one supervisor value stayed unmatched, so the client can tell
 * "two people fit this value" from "nothing in scope looks like this".
 * @param {string} raw Cleaned supervisor text.
 * @param {Object} rec Record that carries the value.
 * @param {Object} index Lookup tables of the records in scope.
 * @return {{reason: string, field: string, count: number}} `reason` is
 *     'ambiguous' or 'unknown'; `field` is 'name', 'code', 'position' or ''.
 */
function orgExplainUnmatched_(raw, rec, index) {
  const key = orgNorm_(raw);
  if (!key) return { reason: 'unknown', field: '', count: 0 };
  if (index.byId[raw] || index.byIdNorm[key]) return { reason: 'unknown', field: '', count: 0 };
  const others = function (list) {
    return (list || []).filter(function (x) { return x.staffId !== rec.staffId; });
  };
  const codeHits = others(index.byCode[key]);
  if (codeHits.length > 1) return { reason: 'ambiguous', field: 'code', count: codeHits.length };
  const nameHits = others(index.byName[key]);
  if (nameHits.length > 1) return { reason: 'ambiguous', field: 'name', count: nameHits.length };
  const keys = orgLabelKeys_(raw, true);
  let positionCount = 0;
  [index.byPosition || {}, index.byPositionAlias || {}].forEach(function (map) {
    keys.forEach(function (labelKey) {
      const list = others(map[labelKey]);
      if (list.length < 2 || orgPickPositionCandidate_(list, rec)) return;
      positionCount = Math.max(positionCount, list.length);
    });
  });
  const similar = orgSimilarPositionCandidates_(raw, rec, index);
  if (similar.length > 1 && !orgPickPositionCandidate_(similar, rec)) {
    positionCount = Math.max(positionCount, similar.length);
  }
  if (positionCount > 1) return { reason: 'ambiguous', field: 'position', count: positionCount };
  const prefix = (index.all || []).filter(function (other) {
    return other.staffId !== rec.staffId && other.normName &&
      (other.normName.indexOf(key) === 0 || key.indexOf(other.normName) === 0);
  });
  if (prefix.length > 1) return { reason: 'ambiguous', field: 'name', count: prefix.length };
  return { reason: 'unknown', field: '', count: 0 };
}

/**
 * @param {string} raw Supervisor text.
 * @param {Object} index Lookup tables (scoped, or every active record).
 * @return {boolean} True when any tier of the matcher would find a record.
 */
function orgSupervisorExists_(raw, index) {
  const key = orgNorm_(raw);
  if (!key) return false;
  if (index.byId[raw] || index.byIdNorm[key]) return true;
  if ((index.byCode[key] || []).length) return true;
  if ((index.byName[key] || []).length) return true;
  const keys = orgLabelKeys_(raw, true);
  const alias = index.byPositionAlias || {};
  for (let i = 0; i < keys.length; i++) {
    if ((index.byPosition[keys[i]] || []).length) return true;
    if ((alias[keys[i]] || []).length) return true;
  }
  if ((index.all || []).some(function (other) {
    return other.normName &&
      (other.normName.indexOf(key) === 0 || key.indexOf(other.normName) === 0);
  })) return true;
  return orgSimilarPositionCandidates_(raw, null, index).length > 0;
}

/**
 * Closest staff by shared job-title words, shown as one-click "likely match"
 * buttons in the data-quality panel. Two shared words are required.
 * @param {string} raw Supervisor text.
 * @param {Object} rec Record that carries the value (excluded).
 * @param {Object} index Lookup tables.
 * @param {number} limit Maximum suggestions.
 * @return {Array<Object>} `{staffId, name, position, stationName, department, score}`.
 */
function orgSuggestStaff_(raw, rec, index, limit) {
  const tokens = orgFoldTokens_(raw);
  if (tokens.length < 2) return [];
  const scored = [];
  (index.all || []).forEach(function (other) {
    if (rec && other.staffId === rec.staffId) return;
    const otherTokens = orgFoldTokens_(other.position);
    if (!otherTokens.length) return;
    const set = {};
    otherTokens.forEach(function (token) { set[token] = true; });
    const shared = tokens.filter(function (token) { return set[token]; }).length;
    if (shared < 2) return;
    scored.push({ rec: other, score: shared });
  });
  scored.sort(function (a, b) {
    return (b.score - a.score) || orgNameCompare_(a.rec, b.rec);
  });
  return scored.slice(0, limit || 3).map(function (hit) {
    return {
      staffId: hit.rec.staffId, name: hit.rec.name, position: hit.rec.position,
      stationName: hit.rec.stationName, department: hit.rec.department, score: hit.score
    };
  });
}

/**
 * Builds one client-facing data-quality entry per unmatched supervisor value.
 * @param {Array<string>} labels Unique labels, in display order.
 * @param {Array<Object>} unmatchedRecords Visible records carrying a label.
 * @param {Object} index Lookup tables of the records in scope.
 * @param {Object=} fullIndex Lookup tables of every active record (all stations).
 * @param {Object=} inactiveIndex Lookup tables of the in-scope records that are
 *     off the chart (deactivated, or Status Inactive / Resigned / Terminated).
 * @return {Array<Object>} Detail rows for the Org Chart side panel.
 */
function orgUnmatchedDetails_(labels, unmatchedRecords, index, fullIndex, inactiveIndex) {
  const groups = {};
  (unmatchedRecords || []).forEach(function (rec) {
    const key = orgNorm_(orgCleanSupervisor_(rec.supervisorRaw));
    if (!key) return;
    (groups[key] = groups[key] || []).push(rec);
  });
  return (labels || []).map(function (label) {
    const rows = groups[orgNorm_(label)] || [];
    const rec = rows[0] || orgRecord_({ 'Supervisor': label });
    const why = orgExplainUnmatched_(label, rec, index);
    const detail = {
      label: label,
      key: orgNormLabel_(label),
      reason: why.reason,
      field: why.field,
      candidates: why.count,
      outOfScope: false,
      rowCount: rows.length,
      rows: rows.slice(0, ORG_DQ_MAX_ROWS_).map(function (row) {
        return {
          staffId: row.staffId, name: row.name, employeeCode: row.employeeCode,
          stationName: row.stationName, department: row.department
        };
      }),
      suggestions: orgSuggestStaff_(label, rec, index, ORG_DQ_MAX_SUGGESTIONS_)
    };
    if (why.reason === 'unknown' && fullIndex && orgSupervisorExists_(label, fullIndex)) {
      // Found, but only outside the viewer's station scope - never name them.
      detail.reason = 'outOfScope';
      detail.outOfScope = true;
      detail.suggestions = [];
    }
    if (detail.reason === 'unknown' && inactiveIndex && orgSupervisorExists_(label, inactiveIndex)) {
      // The value names somebody whose record is off the chart (deactivated, or
      // Status Inactive / Resigned / Terminated). Saying "unknown" would send HR
      // looking for a name that is right there in the sheet.
      detail.reason = 'inactive';
      detail.inactive = true;
      detail.suggestions = [];
    }
    if (detail.reason === 'unknown' && orgPositionOverseesAll_(label)) {
      // The value is a configured all-station role (Retail Oil Business
      // Operations Manager) that no active staff record holds: the fix is data,
      // not matching, so say exactly that in the panel.
      detail.reason = 'allStationVacant';
      detail.allStationTitle = true;
    }
    return detail;
  });
}

/**
 * Normalises free text for comparisons: lower case, single spaces, trimmed.
 * @param {*} value Raw value.
 * @return {string} Normalised text.
 */
function orgNorm_(value) {
  return String(value == null ? '' : value).toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Normalises a job title: bracket notes and trailing punctuation are ignored,
 * so "Retail Business Development Manager (HQ)" and
 * "retail business development manager" compare equal.
 * @param {*} value Raw value.
 * @return {string} Normalised label.
 */
function orgNormLabel_(value) {
  let text = String(value == null ? '' : value);
  ['(', '['].forEach(function (mark) {
    const cut = text.indexOf(mark);
    if (cut >= 0) text = text.slice(0, cut);
  });
  return text.toLowerCase().replace(/[.,;:]+$/, '').replace(/\s+/g, ' ').trim();
}

/**
 * The substantive part of a job title - "Acting Station Manager" ->
 * "station manager". Empty when the title has no Acting / Interim prefix.
 * @param {*} value Position or supervisor text.
 * @return {string} Substantive label, or ''.
 */
function orgSubstantiveLabel_(value) {
  const base = orgNormLabel_(value);
  const stripped = base.replace(/^(acting|interim)\s+/, '').trim();
  return stripped && stripped !== base ? stripped : '';
}

/**
 * Every lookup key a job title can be found under: the exact label, the label
 * without an "Acting / Interim" prefix (supervisor side only), without a
 * "- qualifier" / ", qualifier", without a trailing number ("Team Leader 1")
 * and a word-sorted form ("Team Leader, Station Attendant" == "Station
 * Attendant Team Leader").
 * @param {*} value Position or supervisor text.
 * @param {boolean} withActingAlias True when matching a supervisor value.
 * @return {Array<string>} Unique lookup keys, most specific first.
 */
function orgLabelKeys_(value, withActingAlias) {
  const base = orgNormLabel_(value);
  if (!base) return [];
  const seeds = [base];
  if (withActingAlias) {
    const substantive = orgSubstantiveLabel_(value);
    if (substantive) seeds.push(substantive);
  }
  const variants = [];
  seeds.forEach(function (text) {
    variants.push(text);
    const noDash = text.replace(/\s[-–—]\s.*$/, '').trim();
    if (noDash && noDash !== text) variants.push(noDash);
    const noComma = text.replace(/\s*,.*$/, '').trim();
    if (noComma && noComma !== text) variants.push(noComma);
    const noNumber = text.replace(/\s+\d+$/, '').trim();
    if (noNumber && noNumber !== text) variants.push(noNumber);
  });
  variants.slice().forEach(function (text) {
    const tokens = orgLabelTokens_(text);
    if (tokens.length > 1) variants.push(tokens.sort().join(' '));
    // Plural / abbreviation insensitive spelling: "Retail Oil Business Operation
    // Manager" and "Retail Oil Business Ops Manager" share one folded key.
    const folded = orgFoldLabel_(text);
    if (folded) variants.push(folded);
  });
  const seen = {};
  const out = [];
  variants.forEach(function (key) {
    if (!key || seen[key]) return;
    seen[key] = true;
    out.push(key);
  });
  return out;
}

/**
 * @param {*} text Label text.
 * @return {Array<string>} Lower-case words without pure numbers.
 */
function orgLabelTokens_(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(function (token) { return token && !/^\d+$/.test(token); });
}

/**
 * Title words reduced to one comparable form: filler words dropped, plurals
 * folded to the singular and common abbreviations expanded. "Retail Oil Business
 * Operations Managers" and "Retail Oil Business Operation Mgr" both yield
 * ['retail','oil','busines','operation','manager'].
 * @param {*} value Position or supervisor text.
 * @return {Array<string>} Folded, de-duplicated, sorted tokens.
 */
function orgFoldTokens_(value) {
  const seen = {};
  const out = [];
  orgLabelTokens_(orgNormLabel_(value)).forEach(function (token) {
    let word = token;
    if (word.length > 3 && /s$/.test(word) && !/ss$/.test(word)) word = word.slice(0, -1);
    word = ORG_TITLE_TOKEN_FOLDS_[word] || word;
    if (!word || ORG_TITLE_FOLD_STOP_WORDS_[word] || seen[word]) return;
    seen[word] = true;
    out.push(word);
  });
  return out.sort();
}

/**
 * @param {*} value Position or supervisor text.
 * @return {string} Folded title key used by the position index.
 */
function orgFoldLabel_(value) {
  return orgFoldTokens_(value).join(' ');
}

/**
 * Cleans a `Supervisor` cell: drops a trailing "(position)" note and the
 * separators people type after a name.
 * @param {*} value Raw value.
 * @return {string} Clean supervisor name.
 */
function orgCleanSupervisor_(value) {
  let text = String(value == null ? '' : value);
  ['(', '['].forEach(function (mark) {
    const cut = text.indexOf(mark);
    if (cut >= 0) text = text.slice(0, cut);
  });
  return text.replace(/\s+/g, ' ').replace(/[\s,;\/]+$/, '').trim();
}

/**
 * @param {*} a Left value.
 * @param {*} b Right value.
 * @return {boolean} True when both are the same station / department label.
 */
function orgSame_(a, b) {
  return orgNorm_(a) === orgNorm_(b);
}

/**
 * Case-insensitive unique, sorted, non-empty strings.
 * @param {Array<*>} values Raw values.
 * @return {Array<string>} Unique labels.
 */
function orgUnique_(values) {
  const seen = {};
  const out = [];
  (values || []).forEach(function (v) {
    const text = String(v == null ? '' : v).trim();
    if (!text) return;
    const key = text.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push(text);
  });
  return out.sort(function (a, b) { return a.localeCompare(b); });
}

/**
 * @param {Object} a Chart record / node.
 * @param {Object} b Chart record / node.
 * @return {number} Name comparison used for siblings and roots.
 */
function orgNameCompare_(a, b) {
  return String((a && a.name) || '').localeCompare(String((b && b.name) || ''));
}

/**
 * Cleans a configured list: a JSON array or a comma / semicolon / line separated
 * string is accepted; blanks are dropped and duplicates removed.
 * @param {*} value Raw Config value.
 * @return {Array<string>} Cleaned list.
 */
function orgCleanList_(value) {
  if (Array.isArray(value)) {
    return orgUnique_(value.map(function (v) { return String(v == null ? '' : v); }));
  }
  if (typeof value === 'string') return orgUnique_(value.split(/[,;\r\n]+/));
  return [];
}

/**
 * @param {string} key Config key.
 * @param {Array<string>} fallback Default used when the key is not set.
 * @return {Array<string>} Configured list (empty when explicitly cleared).
 */
function orgListConfig_(key, fallback) {
  const value = getConfigValue_(key);
  return (value === null || value === undefined) ? (fallback || []).slice() : orgCleanList_(value);
}

/** @return {Array<string>} Head-office station / location names (QH, HQ, ...). */
function orgHqStations_() {
  return orgListConfig_(ORG_HQ_STATIONS_KEY, DEFAULT_HQ_STATIONS);
}

/** @return {Array<string>} Position titles that oversee every station. */
function orgAllStationPositions_() {
  return orgListConfig_(ORG_ALL_STATION_POSITIONS_KEY, DEFAULT_ALL_STATION_POSITIONS);
}

/**
 * @param {*} station Station / location name.
 * @param {Array<string>=} stations HQ list (defaults to the configured one).
 * @return {boolean} True when the station is a head-office location.
 */
function orgIsHqStation_(station, stations) {
  const key = orgNorm_(station);
  if (!key) return false;
  const list = stations || orgHqStations_();
  for (let i = 0; i < list.length; i++) {
    if (orgNorm_(list[i]) === key) return true;
  }
  return false;
}

/**
 * @param {*} raw Supervisor text.
 * @param {Array<string>=} positions Configured all-station positions.
 * @return {boolean} True when the value names one of those titles.
 */
function orgPositionOverseesAll_(raw, positions) {
  const list = positions || orgAllStationPositions_();
  if (!list.length) return false;
  const keys = orgLabelKeys_(raw, true);
  for (let i = 0; i < list.length; i++) {
    const configured = orgLabelKeys_(list[i], true);
    for (let k = 0; k < configured.length; k++) {
      if (keys.indexOf(configured[k]) >= 0) return true;
    }
    if (orgTitlesSimilar_(raw, list[i])) return true;
  }
  return false;
}

/**
 * @return {Object} Manual supervisor label -> staff id links (may be empty).
 */
function orgSupervisorMap_() {
  try {
    const value = getConfigValue_(ORG_SUPERVISOR_MAP_KEY);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) { return {}; }
}
