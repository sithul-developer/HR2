/**
 * Settings.gs  -  Evaluation weights, grade thresholds and alert windows.
 * Values are persisted as JSON inside the Config sheet. KPI templates live in
 * their own sheet (see Kpi.gs) because there can be many of them.
 */

function getAppSettings_() {
  return {
    weights: getConfigValue_('WEIGHTS') || DEFAULT_WEIGHTS,
    thresholds: getConfigValue_('THRESHOLDS') || DEFAULT_THRESHOLDS,
    alertDays: getConfigValue_('ALERT_DAYS') || DEFAULT_ALERT_DAYS,
    orgChart: {
      hqStations: orgHqStations_(),
      globalPositions: orgAllStationPositions_()
    }
  };
}

/**
 * Reads and parses one Config entry.
 * @param {string} key Config key.
 * @return {*} Parsed JSON value or null.
 */
/**
 * Whole Config sheet parsed once per execution (key -> parsed JSON value).
 * `getAppSettings_` used to read and parse the sheet three times per request,
 * and the dashboard read it again for ALERT_DAYS.
 *
 * @return {Object} Parsed config map.
 */
function configMap_() {
  if (PERF_EXEC_.configMap) return PERF_EXEC_.configMap;
  const map = {};
  const rows = readAllRows_(SHEETS.CONFIG);
  for (let i = 0; i < rows.length; i++) {
    const key = String(rows[i]['Key'] == null ? '' : rows[i]['Key']).trim();
    if (!key) continue;
    const raw = rows[i]['Value'];
    try { map[key] = JSON.parse(raw); } catch (e) { map[key] = raw; }
  }
  PERF_EXEC_.configMap = map;
  return map;
}

/**
 * Reads one Config entry.
 * @param {string} key Config key.
 * @return {*} Parsed JSON value or null.
 */
function getConfigValue_(key) {
  const map = configMap_();
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

/**
 * Inserts or updates a Config entry, storing the value as JSON.
 * @param {string} key Config key.
 * @param {*} value JSON-serialisable value.
 * @return {void}
 */
function upsertConfigValue_(key, value) {
  const now = new Date();
  const me = getEffectiveUserEmail_();
  const json = JSON.stringify(value);
  const row = findRowByPrimaryKey_(SHEETS.CONFIG, 'Key', key);
  if (row) {
    updateRowByIndex_(SHEETS.CONFIG, row.__row, { 'Value': json, 'Updated At': now, 'Updated By': me });
  } else {
    writeRow_(SHEETS.CONFIG, { 'Key': key, 'Value': json, 'Updated At': now, 'Updated By': me });
  }
  PERF_EXEC_.configMap = null;
}


function getApplicationSettings() {
  try {
    assertPermission_('viewStaff');
    const data = getAppSettings_();
    data.kpiTemplates = kpiTemplateSummaries_();
    data.kpiDefaultId = kpiDefaultId_(data.kpiTemplates);
    return { ok: true, data: data };
  }
  catch (e) { return { ok: false, error: e.message }; }
}

function saveApplicationSettings(settings) {
  try {
    assertPermission_('manageSettings');
    settings = settings || {};
    if (settings.weights) upsertConfigValue_('WEIGHTS', settings.weights);
    if (settings.thresholds) upsertConfigValue_('THRESHOLDS', settings.thresholds);
    if (settings.alertDays) upsertConfigValue_('ALERT_DAYS', settings.alertDays);
    if (settings.orgChart) {
      upsertConfigValue_(ORG_HQ_STATIONS_KEY, orgCleanList_(settings.orgChart.hqStations));
      upsertConfigValue_(ORG_ALL_STATION_POSITIONS_KEY, orgCleanList_(settings.orgChart.globalPositions));
    }
    return { ok: true, data: { saved: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}
