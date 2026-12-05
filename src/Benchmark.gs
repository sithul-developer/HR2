/**
 * Benchmark.gs  -  Real, on-sheet performance measurements (editor only).
 *
 * Nothing in this file is exposed to the browser (it is not on the API
 * allow-list). Run it from the Apps Script editor:
 *
 *   benchmarkApplication()                 // one round, includes the legacy baseline
 *   benchmarkApplication({ rounds: 3 })    // average the paged/search timings
 *   benchmarkApplication({ includeBaseline: false })  // skip the slow full read
 *
 * It logs a JSON report to Executions / Logger. The useful comparison is
 * `legacyGetAllStaff` (the old full-sheet read + map + transfer-sized payload)
 * versus `page1` (the new packed-index page read) on the SAME data in the SAME
 * execution. Timings depend on the spreadsheet and the Google account, so run
 * it on a 10K, 25K and 50K copy of the sheet if you need a scaling curve -
 * never quote numbers from another environment.
 *
 * The benchmark does not modify business data. It does rebuild the directory
 * index and advance DATA_VERSION (which only invalidates caches).
 */

/**
 * @param {{rounds: (number|undefined), includeBaseline: (boolean|undefined)}=} options
 * @return {Object} The report (also logged).
 */
function benchmarkApplication(options) {
  options = options || {};
  const rounds = Math.max(1, Math.min(5, Number(options.rounds) || 1));
  const includeBaseline = options.includeBaseline !== false;
  const previousSession = SESSION_USER_;

  // The public read endpoints assert permissions. In the editor there is no
  // web-app session, so build one for the deploying account (or a temporary
  // SYSTEM_ADMIN when that account is not in UserRoles).
  if (!SESSION_USER_ || !SESSION_USER_.permissions || !SESSION_USER_.permissions.viewStaff) {
    const email = getEffectiveUserEmail_();
    let session = sessionFor_(email);
    if (!session.permissions || !session.permissions.viewStaff) {
      session = {
        email: email || 'benchmark@local', name: 'Benchmark', role: ROLES.SYS_ADMIN,
        roleLabel: roleLabel_(ROLES.SYS_ADMIN), stationScope: '', globalScope: true,
        permissions: permissionsForRole_(ROLES.SYS_ADMIN), signedIn: true, canSwitchAccount: false
      };
    }
    SESSION_USER_ = session;
  }

  const timings = {};
  /** @param {string} key @param {Function} fn @param {number} repeat */
  function measure(key, fn, repeat) {
    const count = Math.max(1, repeat || 1);
    const started = Date.now();
    try {
      let value = null;
      for (let i = 0; i < count; i++) value = fn();
      timings[key] = { ms: Math.round((Date.now() - started) / count), ok: true };
      return value;
    } catch (e) {
      timings[key] = { ms: Date.now() - started, ok: false, error: e.message };
      return null;
    }
  }

  try {
    const index = measure('rebuildIndex', function () { return rebuildStaffIndex_(); });
    const page1 = measure('page1', function () { return getStaffPage({ page: 1, pageSize: 50 }); }, rounds);
    const page200 = measure('page200', function () { return getStaffPage({ page: 1, pageSize: 200 }); }, rounds);
    const search = measure('search', function () { return getStaffPage({ q: 'a', pageSize: 50 }); }, rounds);
    const filtered = measure('filterStation', function () {
      const facets = getStaffFacets();
      const station = facets.ok && facets.data.stations.length ? facets.data.stations[0] : '';
      return getStaffPage({ stationName: station, pageSize: 50 });
    }, rounds);

    // Cold dashboard: advance the data version so every derived cache misses.
    const dashboardCold = measure('dashboardCold', function () {
      bumpDataVersion_();
      return getDashboardData({});
    });
    const dashboardWarm = measure('dashboardWarm', function () { return getDashboardData({}); }, rounds);
    const bootstrap = measure('bootstrapWarm', function () { return getBootstrap(); }, rounds);

    let staffRows = 0;
    if (page1 && page1.ok) staffRows = page1.data.total;

    let profile = null;
    if (page1 && page1.ok && page1.data.rows.length) {
      const id = page1.data.rows[0].staffId;
      profile = measure('staffProfile', function () { return getStaffById(id); });
    }

    let baseline = null;
    if (includeBaseline) {
      // The legacy path: read the 29-column Staff sheet, map every row and
      // return the whole list. This is what the browser used to receive.
      baseline = measure('legacyGetAllStaff', function () { return getAllStaff(); });
      if (baseline && baseline.ok) {
        const legacyRows = (baseline.data && baseline.data.rows) || [];
        timings.legacyGetAllStaff.rows = legacyRows.length;
      }
    }

    const report = {
      at: new Date().toISOString(),
      rounds: rounds,
      staffRows: staffRows,
      indexRows: index ? index.rows : null,
      timings: timings,
      notes: [
        'All timings are milliseconds measured in this Apps Script execution.',
        'page1/page200/search/filter use the packed Staff Directory Index.',
        'legacyGetAllStaff is the old full-sheet path, kept for comparison only.',
        'dashboardCold advances DATA_VERSION; dashboardWarm is served from CacheService.',
        'For a scaling curve, run this on 10K / 25K / 50K copies of the spreadsheet.'
      ]
    };
    Logger.log('BENCHMARK\n' + JSON.stringify(report, null, 2));
    return report;
  } finally {
    SESSION_USER_ = previousSession;
  }
}
