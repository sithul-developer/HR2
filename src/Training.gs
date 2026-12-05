/**
 * Training.gs  -  Training & development records per staff member.
 */

function getTrainingRecords(staffId) {
  try {
    assertPermission_('viewStaff');
    assertStaffInScope_(staffId);
    const rows = readAllRows_(SHEETS.TRAINING).filter(r => r['Staff ID'] === staffId).map(r => ({
      trainingRecordId: r['Training Record ID'], course: r['Training Course'], provider: r['Training Provider'],
      type: r['Training Type'], completionDate: dateStr_(r['Completion Date']), hours: r['Training Hours'],
      certificateName: r['Certification Name'], certificateExpiry: dateStr_(r['Certification Expiry']),
      skills: r['Skills Acquired'], cost: r['Cost'], remarks: r['Remarks']
    }));
    return { ok: true, data: { rows } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function saveTrainingRecord(data) {
  try {
    assertPermission_('createStaff');
    const now = new Date();
    if (data.trainingRecordId) {
      const r = findRowByPrimaryKey_(SHEETS.TRAINING, 'Training Record ID', data.trainingRecordId);
      if (!r) throw new Error('Record not found.');
      assertStaffInScope_(r['Staff ID']);
      updateRowByIndex_(SHEETS.TRAINING, r.__row, {
        'Training Course': data.course || '', 'Training Provider': data.provider || '',
        'Training Type': data.type || '', 'Completion Date': data.completionDate || '',
        'Training Hours': data.hours || '', 'Certification Name': data.certificateName || '',
        'Certification Expiry': data.certificateExpiry || '', 'Skills Acquired': data.skills || '',
        'Cost': data.cost || '', 'Remarks': data.remarks || '', 'Updated At': now
      });
      return { ok: true, data: { trainingRecordId: data.trainingRecordId } };
    }
    assertStaffInScope_(data.staffId);
    const id = 'TRN-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    writeRow_(SHEETS.TRAINING, {
      'Training Record ID': id, 'Staff ID': data.staffId,
      'Training Course': data.course || '', 'Training Provider': data.provider || '',
      'Training Type': data.type || '', 'Completion Date': data.completionDate || '',
      'Training Hours': data.hours || '', 'Certification Name': data.certificateName || '',
      'Certification Expiry': data.certificateExpiry || '', 'Skills Acquired': data.skills || '',
      'Cost': data.cost || '', 'Remarks': data.remarks || '', 'Created At': now, 'Updated At': now
    });
    return { ok: true, data: { trainingRecordId: id } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteTrainingRecord(recordId) {
  try {
    assertPermission_('deleteStaff');
    const r = findRowByPrimaryKey_(SHEETS.TRAINING, 'Training Record ID', recordId);
    if (!r) throw new Error('Record not found.');
    assertStaffInScope_(r['Staff ID']);
    getSheet(SHEETS.TRAINING).deleteRow(r.__row);
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}
