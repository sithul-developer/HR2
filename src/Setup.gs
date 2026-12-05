/**
 * Setup.gs  -  First-run helpers.
 *
 * Run setup() once from the Apps Script editor (select "setup" in the function
 * dropdown, then Run) before you open the web app. It stores the spreadsheet
 * that holds the HR database in Script Properties, creates every sheet and
 * header on first run, and returns the spreadsheet / web app URLs.
 */

const SPREADSHEET_ID_PROPERTY = 'SPREADSHEET_ID';

/**
 * Returns the spreadsheet used by the app, creating one when nothing is
 * configured yet (no SPREADSHEET_ID property and no container spreadsheet).
 *
 * @return {SpreadsheetApp.Spreadsheet} The configured spreadsheet.
 */
function getOrCreateHrSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty(SPREADSHEET_ID_PROPERTY);

  if (!id) {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) id = active.getId();
  }
  if (!id) {
    const created = SpreadsheetApp.create('HR Staff Database');
    id = created.getId();
    Logger.log('Created spreadsheet "HR Staff Database" (' + id + ').');
  }
  props.setProperty(SPREADSHEET_ID_PROPERTY, id);
  return SpreadsheetApp.openById(id);
}

/**
 * One-time project bootstrap.
 *
 * Usage from the Apps Script editor:
 *   setup()                          -> reuse the bound spreadsheet or create one
 *   setup('1AbC...spreadsheetId')    -> use an existing spreadsheet
 *
 * @param {string=} spreadsheetId Optional ID of an existing spreadsheet.
 * @return {{spreadsheetId: string, spreadsheetUrl: string, adminEmail: string,
 *           webAppUrl: string, sheets: Array<string>}} Setup summary.
 */
function setup(spreadsheetId) {
  const props = PropertiesService.getScriptProperties();
  const explicit = String(spreadsheetId || '').trim();

  if (explicit) {
    SpreadsheetApp.openById(explicit); // fails fast when the script has no access
    props.setProperty(SPREADSHEET_ID_PROPERTY, explicit);
  } else if (!props.getProperty(SPREADSHEET_ID_PROPERTY)) {
    getOrCreateHrSpreadsheet_();
  }

  const initialized = initializeDatabase();
  if (!initialized.ok) throw new Error(initialized.error);

  const ss = getSpreadsheet();
  const summary = {
    spreadsheetId: ss.getId(),
    spreadsheetUrl: ss.getUrl(),
    adminEmail: getEffectiveUserEmail_() || '(unknown - open the web app instead)',
    webAppUrl: getWebAppUrl_() || '(not deployed yet - Deploy > New deployment > Web app)',
    sheets: Object.keys(SHEETS).map(function (key) { return SHEETS[key]; })
  };

  Logger.log(JSON.stringify(summary, null, 2));
  return summary;
}

/**
 * Current web app URL, or an empty string when the script is not deployed yet.
 *
 * @return {string} Deployment URL.
 */
function getWebAppUrl_() {
  try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
}

/**
 * Menu helper for bound spreadsheet usage: HR > Initialize database.
 * Ignored by standalone web app deployments.
 */
/** Editor-only break-glass helper when the only administrator is locked out. */

/**
 * Resets the password of an existing account. Run it from the Apps Script editor
 * (function dropdown → `resetAdminPassword`, arguments
 * `'admin@company.com', 'NewPass123'`). It is deliberately **not** on the web
 * API allow-list, so the browser can never call it.
 *
 * @param {string} email Account address.
 * @param {string} newPassword New password (min 8 characters, letter + number).
 * @return {{email: string, role: string, updated: boolean}} Summary.
 */
function resetAdminPassword(email, newPassword) {
  const address = String(email || '').toLowerCase().trim();
  const rec = getUserRecord_(address);
  if (!rec) throw new Error('No such user: ' + address);
  const problem = passwordProblem_(newPassword, address);
  if (problem) throw new Error(problem);
  setPasswordOnRow_(rec, String(newPassword));
  logAudit_('UPDATE', 'User', address, 'Password reset from the Apps Script editor');
  const summary = { email: address, role: rec['Role'] || '', updated: true };
  Logger.log(JSON.stringify(summary, null, 2));
  return summary;
}

/**
 * Menu helper for bound spreadsheet usage: HR > Initialize database.
 * Ignored by standalone web app deployments.
 */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('HR')
      .addItem('Initialize database', 'setup')
      .addItem('Run health check', 'runDatabaseHealthCheck')
      .addToUi();
  } catch (e) { /* not container-bound - ignore */ }
}
