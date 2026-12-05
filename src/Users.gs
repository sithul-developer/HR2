/**
 * Users.gs  -  Role-based user management (UserRoles sheet).
 */

/**
 * The five roles plus the station list, for the User Management screen.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function listUsers() {
  try {
    assertPermission_('manageUsers');
    const rows = readAllRows_(SHEETS.USERS).map(r => ({
      email: r['Email'], displayName: r['Display Name'], role: r['Role'] || ROLES.READ_ONLY,
      stationScope: r['Station Scope'] || '', active: String(r['Active']).toLowerCase() !== 'false',
      hasPassword: !!String(r['Password Hash'] || '')
    }));
    // Stations come from the packed index facets - no full staff-sheet read.
    const facets = getStaffFacets();
    const stations = (facets && facets.ok && facets.data && facets.data.stations)
      ? facets.data.stations.slice() : [];
    return { ok: true, data: {
      rows,
      stations,
      roles: [
        { value: ROLES.SYS_ADMIN, label: 'System Admin - everything, including users' },
        { value: ROLES.HR_ADMIN, label: 'HR Admin - every station, settings, exports' },
        { value: ROLES.DEPT_MGR, label: 'Department Manager - own station, edit + evaluate' },
        { value: ROLES.EVALUATOR, label: 'Evaluator - own station, evaluations only' },
        { value: ROLES.READ_ONLY, label: 'Read only - own station, no edits' }
      ]
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Creates or updates a user.
 *
 * A global role (SYSTEM_ADMIN / HR_ADMIN) always sees every station, so any
 * station scope is cleared. Scoped roles keep theirs. The last active
 * SYSTEM_ADMIN cannot be demoted or deactivated, otherwise nobody could manage
 * users afterwards.
 *
 * @param {Object} data `{email, displayName, role, stationScope, active}`.
 * @return {{ok: boolean, data?: Object, error?: string}}
 */
function saveUser(data) {
  try {
    const me = assertPermission_('manageUsers');
    data = data || {};
    const email = String(data.email || '').toLowerCase().trim();
    if (!email || email.indexOf('@') < 0) throw new Error('A valid email is required.');
    const role = String(data.role || ROLES.READ_ONLY).toUpperCase().trim();
    const known = [ROLES.SYS_ADMIN, ROLES.HR_ADMIN, ROLES.DEPT_MGR, ROLES.EVALUATOR, ROLES.READ_ONLY];
    if (known.indexOf(role) < 0) throw new Error('Unknown role: ' + data.role);
    const stationScope = isGlobalRole_(role) ? '' : String(data.stationScope || '').trim();
    const active = data.active !== false;
    // An optional password lets the admin hand out a working account in one step.
    const password = String(data.password || '');
    if (password) {
      const problem = passwordProblem_(password, email);
      if (problem) throw new Error(problem);
    }

    const rows = readAllRows_(SHEETS.USERS);
    const existing = rows.filter(r => String(r['Email'] || '').toLowerCase().trim() === email)[0] || null;
    const stillAdmin = rows.filter(r => {
      const sameEmail = String(r['Email'] || '').toLowerCase().trim() === email;
      const effectiveRole = sameEmail ? role : (r['Role'] || ROLES.READ_ONLY);
      const effectiveActive = sameEmail ? active : String(r['Active']).toLowerCase() !== 'false';
      return effectiveRole === ROLES.SYS_ADMIN && effectiveActive;
    }).length;
    if (!stillAdmin) throw new Error('At least one active SYSTEM_ADMIN is required - promote another user first.');

    if (existing) {
      updateRowByIndex_(SHEETS.USERS, existing.__row, {
        'Display Name': data.displayName || existing['Display Name'] || email,
        'Role': role, 'Station Scope': stationScope, 'Active': active
      });
      logAudit_('UPDATE', 'User', email, role + (stationScope ? ' @ ' + stationScope : '') + (active ? '' : ' (deactivated)'));
    } else {
      writeRow_(SHEETS.USERS, {
        'Email': email, 'Display Name': data.displayName || email, 'Role': role,
        'Station Scope': stationScope, 'Active': active
      });
      logAudit_('CREATE', 'User', email, role + (stationScope ? ' @ ' + stationScope : ''));
    }
    // Saving my own record must be visible immediately in the same execution.
    if (email === String(me.email || '').toLowerCase()) CURRENT_USER_CACHE_ = null;
    if (password) setPasswordOnRow_(getUserRecord_(email), password);
    return { ok: true, data: { saved: true, email, role, stationScope, active, hasPassword: !!password || !!(getUserRecord_(email) || {})['Password Hash'] } };
  } catch (e) { return { ok: false, error: e.message }; }
}
