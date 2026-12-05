/**
 * Auth.gs  -  User resolution, role-based permissions and audit logging.
 */

/**
 * Email of the account performing the action: the password session when there is
 * one, otherwise the Google account running the script (editor / setup()).
 * @return {string} Lower-case address, or ''.
 */
function getEffectiveUserEmail_() {
  if (SESSION_USER_ && SESSION_USER_.email) return String(SESSION_USER_.email).toLowerCase().trim();
  try { return String(Session.getActiveUser().getEmail() || '').toLowerCase().trim(); }
  catch (e) { return ''; }
}
/**
 * Per-execution user caches. `api()` resolves the session before every call and
 * `sessionFor_()` used to re-read UserRoles several times per request (login
 * alone read it four times: login, sessionFor_, permissions, audit).
 * @type {Array<Object>|null}
 */
let USER_ROWS_CACHE_ = null;
/** @type {Map<string, Object>|null} */
let USER_RECORD_CACHE_ = null;

/**
 * Drops both user caches - called by Database.gs after a UserRoles write.
 */
function authResetUserCache_() {
  USER_ROWS_CACHE_ = null;
  USER_RECORD_CACHE_ = null;
}

/**
 * @param {string} email Account address.
 * @return {Object|null} UserRoles row.
 */
function getUserRecord_(email) {
  if (!email) return null;
  const key = String(email).toLowerCase().trim();
  if (!USER_RECORD_CACHE_) {
    USER_RECORD_CACHE_ = new Map();
    const rows = getUserRows_();
    for (let i = 0; i < rows.length; i++) {
      const rowKey = String(rows[i]['Email'] || '').toLowerCase().trim();
      if (rowKey && !USER_RECORD_CACHE_.has(rowKey)) USER_RECORD_CACHE_.set(rowKey, rows[i]);
    }
  }
  return USER_RECORD_CACHE_.get(key) || null;
}

/**
 * Per-execution cache of the signed-in user, so a request that touches several
 * modules reads the UserRoles sheet once instead of once per permission check.
 * @type {Object|null}
 */
let CURRENT_USER_CACHE_ = null;

/**
 * The user resolved from the request's session token (set by `api()` in
 * Api.gs). When it is null the app falls back to the Google session, which is
 * what the editor and `setup()` use.
 * @type {Object|null}
 */
let SESSION_USER_ = null;

/**
 * Session payload for an email address - the single builder used by the
 * password sign-in and by the Google-session fallback.
 *
 * Fail-safes:
 *  - empty address          -> ANONYMOUS, no permissions;
 *  - email not in UserRoles -> UNAUTHORIZED, no permissions ... unless the
 *    UserRoles sheet has no rows at all, in which case the caller is granted
 *    SYSTEM_ADMIN so a brand-new installation can be bootstrapped;
 *  - Active = FALSE         -> deactivated, no permissions.
 *
 * @param {string} email Account address.
 * @return {Object} Session payload.
 */
function sessionFor_(email) {
  const address = String(email || '').toLowerCase().trim();
  if (!address) {
    return {
      email: '', name: 'Anonymous', role: 'ANONYMOUS', roleLabel: 'Not signed in',
      stationScope: '', globalScope: false, permissions: {}, signedIn: false,
      canSwitchAccount: true,
      warning: 'Sign in to access HR data.'
    };
  }
  const rec = getUserRecord_(address);
  if (!rec) {
    // Nothing configured yet: let the first visitor become the administrator.
    if (!getUserRows_().length) {
      return {
        email: address, name: address, role: ROLES.SYS_ADMIN, roleLabel: roleLabel_(ROLES.SYS_ADMIN),
        stationScope: '', globalScope: true, permissions: permissionsForRole_(ROLES.SYS_ADMIN),
        signedIn: true, canSwitchAccount: false, bootstrap: true,
        warning: 'No users are configured yet, so this account is granted SYSTEM_ADMIN. Create the real users in User Management.'
      };
    }
    return {
      email: address, name: address, role: 'UNAUTHORIZED', roleLabel: 'Not authorised',
      stationScope: '', globalScope: false, permissions: {}, signedIn: true,
      canSwitchAccount: true,
      warning: 'Your account is not authorised. Ask HR/Admin to add ' + address + ' in User Management.'
    };
  }
  if (String(rec['Active']).toLowerCase() === 'false') {
    return {
      email: address, name: rec['Display Name'] || address, role: rec['Role'] || ROLES.READ_ONLY,
      roleLabel: 'Deactivated', stationScope: '', globalScope: false, permissions: {},
      signedIn: true, canSwitchAccount: true,
      warning: 'Your account is deactivated. Contact HR/Admin.'
    };
  }
  const role = rec['Role'] || ROLES.READ_ONLY;
  const global = isGlobalRole_(role);
  const station = global ? '' : String(rec['Station Scope'] || '').trim();
  return {
    email: address,
    name: rec['Display Name'] || address,
    role: role,
    roleLabel: roleLabel_(role),
    stationScope: station,
    globalScope: global,
    permissions: permissionsForRole_(role),
    signedIn: true,
    canSwitchAccount: false,
    hasPassword: !!String(rec['Password Hash'] || ''),
    warning: (!global && !station)
      ? 'No station is assigned to your account yet, so you can see every station. Ask HR/Admin to set your station.'
      : ''
  };
}

/**
 * Payload for the Google account running the script (editor / `setup()`).
 * The web app itself signs in with email + password through `login()`.
 * @return {{ok: boolean, data: Object}} Session payload.
 */
function getCurrentUserPermissions() {
  return { ok: true, data: sessionFor_(getEffectiveUserEmail_()) };
}

/**
 * @return {Array<Object>} Rows of the UserRoles sheet that carry an email.
 */
function getUserRows_() {
  if (!USER_ROWS_CACHE_) {
    USER_ROWS_CACHE_ = readAllRows_(SHEETS.USERS).filter(function (r) { return r['Email']; });
  }
  return USER_ROWS_CACHE_;
}

/**
 * @param {string} role Role constant.
 * @return {boolean} True for roles that see every station.
 */
function isGlobalRole_(role) {
  return role === ROLES.SYS_ADMIN || role === ROLES.HR_ADMIN;
}

/**
 * @param {string} role Role constant.
 * @return {string} Human readable role name for the header pill.
 */
function roleLabel_(role) {
  switch (role) {
    case ROLES.SYS_ADMIN: return 'System Admin';
    case ROLES.HR_ADMIN: return 'HR Admin';
    case ROLES.DEPT_MGR: return 'Department Manager';
    case ROLES.EVALUATOR: return 'Evaluator';
    case ROLES.READ_ONLY: return 'Read only';
    default: return String(role || '—');
  }
}

/**
 * The signed-in user, resolved once per execution.
 * @return {Object} Session payload (see sessionFor_).
 */
function currentUser_() {
  if (SESSION_USER_) return SESSION_USER_;
  if (!CURRENT_USER_CACHE_) CURRENT_USER_CACHE_ = getCurrentUserPermissions().data || {};
  return CURRENT_USER_CACHE_;
}

/**
 * Station filter for the signed-in user: '' means every station (a global role,
 * or a scoped role with no station set yet), otherwise the station to show.
 * @return {string} Station name or ''.
 */
function currentStationScope_() {
  const me = currentUser_();
  if (me.globalScope) return '';
  return String(me.stationScope || '').trim();
}

/**
 * @param {string} station Station name of the record.
 * @return {boolean} True when the signed-in user may see that station.
 */
function stationAllowed_(station) {
  const scope = currentStationScope_();
  if (!scope) return true;
  return String(station || '').trim().toLowerCase() === scope.toLowerCase();
}

/**
 * Guard for writes: throws unless the station is inside the user's scope.
 * @param {string} station Station name being written.
 * @param {string=} what Label for the error message.
 */
function assertStation_(station, what) {
  if (stationAllowed_(station)) return;
  throw new Error('Permission denied: ' + (what || 'record') + ' belongs to another station (' +
    (station || '—') + '). Ask HR/Admin to change your station in User Management.');
}

/**
 * Loads a staff row and asserts it is inside the user's station scope.
 * @param {string} staffId Staff ID.
 * @return {Object} The staff row.
 */
function assertStaffInScope_(staffId) {
  const staff = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', String(staffId || ''));
  if (!staff) throw new Error('Staff not found: ' + staffId);
  assertStation_(staff['Station Name'], 'staff record');
  return staff;
}

/* ---------- password sign-in ---------- */

/**
 * @param {Array<number>} bytes Digest bytes.
 * @return {string} Lower-case hex.
 */
function bytesToHex_(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    let b = Number(bytes[i]);
    if (b < 0) b += 256;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

/**
 * @return {string} 32 random hex characters used as the per-account salt.
 */
function makeSalt_() {
  const seed = Utilities.getUuid() + ':' + new Date().getTime() + ':' + Math.random();
  return bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed)).slice(0, 32);
}

/**
 * Salted, stretched SHA-256. The iteration count slows a brute-force attack on a
 * leaked sheet without a noticeable delay for a human signing in.
 *
 * @param {string} password Plain password.
 * @param {string} salt Stored salt.
 * @return {string} Hex digest.
 */
function hashPassword_(password, salt) {
  let value = salt + ':' + password;
  for (let i = 0; i < PASSWORD_HASH_ROUNDS; i++) {
    value = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value + ':' + salt));
  }
  return value;
}

/**
 * @param {string} password Candidate password.
 * @param {string=} email Account address (must not be the password).
 * @return {string} Empty when acceptable, otherwise the message to show.
 */
function passwordProblem_(password, email) {
  const value = String(password || '');
  if (value.length < PASSWORD_MIN_LENGTH) return 'The password must be at least ' + PASSWORD_MIN_LENGTH + ' characters.';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return 'Use at least one letter and one number.';
  if (email && value.toLowerCase() === String(email).toLowerCase()) return 'The password cannot be the email address.';
  return '';
}

/**
 * Writes a fresh salt + hash onto a UserRoles row (the password itself is never
 * stored).
 * @param {Object} row UserRoles row (from readAllRows_, carries `__row`).
 * @param {string} password Plain password.
 */
function setPasswordOnRow_(row, password) {
  ensureUserColumns_();
  const salt = makeSalt_();
  updateRowByIndex_(SHEETS.USERS, row.__row, {
    'Password Salt': salt,
    'Password Hash': hashPassword_(password, salt),
    'Password Updated At': new Date()
  });
}

/**
 * @param {string} email Account address.
 * @return {string} New session token (kept in the script cache for 6 h).
 */
function createSession_(email) {
  const token = Utilities.getUuid().replace(/-/g, '') +
    bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid())).slice(0, 8);
  try {
    CacheService.getScriptCache().put(SESSION_CACHE_PREFIX + token,
      JSON.stringify({ email: String(email || '').toLowerCase().trim(), at: new Date().getTime() }),
      SESSION_TTL_SECONDS);
  } catch (e) { throw new Error('Could not start a session: ' + e.message); }
  return token;
}

/**
 * @param {string} token Session token from the browser.
 * @return {{email: string, token: string}|null} Session, or null when unknown/expired.
 */
function resolveSession_(token) {
  const key = String(token || '').trim();
  if (!key) return null;
  let raw = null;
  try { raw = CacheService.getScriptCache().get(SESSION_CACHE_PREFIX + key); } catch (e) { return null; }
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || !data.email) return null;
    return { email: String(data.email).toLowerCase().trim(), token: key };
  } catch (e) { return null; }
}

/**
 * @param {string} token Session token to forget.
 */
function destroySession_(token) {
  const key = String(token || '').trim();
  if (!key) return;
  try { CacheService.getScriptCache().remove(SESSION_CACHE_PREFIX + key); } catch (e) {}
}

/**
 * @param {string} email Account address.
 * @return {number} Failed sign-ins inside the lock window.
 */
function loginFailures_(email) {
  try {
    const raw = CacheService.getScriptCache().get(LOGIN_FAIL_PREFIX + email);
    return raw ? (Number(raw) || 0) : 0;
  } catch (e) { return 0; }
}

/**
 * @param {string} email Account address.
 */
function noteLoginFailure_(email) {
  try {
    CacheService.getScriptCache().put(LOGIN_FAIL_PREFIX + email,
      String(loginFailures_(email) + 1), LOGIN_LOCK_SECONDS);
  } catch (e) {}
}

/**
 * @param {string} email Account address.
 */
function clearLoginFailures_(email) {
  try { CacheService.getScriptCache().remove(LOGIN_FAIL_PREFIX + email); } catch (e) {}
}

/**
 * What the login page needs to know before anybody signs in.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function getLoginInfo() {
  try {
    const rows = getUserRows_();
    const anyPassword = rows.some(function (r) { return String(r['Password Hash'] || ''); });
    const admins = rows.filter(function (r) {
      return (r['Role'] || '') === ROLES.SYS_ADMIN && String(r['Active']).toLowerCase() !== 'false';
    });
    return { ok: true, data: {
      firstRun: rows.length === 0,
      needsPasswordSetup: rows.length > 0 && !anyPassword,
      adminEmails: admins.map(function (r) { return String(r['Email'] || '').toLowerCase(); }),
      sessionHours: Math.round(SESSION_TTL_SECONDS / 3600)
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * First-run / migration helper used by the login page.
 *
 * While no account has a password yet, an existing active SYSTEM_ADMIN may claim
 * its account by choosing one; on a brand-new installation the first email
 * becomes the SYSTEM_ADMIN. Once any password exists this endpoint refuses, so
 * it can never be used to take over an account.
 *
 * @param {Object} payload `{email, password}`.
 * @return {{ok: boolean, data?: {token: string, user: Object}, error?: string}}
 */
function setupPassword(payload) {
  try {
    payload = payload || {};
    const email = String(payload.email || '').toLowerCase().trim();
    const password = String(payload.password || '');
    const rows = getUserRows_();
    const anyPassword = rows.some(function (r) { return String(r['Password Hash'] || ''); });
    if (anyPassword) throw new Error('A password is already configured - sign in normally.');
    if (!email) throw new Error('Email is required.');
    const problem = passwordProblem_(password, email);
    if (problem) throw new Error(problem);

    const rec = getUserRecord_(email);
    if (!rec) {
      if (rows.length) throw new Error('Unknown account: ' + email);
      writeRow_(SHEETS.USERS, {
        'Email': email, 'Display Name': email, 'Role': ROLES.SYS_ADMIN,
        'Station Scope': '', 'Active': true
      });
      setPasswordOnRow_(getUserRecord_(email), password);
      logAudit_('CREATE', 'User', email, 'First administrator created from the login page');
    } else {
      if ((rec['Role'] || '') !== ROLES.SYS_ADMIN) throw new Error('Only an active SYSTEM_ADMIN can set the first password.');
      if (String(rec['Active']).toLowerCase() === 'false') throw new Error('This account is deactivated.');
      setPasswordOnRow_(rec, password);
      logAudit_('UPDATE', 'User', email, 'Password set from the login page');
    }
    return { ok: true, data: { token: createSession_(email), user: sessionFor_(email) } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Email + password sign-in.
 * @param {Object} payload `{email, password}`.
 * @return {{ok: boolean, data?: {token: string, user: Object}, error?: string}}
 */
function login(payload) {
  try {
    payload = payload || {};
    const email = String(payload.email || '').toLowerCase().trim();
    const password = String(payload.password || '');
    if (!email || !password) throw new Error('Email and password are required.');
    if (loginFailures_(email) >= LOGIN_MAX_ATTEMPTS) {
      throw new Error('Too many failed attempts. Try again in ' + Math.round(LOGIN_LOCK_SECONDS / 60) + ' minutes.');
    }
    const rec = getUserRecord_(email);
    if (!rec) { noteLoginFailure_(email); throw new Error('Email or password is incorrect.'); }
    if (String(rec['Active']).toLowerCase() === 'false') throw new Error('This account is deactivated.');
    const hash = String(rec['Password Hash'] || '');
    if (!hash) throw new Error('This account has no password yet. Ask HR/Admin to set one.');
    if (hashPassword_(password, String(rec['Password Salt'] || '')) !== hash) {
      noteLoginFailure_(email);
      throw new Error('Email or password is incorrect.');
    }
    clearLoginFailures_(email);
    const user = sessionFor_(email);
    if (!user.permissions || !user.permissions.viewStaff) {
      throw new Error('This account has no access role. Contact HR/Admin.');
    }
    const token = createSession_(email);
    logAudit_('LOGIN', 'User', email, 'Password sign-in');
    return { ok: true, data: { token: token, user: user } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * @param {string} token Session token to revoke.
 * @return {{ok: boolean, data: Object}}
 */
function logout(token) {
  destroySession_(token);
  SESSION_USER_ = null;
  return { ok: true, data: { signedOut: true } };
}

/**
 * Self-service password change for the signed-in user.
 * @param {Object} payload `{currentPassword, newPassword}`.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function changePassword(payload) {
  try {
    const me = currentUser_();
    if (!me.email) throw new Error('Sign in first.');
    payload = payload || {};
    const rec = getUserRecord_(me.email);
    if (!rec) throw new Error('Account not found.');
    const hash = String(rec['Password Hash'] || '');
    if (!hash) throw new Error('This account has no password yet - ask HR/Admin to set one.');
    if (hashPassword_(String(payload.currentPassword || ''), String(rec['Password Salt'] || '')) !== hash) {
      throw new Error('The current password is incorrect.');
    }
    const problem = passwordProblem_(String(payload.newPassword || ''), me.email);
    if (problem) throw new Error(problem);
    setPasswordOnRow_(rec, String(payload.newPassword));
    logAudit_('UPDATE', 'User', me.email, 'Password changed');
    return { ok: true, data: { changed: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}


function permissionsForRole_(role) {
  const base = { viewStaff: true, viewSensitive: false };
  switch (role) {
    case ROLES.SYS_ADMIN:
      return { ...base, viewSensitive: true, createStaff: true, updateStaff: true, deleteStaff: true, exportCsv: true, saveEvaluation: true, approveEvaluation: true, manageUsers: true, manageSettings: true, viewReports: true };
    case ROLES.HR_ADMIN:
      return { ...base, viewSensitive: true, createStaff: true, updateStaff: true, deleteStaff: true, exportCsv: true, saveEvaluation: true, approveEvaluation: true, manageUsers: false, manageSettings: true, viewReports: true };
    case ROLES.DEPT_MGR:
      return { ...base, viewSensitive: true, createStaff: false, updateStaff: true, deleteStaff: false, exportCsv: true, saveEvaluation: true, approveEvaluation: false, manageUsers: false, manageSettings: false, viewReports: true };
    case ROLES.EVALUATOR:
      return { ...base, viewSensitive: false, createStaff: false, updateStaff: false, deleteStaff: false, exportCsv: false, saveEvaluation: true, approveEvaluation: false, manageUsers: false, manageSettings: false, viewReports: false };
    case ROLES.READ_ONLY:
    default:
      return { ...base, exportCsv: false, viewReports: true };
  }
}

function assertPermission_(perm) {
  const me = currentUser_();
  if (!me || !me.permissions || !me.permissions[perm]) throw new Error('Permission denied: ' + perm);
  return me;
}

function logAudit_(action, entity, entityId, summary) {
  try {
    writeRow_(SHEETS.AUDIT, {
      'Log ID': Utilities.getUuid(),
      'Timestamp': new Date(),
      'User Email': (currentUser_().email || getEffectiveUserEmail_()),
      'Action': action, 'Entity': entity, 'Entity ID': entityId || '', 'Summary': summary || ''
    });
  } catch (e) { console.warn('Audit failed:', e); }
}
