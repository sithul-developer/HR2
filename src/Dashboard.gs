/**
 * Dashboard.gs  -  Aggregated HR metrics and chart series for the dashboard.
 */

/**
 * Dashboard.gs  -  Aggregated HR metrics and chart series for the dashboard.
 *
 * The old implementation walked the Staff, Performance and Education sheets in
 * full on every load, and `edu.filter()` called `staff.find()` for every
 * education record - O(n²) at 50K rows. It also read the Config sheet three
 * times. This version:
 *
 *   - takes staff data from the packed directory index (one column, no
 *     29-column read);
 *   - reads only the four Performance columns and three Education columns the
 *     counters need, once per execution;
 *   - builds one Map of the latest evaluation per staff member (O(n));
 *   - persists the aggregate per DATA_VERSION in Script Properties and the
 *     final filtered result in CacheService for five minutes.
 */

/** @type {Map<string,{score:number,grade:string,date:string}>|null} */
let DASHBOARD_PERF_MAP_ = null;

/**
 * @param {*} dateStr yyyy-MM-dd.
 * @param {number} days Offset in days.
 * @return {string} Shifted yyyy-MM-dd.
 */
function dashboardAddDays_(dateStr, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
  if (!match) return '';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  date.setDate(date.getDate() + Number(days || 0));
  return fastDateStr_(date);
}

/**
 * @param {*} dateStr yyyy-MM-dd.
 * @return {number|null} Years since the date, or null.
 */
function dashboardYearsSince_(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
  if (!match) return null;
  const start = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const days = (Date.now() - start.getTime()) / (1000 * 60 * 60 * 24);
  if (isNaN(days) || days < 0) return null;
  return days / 365.25;
}

/**
 * @param {string} dateStr yyyy-MM-dd.
 * @param {number} days Window length.
 * @param {string} today yyyy-MM-dd.
 * @return {boolean} True when the date falls inside [today, today+days].
 */
function dashboardInWindow_(dateStr, days, today) {
  if (!dateStr) return false;
  return dateStr >= today && dateStr <= dashboardAddDays_(today, days);
}

/**
 * Cache key for one dashboard filter combination. Shared by
 * `getDashboardData` and by `getBootstrap`, which only attaches a **cached**
 * dashboard so a cold analytics pass never blocks the first paint.
 *
 * @param {Object=} filters Dashboard filters.
 * @return {string} Stable key fragment.
 */
function dashboardFilterKey_(filters) {
  filters = filters || {};
  return [
    staffFilterNorm_(currentStationScope_()),
    staffFilterNorm_(filters.stationName),
    staffFilterNorm_(filters.employmentStatus),
    String(filters.startDate == null ? '' : filters.startDate).trim(),
    String(filters.endDate == null ? '' : filters.endDate).trim()
  ].join('|');
}

/**
 * Latest evaluation per staff member, built from four columns instead of the
 * whole 30-column Performance sheet.
 * @return {Map<string,Object>} staffId -> {score, grade, date} (or __partial).
 */
function dashboardPerfByStaff_() {
  if (DASHBOARD_PERF_MAP_) return DASHBOARD_PERF_MAP_;
  const ids = getColumnValues_(SHEETS.PERF, 'Staff ID');
  const dates = getColumnValues_(SHEETS.PERF, 'Evaluation Date');
  const scores = getColumnValues_(SHEETS.PERF, 'Total Score');
  const grades = getColumnValues_(SHEETS.PERF, 'Performance Grade');
  const count = Math.min(ids.length, dates.length, scores.length, grades.length);
  const map = new Map();
  if (count > DASHBOARD_MAX_SCAN_ROWS) {
    map.__partial = true;
    DASHBOARD_PERF_MAP_ = map;
    return map;
  }
  for (let i = 0; i < count; i++) {
    const id = String(ids[i][0] == null ? '' : ids[i][0]).trim();
    if (!id) continue;
    const date = fastDateStr_(dates[i][0]);
    const previous = map.get(id);
    if (previous && date < previous.date) continue;
    const rawScore = String(scores[i][0] == null ? '' : scores[i][0]).trim();
    const score = Number(rawScore);
    map.set(id, {
      date: date,
      score: isNaN(score) ? 0 : score,
      hasScore: rawScore !== '' && !isNaN(score),
      grade: String(grades[i][0] == null ? '' : grades[i][0]).trim()
    });
  }
  DASHBOARD_PERF_MAP_ = map;
  return map;
}

/**
 * Education level counts and certification expiries for the visible staff.
 * @param {Set<string>} visible Staff IDs in the current filter.
 * @return {{byEducationLevel: Object, certificationsExpiring: number, partial: boolean}}
 */
function dashboardEduStats_(visible) {
  const ids = getColumnValues_(SHEETS.EDUCATION, 'Staff ID');
  const levels = getColumnValues_(SHEETS.EDUCATION, 'Education Level');
  const expiries = getColumnValues_(SHEETS.EDUCATION, 'Certification Expiry Date');
  const count = Math.min(ids.length, levels.length, expiries.length);
  const byEducationLevel = {};
  let certificationsExpiring = 0;
  if (count > DASHBOARD_MAX_SCAN_ROWS) {
    return { byEducationLevel: byEducationLevel, certificationsExpiring: 0, partial: true };
  }
  const alertDays = getAlertDays_();
  const today = fastDateStr_(new Date());
  for (let i = 0; i < count; i++) {
    if (!visible.has(String(ids[i][0] == null ? '' : ids[i][0]).trim())) continue;
    const level = String(levels[i][0] == null ? '' : levels[i][0]).trim() || 'Unspecified';
    byEducationLevel[level] = (byEducationLevel[level] || 0) + 1;
    const expiry = fastDateStr_(expiries[i][0]);
    if (expiry && dashboardInWindow_(expiry, alertDays.cert, today)) certificationsExpiring++;
  }
  return { byEducationLevel: byEducationLevel, certificationsExpiring: certificationsExpiring, partial: false };
}

/**
 * Performance + education aggregate for a set of staff IDs.
 * @param {Set<string>} visible Staff IDs.
 * @return {Object} byGrade, byEducationLevel, avgPerformanceScore,
 *                  certificationsExpiring, partial.
 */
function dashboardAnalyticsCompute_(visible) {
  const perfMap = dashboardPerfByStaff_();
  const byGrade = {};
  let scoreSum = 0;
  let scoreCount = 0;
  perfMap.forEach(function (record, id) {
    if (!visible.has(id)) return;
    if (record.grade) byGrade[record.grade] = (byGrade[record.grade] || 0) + 1;
    if (record.hasScore) { scoreSum += record.score; scoreCount++; }
  });
  const edu = dashboardEduStats_(visible);
  return {
    byGrade: byGrade,
    byEducationLevel: edu.byEducationLevel,
    avgPerformanceScore: scoreCount ? Math.round((scoreSum / scoreCount) * 10) / 10 : 0,
    certificationsExpiring: edu.certificationsExpiring,
    partial: !!perfMap.__partial || !!edu.partial
  };
}

/**
 * Dashboard counters and chart series for the signed-in user and filters.
 *
 * Staff-level numbers and charts come from the packed directory index; the
 * evaluation/education aggregate is computed from column reads and cached per
 * DATA_VERSION. The finished payload is cached for five minutes per filter
 * combination, so the dashboard renders instantly after the first load.
 *
 * `partial: true` means one of the source sheets exceeded
 * DASHBOARD_MAX_SCAN_ROWS and the heavy charts were skipped rather than
 * risking an execution timeout.
 *
 * @param {{stationName: (string|undefined), employmentStatus: (string|undefined)}=} filters
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function getDashboardData(filters) {
  try {
    assertPermission_('viewStaff');
    const started = Date.now();
    filters = filters || {};

    const scope = currentStationScope_();
    const scopeKey = staffFilterNorm_(scope);
    const stationFilter = staffFilterNorm_(filters.stationName);
    const statusFilter = staffFilterNorm_(filters.employmentStatus);
    const cacheKey = dashboardFilterKey_(filters);
    const cached = cacheJsonGet_('dashboard', cacheKey);
    if (cached) return { ok: true, data: cached };

    const packs = staffIndexPacks_();
    const now = new Date();
    const today = fastDateStr_(now);
    const thirtyDaysAgo = fastDateStr_(new Date(now.getTime() - 30 * 24 * 3600 * 1000));
    const alertDays = getAlertDays_();

    const byStation = {}, byGender = {}, byShift = {}, byLOSBucket = {}, monthlyHiring = {};
    const visible = new Set();
    let total = 0, active = 0, probation = 0, newHires = 0;
    let losSum = 0, losCount = 0, contracts = 0, probationDue = 0;

    for (let i = 0; i < packs.length; i++) {
      const p = staffPackParts_(packs[i]);
      if (scopeKey && staffFilterNorm_(p[3]) !== scopeKey) continue;
      if (stationFilter && staffFilterNorm_(p[3]) !== stationFilter) continue;
      if (statusFilter && staffFilterNorm_(p[8]) !== statusFilter) continue;
      total++;
      visible.add(p[0]);
      if (p[8] === 'Active') active++;
      if (p[8] === 'Probation') probation++;
      const hire = p[10];
      if (hire && hire >= thirtyDaysAgo) newHires++;
      const years = dashboardYearsSince_(hire);
      if (years != null) {
        losSum += years;
        losCount++;
        const bucket = years < 1 ? '<1 yr' : years < 3 ? '1-3 yrs' : years < 5 ? '3-5 yrs' :
          years < 10 ? '5-10 yrs' : '10+ yrs';
        byLOSBucket[bucket] = (byLOSBucket[bucket] || 0) + 1;
        const month = hire.slice(0, 7);
        monthlyHiring[month] = (monthlyHiring[month] || 0) + 1;
      }
      const station = p[3] || 'Unassigned';
      byStation[station] = (byStation[station] || 0) + 1;
      const gender = p[9] || 'Unknown';
      byGender[gender] = (byGender[gender] || 0) + 1;
      const shift = p[6] || 'Unassigned';
      byShift[shift] = (byShift[shift] || 0) + 1;
      if (dashboardInWindow_(p[16], alertDays.contract, today)) contracts++;
      if (dashboardInWindow_(p[17], alertDays.probation, today)) probationDue++;
    }

    const unfiltered = !scopeKey && !stationFilter && !statusFilter;
    let analytics = null;
    if (unfiltered) {
      const saved = propsGetJson_('DASHBOARD_ANALYTICS');
      if (saved && saved.v === dataVersion_()) analytics = saved;
    }
    if (!analytics) {
      analytics = dashboardAnalyticsCompute_(visible);
      if (unfiltered) {
        analytics.v = dataVersion_();
        propsSetJson_('DASHBOARD_ANALYTICS', analytics);
      }
    }

    const monthlySorted = {};
    Object.keys(monthlyHiring).sort().slice(-12).forEach(function (key) {
      monthlySorted[key] = monthlyHiring[key];
    });

    const data = {
      metrics: {
        totalStaff: total,
        activeStaff: active,
        probation: probation,
        newHires: newHires,
        avgLengthOfServiceYears: losCount ? Math.round((losSum / losCount) * 10) / 10 : 0,
        avgPerformanceScore: analytics.avgPerformanceScore || 0,
        contractsExpiringSoon: contracts,
        certificationsExpiring: analytics.certificationsExpiring || 0,
        probationReviewsDue: probationDue,
        evaluationsDue: 0
      },
      charts: {
        byStation: byStation,
        byGender: byGender,
        byGrade: analytics.byGrade || {},
        byLengthOfService: byLOSBucket,
        byShift: byShift,
        byEducationLevel: analytics.byEducationLevel || {},
        monthlyHiring: monthlySorted
      },
      partial: !!analytics.partial,
      tookMs: Date.now() - started
    };
    cacheJsonPut_('dashboard', data, DASHBOARD_CACHE_TTL_SECONDS, cacheKey);
    perfLog_('getDashboardData', started, total + ' staff');
    return { ok: true, data: data };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Alert windows from Config (read through the memoised config map).
 * @return {Object} {contract, probation, evaluation, cert}
 */
function getAlertDays_() {
  const value = getConfigValue_('ALERT_DAYS');
  if (!value) return DEFAULT_ALERT_DAYS;
  try { return Object.assign({}, DEFAULT_ALERT_DAYS, value); }
  catch (e) { return DEFAULT_ALERT_DAYS; }
}
