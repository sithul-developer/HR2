/**
 * Api.gs  -  The single entry point for every browser call.
 *
 * The browser never calls a server function directly: `callServer()` in
 * JavaScript.html always goes through `api(name, args, token)`. The gateway
 *
 *   1. resolves the session token issued by `login()` (CacheService, 6 h),
 *   2. pins that account for the whole execution (`SESSION_USER_`),
 *   3. refuses anything that is not on the public allow-list,
 *   4. returns the same `{ok, data}` / `{ok: false, error}` envelopes the client
 *      already understands (a thrown error becomes `{ok:false,error}`).
 *
 * A missing/expired session answers `SESSION_EXPIRED`, which the client turns
 * into the login page.
 */

const SESSION_EXPIRED = 'SESSION_EXPIRED';

/**
 * Every endpoint the browser may call. Anything else - `setup`, the
 * `..._` helpers, `resetBrandLogo`, ... - stays editor-only.
 */
const PUBLIC_API_ = Object.freeze([
  'clearApplicationCache', 'clearOrgChartLink', 'createStaff', 'deleteApplicant', 'deleteApplicantCv',
  'deleteCareerRecord', 'deleteEducationRecord', 'deleteEvaluation', 'deleteKpiTemplate',
  'deleteTrainingRecord', 'deleteVacancy',
  'duplicateKpiTemplate', 'exportKpiEvaluation', 'exportOrgChartCsv', 'exportStaffCsv',
  'exportStaffList', 'exportTableDocument', 'getAllStaff', 'getApplicantCvUrl',
  'getApplicationSettings', 'getBrandLogo', 'getBootstrap', 'getBootstrapJson',
  'getCareerHistory', 'getCurrentUserPermissions', 'getDashboardData', 'getEducationRecords',
  'getFavicon', 'getKpiTemplate', 'getKpiTemplateForStaff',
  'getKpiTemplates', 'getKpiTemplateJson', 'getKpiTemplateForStaffJson',
  'getKpiTemplatesJson', 'getOrgChart', 'getOrgChartJson',
  'getPerformanceEvaluations', 'getProfilePhotoData', 'getProfilePhotos',
  'getReportPhotosBatch', 'getReportRemark', 'getReports',
  'getStaffById', 'getStaffFacets', 'getStaffMasterReport', 'getStaffOptions', 'getStaffPage', 'getStaffPageJson',
  'getTrainingRecords',
  'initializeDatabase', 'listApplicants', 'listUsers', 'listVacancies',
  'rebuildStaffIndex', 'resetFavicon', 'runDatabaseHealthCheck',
  'saveApplicant', 'saveApplicationSettings', 'saveBrandLogo',
  'saveCareerHistory', 'saveEducationRecord', 'saveFavicon', 'saveKpiTemplate',
  'saveOrgChartLink', 'savePerformanceEvaluation', 'saveReportRemark', 'saveTrainingRecord',
  'saveUser', 'saveVacancy', 'setDefaultKpiTemplate', 'updateStaff',
  'uploadApplicantCv', 'uploadProfilePhoto', 'changePassword'
]);

/**
 * @param {string} fnName Name of the server function.
 * @param {Array} args Positional arguments.
 * @param {string} token Session token from the browser (may be empty).
 * @return {{ok: boolean, data?: *, error?: string}} Envelope.
 */
function api(fnName, args, token) {
  const name = String(fnName || '');
  const list = Array.isArray(args) ? args : (args == null ? [] : [args]);
  try {
    /* ---------- endpoints that work before signing in ---------- */
    if (name === 'getLoginInfo') return getLoginInfo();
    if (name === 'login') return login(list[0]);
    if (name === 'setupPassword') return setupPassword(list[0]);
    if (name === 'logout') return logout(token);
    if (name === 'getBrandLogo') return getBrandLogo();
    if (name === 'getCurrentUserPermissions') {
      const session = resolveSession_(token);
      if (!session) return { ok: true, data: sessionFor_('') };
      SESSION_USER_ = sessionFor_(session.email);
      return { ok: true, data: SESSION_USER_ };
    }

    /* ---------- everything else needs a live session ---------- */
    const session = resolveSession_(token);
    if (!session) throw new Error(SESSION_EXPIRED);
    SESSION_USER_ = sessionFor_(session.email);
    if (!SESSION_USER_.permissions || !SESSION_USER_.permissions.viewStaff) throw new Error(SESSION_EXPIRED);
    if (PUBLIC_API_.indexOf(name) < 0) throw new Error('Unknown endpoint: ' + name);
    const scope = (typeof globalThis !== 'undefined') ? globalThis : this;
    const fn = scope[name];
    if (typeof fn !== 'function') throw new Error('Unknown endpoint: ' + name);
    return fn.apply(null, list);
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
