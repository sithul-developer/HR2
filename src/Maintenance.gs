/**
 * Maintenance.gs  -  Sheet health check used by System Settings.
 */

function runDatabaseHealthCheck() {
  try {
    assertPermission_('manageSettings');
    const report = {};
    Object.keys(SHEETS).forEach(k => {
      const name = SHEETS[k];
      const sh = getSheet(name);
      report[name] = {
        rows: Math.max(0, sh.getLastRow() - 1),
        cols: sh.getLastColumn(),
        expectedCols: (HEADERS[name] || []).length
      };
    });
    // Directory index diagnostics: `stale` means the Staff sheet changed
    // without the app (manual row/column edit) and the next directory request
    // will rebuild it. `rows` is the number of active staff records served.
    report.directoryIndex = staffIndexStatus_();
    return { ok: true, data: { report } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Invalidates every shared cache entry by advancing DATA_VERSION.
 *
 * Data is never lost - the caches are derived values and the spreadsheet stays
 * the source of truth. Useful after importing/restoring data outside the app
 * or when an administrator wants to force a fresh dashboard/facet build.
 *
 * @return {{ok: boolean, data?: {cleared: boolean, version: string}, error?: string}}
 */
function clearApplicationCache() {
  try {
    assertPermission_('manageSettings');
    const version = bumpDataVersion_();
    logAudit_('CACHE_CLEAR', 'System', 'DATA_VERSION', 'Caches cleared (version ' + version + ')');
    return { ok: true, data: { cleared: true, version: version } };
  } catch (e) { return { ok: false, error: e.message }; }
}
