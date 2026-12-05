/**
 * Career.gs  -  Service & career history records per staff member.
 */

function getCareerHistory(staffId) {
  try {
    assertPermission_('viewStaff');
    assertStaffInScope_(staffId);
    const rows = readAllRows_(SHEETS.CAREER).filter(r => r['Staff ID'] === staffId).map(r => ({
      careerRecordId: r['Career Record ID'], effectiveDate: dateStr_(r['Effective Date']),
      changeType: r['Change Type'], previousStation: r['Previous Station'], newStation: r['New Station'],
      previousPosition: r['Previous Position'], newPosition: r['New Position'],
      promotionDate: dateStr_(r['Promotion Date']), transferDate: dateStr_(r['Transfer Date']),
      trainingCompleted: r['Training Completed'], careerGoal: r['Career Goal'],
      promotionEligibility: r['Promotion Eligibility'], supervisor: r['Supervisor'], remarks: r['Remarks']
    }));
    return { ok: true, data: { rows } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function saveCareerHistory(data) {
  try {
    assertPermission_('createStaff');
    const now = new Date();
    if (data.careerRecordId) {
      const r = findRowByPrimaryKey_(SHEETS.CAREER, 'Career Record ID', data.careerRecordId);
      if (!r) throw new Error('Record not found.');
      assertStaffInScope_(r['Staff ID']);
      updateRowByIndex_(SHEETS.CAREER, r.__row, {
        'Effective Date': data.effectiveDate || '', 'Change Type': data.changeType || '',
        'Previous Station': data.previousStation || '', 'New Station': data.newStation || '',
        'Previous Position': data.previousPosition || '', 'New Position': data.newPosition || '',
        'Promotion Date': data.promotionDate || '', 'Transfer Date': data.transferDate || '',
        'Training Completed': data.trainingCompleted || '', 'Career Goal': data.careerGoal || '',
        'Promotion Eligibility': data.promotionEligibility || '', 'Supervisor': data.supervisor || '',
        'Remarks': data.remarks || '', 'Updated At': now
      });
      return { ok: true, data: { careerRecordId: data.careerRecordId } };
    }
    assertStaffInScope_(data.staffId);
    const id = 'CAR-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    writeRow_(SHEETS.CAREER, {
      'Career Record ID': id, 'Staff ID': data.staffId,
      'Effective Date': data.effectiveDate || '', 'Change Type': data.changeType || '',
      'Previous Station': data.previousStation || '', 'New Station': data.newStation || '',
      'Previous Position': data.previousPosition || '', 'New Position': data.newPosition || '',
      'Promotion Date': data.promotionDate || '', 'Transfer Date': data.transferDate || '',
      'Training Completed': data.trainingCompleted || '', 'Career Goal': data.careerGoal || '',
      'Promotion Eligibility': data.promotionEligibility || '', 'Supervisor': data.supervisor || '',
      'Remarks': data.remarks || '', 'Created At': now, 'Updated At': now
    });
    return { ok: true, data: { careerRecordId: id } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteCareerRecord(recordId) {
  try {
    assertPermission_('deleteStaff');
    const r = findRowByPrimaryKey_(SHEETS.CAREER, 'Career Record ID', recordId);
    if (!r) throw new Error('Record not found.');
    assertStaffInScope_(r['Staff ID']);
    getSheet(SHEETS.CAREER).deleteRow(r.__row);
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}
