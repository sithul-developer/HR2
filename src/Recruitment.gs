/**
 * Recruitment.gs  -  Vacancies, applicant pipeline and CV files stored in Drive.
 */

/* ---------- VACANCY & RECRUITMENT ---------- */

/**
 * Vacancy row for an id, asserted against the signed-in user's station scope.
 * @param {string} vacancyId Vacancy ID.
 * @return {Object} The vacancy row.
 */
function vacancyInScope_(vacancyId) {
  const v = findRowByPrimaryKey_(SHEETS.VACANCIES, 'Vacancy ID', String(vacancyId || ''));
  if (!v) throw new Error('Vacancy not found.');
  assertStation_(v['Station Name'], 'vacancy');
  return v;
}

/**
 * Applicant row for an id, asserted through the station of its vacancy.
 * @param {string} applicantId Applicant ID.
 * @return {Object} The applicant row.
 */
function applicantInScope_(applicantId) {
  const a = findRowByPrimaryKey_(SHEETS.APPLICANTS, 'Applicant ID', String(applicantId || ''));
  if (!a) throw new Error('Applicant not found.');
  vacancyInScope_(a['Vacancy ID']);
  return a;
}

function listVacancies(filters) {
  try {
    assertPermission_('viewStaff');
    filters = filters || {};
    const scope = currentStationScope_();
    const vacs = readAllRows_(SHEETS.VACANCIES)
      .filter(r => r['Vacancy ID'] && String(r['Active']).toLowerCase() !== 'false')
      .filter(r => !scope || String(r['Station Name'] || '').trim().toLowerCase() === scope.toLowerCase());
    const apps = readAllRows_(SHEETS.APPLICANTS);
    let rows = vacs;
    if (filters.status) rows = rows.filter(r => r['Status'] === filters.status);
    if (filters.stationName) rows = rows.filter(r => r['Station Name'] === filters.stationName);
    if (filters.startDate) rows = rows.filter(r => dateStr_(r['Open Date']) >= filters.startDate);
    if (filters.endDate) rows = rows.filter(r => dateStr_(r['Open Date']) <= filters.endDate);

    const mapped = rows.map(v => {
      const vid = v['Vacancy ID'];
      const myApps = apps.filter(a => a['Vacancy ID'] === vid);
      const hired = myApps.filter(a => a['Stage'] === 'Hired').length;
      const hiredRow = myApps.find(a => a['Stage'] === 'Hired' && a['Hire Date']);
      const headcount = Number(v['Headcount']) || 0;
      const timeToFillDays = hiredRow
        ? Math.round((new Date(hiredRow['Hire Date']) - new Date(v['Open Date'])) / (1000*60*60*24))
        : null;
      return {
        vacancyId: vid,
        positionTitle: v['Position Title'],
        stationName: v['Station Name'],
        department: v['Department'],
        headcount,
        employmentType: v['Employment Type'],
        shift: v['Shift'],
        openDate: dateStr_(v['Open Date']),
        targetCloseDate: dateStr_(v['Target Close Date']),
        priority: v['Priority'] || 'Medium',
        hiringManager: v['Hiring Manager'],
        status: v['Status'],
        remarks: v['Remarks'],
        applicantsCount: myApps.length,
        shortlisted: myApps.filter(a => ['Screening','Interview','Offer','Hired'].includes(a['Stage'])).length,
        interviewed: myApps.filter(a => ['Interview','Offer','Hired'].includes(a['Stage'])).length,
        hired,
        fillRate: headcount > 0 ? Math.round((hired / headcount) * 100) : 0,
        timeToFillDays
      };
    });

    const openCount = mapped.filter(r => r.status === 'Open').length;
    const filledCount = mapped.filter(r => r.status === 'Filled').length;
    const closedCount = mapped.filter(r => ['Closed','Filled','Cancelled'].includes(r.status)).length;
    const totalHeadcount = mapped.reduce((a, r) => a + r.headcount, 0);
    const totalHired = mapped.reduce((a, r) => a + r.hired, 0);
    const fillRates = mapped.filter(r => r.headcount > 0 && ['Filled','Closed'].includes(r.status));
    const avgFillRate = fillRates.length
      ? Math.round((fillRates.reduce((a, r) => a + r.fillRate, 0) / fillRates.length) * 10) / 10
      : 0;
    const ttf = mapped.map(r => r.timeToFillDays).filter(v => v != null);
    const avgTTF = ttf.length ? Math.round(ttf.reduce((a,b)=>a+b,0) / ttf.length) : null;

    return { ok: true, data: {
      rows: mapped,
      totals: { openings: mapped.length, openCount, closedCount, filledCount, totalHeadcount, totalHired, fillRate: avgFillRate, avgTimeToFillDays: avgTTF }
    }};
  } catch (e) { return { ok: false, error: e.message }; }
}

function saveVacancy(data) {
  try {
    assertPermission_('createStaff');
    const now = new Date();
    if (!data.positionTitle || !data.stationName || !data.openDate || !data.status) {
      throw new Error('Position, Station, Open Date and Status are required.');
    }
    assertStation_(data.stationName, 'vacancy');
    const patch = {
      'Position Title': data.positionTitle,
      'Station Name': data.stationName,
      'Department': data.department || '',
      'Headcount': Number(data.headcount) || 0,
      'Employment Type': data.employmentType || '',
      'Shift': data.shift || '',
      'Open Date': data.openDate,
      'Target Close Date': data.targetCloseDate || '',
      'Priority': data.priority || 'Medium',
      'Hiring Manager': data.hiringManager || '',
      'Status': data.status,
      'Remarks': data.remarks || '',
      'Updated At': now
    };
    if (data.vacancyId) {
      const r = findRowByPrimaryKey_(SHEETS.VACANCIES, 'Vacancy ID', data.vacancyId);
      if (!r) throw new Error('Vacancy not found.');
      assertStation_(r['Station Name'], 'vacancy');
      updateRowByIndex_(SHEETS.VACANCIES, r.__row, patch);
      return { ok: true, data: { vacancyId: data.vacancyId } };
    }
    const id = 'VAC-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    patch['Vacancy ID'] = id;
    patch['Created At'] = now;
    patch['Active'] = true;
    writeRow_(SHEETS.VACANCIES, patch);
    return { ok: true, data: { vacancyId: id } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteVacancy(vacancyId) {
  try {
    assertPermission_('createStaff');
    const r = findRowByPrimaryKey_(SHEETS.VACANCIES, 'Vacancy ID', vacancyId);
    if (!r) throw new Error('Vacancy not found.');
    assertStation_(r['Station Name'], 'vacancy');
    const apps = readAllRows_(SHEETS.APPLICANTS).filter(a => a['Vacancy ID'] === vacancyId);
    if (apps.length) throw new Error('Cannot delete: ' + apps.length + ' applicant(s) linked. Reassign or delete applicants first.');
    updateRowByIndex_(SHEETS.VACANCIES, r.__row, { 'Active': false, 'Updated At': new Date() });
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function listApplicants(vacancyId) {
  try {
    assertPermission_('viewStaff');
    vacancyInScope_(vacancyId);
    const rows = readAllRows_(SHEETS.APPLICANTS).filter(a => a['Vacancy ID'] === vacancyId).map(a => ({
      applicantId: a['Applicant ID'],
      vacancyId: a['Vacancy ID'],
      fullName: a['Full Name'],
      email: a['Email'],
      phone: a['Phone'],
      stage: a['Stage'] || 'Applied',
      appliedDate: dateStr_(a['Applied Date']),
      interviewDate: dateStr_(a['Interview Date']),
      offerDate: dateStr_(a['Offer Date']),
      hireDate: dateStr_(a['Hire Date']),
      cvUrl: a['CV URL'] || '',
      cvFileName: a['CV File Name'] || '',
      notes: a['Notes']
    }));
    return { ok: true, data: { rows } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function saveApplicant(data) {
  try {
    assertPermission_('createStaff');
    if (!data.vacancyId || !data.fullName) throw new Error('Vacancy and Full Name are required.');
    vacancyInScope_(data.vacancyId);
    const now = new Date();
    if (data.applicantId) {
      const r = findRowByPrimaryKey_(SHEETS.APPLICANTS, 'Applicant ID', data.applicantId);
      if (!r) throw new Error('Applicant not found.');
      vacancyInScope_(r['Vacancy ID']);
      updateRowByIndex_(SHEETS.APPLICANTS, r.__row, {
        'Vacancy ID': data.vacancyId,
        'Full Name': data.fullName,
        'Email': data.email || '',
        'Phone': data.phone || '',
        'Stage': data.stage || 'Applied',
        'Applied Date': data.appliedDate || '',
        'Interview Date': data.interviewDate || '',
        'Offer Date': data.offerDate || '',
        'Hire Date': data.hireDate || '',
        'Notes': data.notes || '',
        'Updated At': now
      });
      return { ok: true, data: { applicantId: data.applicantId } };
    }
    const id = 'APP-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    writeRow_(SHEETS.APPLICANTS, {
      'Applicant ID': id,
      'Vacancy ID': data.vacancyId,
      'Full Name': data.fullName,
      'Email': data.email || '',
      'Phone': data.phone || '',
      'Stage': data.stage || 'Applied',
      'Applied Date': data.appliedDate || dateStr_(now),
      'Interview Date': data.interviewDate || '',
      'Offer Date': data.offerDate || '',
      'Hire Date': data.hireDate || '',
      'CV URL': '',
      'CV File Name': '',
      'Notes': data.notes || '',
      'Created At': now,
      'Updated At': now
    });
    return { ok: true, data: { applicantId: id } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteApplicant(applicantId) {
  try {
    assertPermission_('deleteStaff');
    const r = applicantInScope_(applicantId);
    const cvUrl = String(r['CV URL'] || '');
    if (cvUrl.indexOf('drive://') === 0) {
      try { DriveApp.getFileById(cvUrl.replace('drive://', '')).setTrashed(true); } catch (e) {}
    }
    getSheet(SHEETS.APPLICANTS).deleteRow(r.__row);
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* ---------- CV UPLOAD / VIEW / DELETE ---------- */

function uploadApplicantCv(payload) {
  try {
    assertPermission_('createStaff');
    if (!payload || !payload.applicantId) throw new Error('Missing applicantId.');
    const r = applicantInScope_(payload.applicantId);

    const m = /^data:([^;]+);base64,(.+)$/.exec(payload.dataUrl || '');
    if (!m) throw new Error('Invalid file data.');
    const mime = m[1], b64 = m[2];
    if (CV_ALLOWED_MIME.indexOf(mime) === -1) throw new Error('Unsupported CV type (use PDF, DOC, DOCX).');
    const bytes = Utilities.base64Decode(b64);
    if (bytes.length > CV_MAX_BYTES) throw new Error('CV exceeds 5 MB.');

    const folder = getOrCreateCvFolder_();

    const oldUrl = String(r['CV URL'] || '');
    if (oldUrl.indexOf('drive://') === 0) {
      try { DriveApp.getFileById(oldUrl.replace('drive://', '')).setTrashed(true); } catch (e) {}
    }

    const filename = (payload.filename || 'cv.pdf').replace(/[^\w.\-]+/g, '_');
    const blob = Utilities.newBlob(bytes, mime, filename);
    const file = folder.createFile(blob);
    const url = 'drive://' + file.getId();

    updateRowByIndex_(SHEETS.APPLICANTS, r.__row, {
      'CV URL': url,
      'CV File Name': filename,
      'Updated At': new Date()
    });

    return { ok: true, data: { url, filename } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function getApplicantCvUrl(applicantId) {
  try {
    assertPermission_('viewStaff');
    const r = applicantInScope_(applicantId);
    if (!r['CV URL']) throw new Error('No CV uploaded.');
    const url = String(r['CV URL']);
    if (url.indexOf('drive://') !== 0) return { ok: true, data: { url } };
    const fileId = url.replace('drive://', '');
    const file = DriveApp.getFileById(fileId);
    try { file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
    return { ok: true, data: { url: file.getUrl(), filename: r['CV File Name'] || '' } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteApplicantCv(applicantId) {
  try {
    assertPermission_('createStaff');
    const r = applicantInScope_(applicantId);
    const url = String(r['CV URL'] || '');
    if (url.indexOf('drive://') === 0) {
      try { DriveApp.getFileById(url.replace('drive://', '')).setTrashed(true); } catch (e) {}
    }
    updateRowByIndex_(SHEETS.APPLICANTS, r.__row, {
      'CV URL': '',
      'CV File Name': '',
      'Updated At': new Date()
    });
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function getOrCreateCvFolder_() {
  const it = DriveApp.getFoldersByName(CV_FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(CV_FOLDER_NAME);
}
