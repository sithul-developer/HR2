/**
 * Education.gs  -  Education & qualification records per staff member.
 */

function getEducationRecords(staffId) {
  try {
    assertPermission_('viewStaff');
    assertStaffInScope_(staffId);
    const rows = readAllRows_(SHEETS.EDUCATION).filter(r => r['Staff ID'] === staffId).map(r => ({
      educationRecordId: r['Education Record ID'], educationLevel: r['Education Level'],
      degree: r['Degree or Qualification'], major: r['Major or Field of Study'],
      institution: r['Institution Name'], country: r['Country'], graduationYear: r['Graduation Year'],
      certificate: r['Professional Certificate'], certificateExpiry: dateStr_(r['Certification Expiry Date']),
      skills: r['Relevant Skills'], remarks: r['Remarks']
    }));
    return { ok: true, data: { rows } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function saveEducationRecord(data) {
  try {
    assertPermission_('createStaff');
    const now = new Date();
    if (data.educationRecordId) {
      const r = findRowByPrimaryKey_(SHEETS.EDUCATION, 'Education Record ID', data.educationRecordId);
      if (!r) throw new Error('Record not found.');
      assertStaffInScope_(r['Staff ID']);
      updateRowByIndex_(SHEETS.EDUCATION, r.__row, {
        'Education Level': data.educationLevel || '', 'Degree or Qualification': data.degree || '',
        'Major or Field of Study': data.major || '', 'Institution Name': data.institution || '',
        'Country': data.country || '', 'Graduation Year': data.graduationYear || '',
        'Professional Certificate': data.certificate || '', 'Certification Expiry Date': data.certificateExpiry || '',
        'Relevant Skills': data.skills || '', 'Remarks': data.remarks || '', 'Updated At': now
      });
      return { ok: true, data: { educationRecordId: data.educationRecordId } };
    }
    assertStaffInScope_(data.staffId);
    const id = 'EDU-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    writeRow_(SHEETS.EDUCATION, {
      'Education Record ID': id, 'Staff ID': data.staffId,
      'Education Level': data.educationLevel || '', 'Degree or Qualification': data.degree || '',
      'Major or Field of Study': data.major || '', 'Institution Name': data.institution || '',
      'Country': data.country || '', 'Graduation Year': data.graduationYear || '',
      'Professional Certificate': data.certificate || '', 'Certification Expiry Date': data.certificateExpiry || '',
      'Relevant Skills': data.skills || '', 'Remarks': data.remarks || '',
      'Created At': now, 'Updated At': now
    });
    return { ok: true, data: { educationRecordId: id } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteEducationRecord(recordId) {
  try {
    assertPermission_('deleteStaff');
    const r = findRowByPrimaryKey_(SHEETS.EDUCATION, 'Education Record ID', recordId);
    if (!r) throw new Error('Record not found.');
    assertStaffInScope_(r['Staff ID']);
    getSheet(SHEETS.EDUCATION).deleteRow(r.__row);
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}
