/**
 * Staff.gs  -  Staff master profile: list, read, create and update.
 */

function getAllStaff() {
  try {
    assertPermission_('viewStaff');
    // A station-scoped user only ever receives their own station's records.
    const scope = currentStationScope_();
    const rows = readAllRows_(SHEETS.STAFF)
      .filter(r => r['Staff ID'] && String(r['Active']).toLowerCase() !== 'false')
      .filter(r => !scope || String(r['Station Name'] || '').trim().toLowerCase() === scope.toLowerCase())
      .map(r => mapStaffRow_(r));
    return { ok: true, data: { rows, stationScope: scope } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function mapStaffRow_(r) {
  return {
    staffId: r['Staff ID'], employeeCode: r['Employee Code'], profilePhotoUrl: r['Profile Photo URL'],
    fullName: r['Full Name'], gender: r['Gender'], dateOfBirth: dateStr_(r['Date of Birth']),
    phone: r['Phone Number'], email: r['Email Address'], address: r['Residential Address'],
    stationName: r['Station Name'], position: r['Position'], shift: r['Shift'],
    employmentType: r['Employment Type'], hireDate: dateStr_(r['Hire Date']),
    employmentStatus: r['Employment Status'], supervisor: r['Supervisor'], workLocation: r['Work Location'],
    emergencyContactName: r['Emergency Contact Name'], emergencyContactPhone: r['Emergency Contact Phone'],
    contractStartDate: dateStr_(r['Contract Start Date']), contractEndDate: dateStr_(r['Contract End Date']),
    probationEndDate: dateStr_(r['Probation End Date']), terminationDate: dateStr_(r['Resignation or Termination Date']),
    lengthOfService: computeLOS_(r['Hire Date']),
    department: r['Department'] || ''
  };
}

function getStaffById(staffId) {
  try {
    assertPermission_('viewStaff');
    const r = assertStaffInScope_(staffId);
    return { ok: true, data: { profile: mapStaffRow_(r) } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Server-side validation for every staff create/update.
 *
 * The HTML form validates for convenience, but the gateway accepts any caller
 * with a session, so the same rules must be enforced here: required fields,
 * string lengths, enum membership, date format (`yyyy-MM-dd`) and a basic
 * email check. `assertStation_` then enforces the station scope separately.
 *
 * @param {Object} payload Staff payload from the browser.
 * @param {boolean=} isUpdate True for an update (same required fields).
 * @return {Object} The payload (unchanged) when valid.
 * @throws {Error} A user-facing message naming the first invalid field.
 */
function validateStaffInput_(payload, isUpdate) {
  if (!payload || typeof payload !== 'object') throw new Error('Missing staff data.');

  const required = [
    ['fullName', 'Full Name', 120],
    ['employeeCode', 'Employee Code', 40],
    ['stationName', 'Station Name', 60],
    ['position', 'Position', 80],
    ['employmentType', 'Employment Type', 40],
    ['hireDate', 'Hire Date', 10],
    ['employmentStatus', 'Employment Status', 40]
  ];
  for (let i = 0; i < required.length; i++) {
    const key = required[i][0], label = required[i][1], max = required[i][2];
    const value = String(payload[key] == null ? '' : payload[key]).trim();
    if (!value) throw new Error(label + ' is required.');
    if (value.length > max) throw new Error(label + ' is too long (max ' + max + ' characters).');
  }

  const optionalText = [
    ['gender', 'Gender', 20], ['shift', 'Shift', 20], ['phone', 'Phone', 30],
    ['email', 'Email Address', 120], ['address', 'Residential Address', 250],
    ['supervisor', 'Supervisor', 120], ['workLocation', 'Work Location', 120],
    ['emergencyContactName', 'Emergency Contact Name', 120],
    ['emergencyContactPhone', 'Emergency Contact Phone', 30],
    ['department', 'Department', 80]
  ];
  for (let i = 0; i < optionalText.length; i++) {
    const key = optionalText[i][0], label = optionalText[i][1], max = optionalText[i][2];
    const value = String(payload[key] == null ? '' : payload[key]).trim();
    if (value.length > max) throw new Error(label + ' is too long (max ' + max + ' characters).');
  }

  const dates = [
    ['dateOfBirth', 'Date of Birth'], ['hireDate', 'Hire Date'],
    ['contractStartDate', 'Contract Start Date'], ['contractEndDate', 'Contract End Date'],
    ['probationEndDate', 'Probation End Date'], ['terminationDate', 'Resignation or Termination Date']
  ];
  for (let i = 0; i < dates.length; i++) {
    const key = dates[i][0], label = dates[i][1];
    const value = String(payload[key] == null ? '' : payload[key]).trim();
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(label + ' must be a date in yyyy-MM-dd format.');
    }
  }

  if (payload.gender && STAFF_GENDERS.indexOf(payload.gender) < 0) {
    throw new Error('Gender must be one of: ' + STAFF_GENDERS.join(', ') + '.');
  }
  if (payload.shift && STAFF_SHIFTS.indexOf(payload.shift) < 0) {
    throw new Error('Shift must be one of: ' + STAFF_SHIFTS.join(', ') + '.');
  }
  if (STAFF_EMPLOYMENT_TYPES.indexOf(payload.employmentType) < 0) {
    throw new Error('Employment Type must be one of: ' + STAFF_EMPLOYMENT_TYPES.join(', ') + '.');
  }
  if (STAFF_EMPLOYMENT_STATUSES.indexOf(payload.employmentStatus) < 0) {
    throw new Error('Employment Status must be one of: ' + STAFF_EMPLOYMENT_STATUSES.join(', ') + '.');
  }
  const email = String(payload.email == null ? '' : payload.email).trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Email Address is not valid.');
  }
  return payload;
}

function createStaff(payload) {
  try {
    assertPermission_('createStaff');
    validateStaffInput_(payload, false);
    assertStation_(payload.stationName, 'new staff record');
    const id = 'STF-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    const now = new Date();
    writeRow_(SHEETS.STAFF, {
      'Staff ID': id, 'Employee Code': payload.employeeCode, 'Full Name': payload.fullName,
      'Gender': payload.gender || '', 'Date of Birth': payload.dateOfBirth || '',
      'Phone Number': payload.phone || '', 'Email Address': payload.email || '',
      'Residential Address': payload.address || '', 'Station Name': payload.stationName,
      'Position': payload.position, 'Shift': payload.shift || '',
      'Employment Type': payload.employmentType, 'Hire Date': payload.hireDate,
      'Employment Status': payload.employmentStatus, 'Supervisor': payload.supervisor || '',
      'Work Location': payload.workLocation || '', 'Emergency Contact Name': payload.emergencyContactName || '',
      'Emergency Contact Phone': payload.emergencyContactPhone || '',
      'Contract Start Date': payload.contractStartDate || '', 'Contract End Date': payload.contractEndDate || '',
      'Probation End Date': payload.probationEndDate || '', 'Resignation or Termination Date': payload.terminationDate || '',
      'Department': payload.department || '',
      'Created At': now, 'Updated At': now, 'Active': true
    });
    logAudit_('CREATE', 'Staff', id, payload.fullName);
    return { ok: true, data: { staffId: id } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function updateStaff(staffId, payload) {
  try {
    assertPermission_('updateStaff');
    validateStaffInput_(payload, true);
    const r = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', staffId);
    if (!r) throw new Error('Staff not found.');
    // The record must be in scope, and it cannot be moved outside the scope.
    assertStation_(r['Station Name'], 'staff record');
    assertStation_(payload && payload.stationName, 'staff station');
    updateRowByIndex_(SHEETS.STAFF, r.__row, {
      'Employee Code': payload.employeeCode, 'Full Name': payload.fullName,
      'Gender': payload.gender || '', 'Date of Birth': payload.dateOfBirth || '',
      'Phone Number': payload.phone || '', 'Email Address': payload.email || '',
      'Residential Address': payload.address || '', 'Station Name': payload.stationName,
      'Position': payload.position, 'Shift': payload.shift || '',
      'Employment Type': payload.employmentType, 'Hire Date': payload.hireDate,
      'Employment Status': payload.employmentStatus, 'Supervisor': payload.supervisor || '',
      'Work Location': payload.workLocation || '', 'Emergency Contact Name': payload.emergencyContactName || '',
      'Emergency Contact Phone': payload.emergencyContactPhone || '',
      'Contract Start Date': payload.contractStartDate || '', 'Contract End Date': payload.contractEndDate || '',
      'Probation End Date': payload.probationEndDate || '', 'Resignation or Termination Date': payload.terminationDate || '',
      'Department': payload.department || '',
      'Updated At': new Date()
    });
    logAudit_('UPDATE', 'Staff', staffId, payload.fullName);
    return { ok: true, data: { staffId } };
  } catch (e) { return { ok: false, error: e.message }; }
}
