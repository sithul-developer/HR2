/**
 * Performance.gs  -  Evaluations, weighted score calculation and grading.
 */

function getPerformanceEvaluations(staffId) {
  try {
    assertPermission_('viewStaff');
    assertStaffInScope_(staffId);
    const rows = readAllRows_(SHEETS.PERF).filter(r => r['Staff ID'] === staffId).map(r => {
      const kpiDetail = parseKpiDetail_(r['KPI Detail']);
      return {
      evaluationId: r['Evaluation ID'], evaluationDate: dateStr_(r['Evaluation Date']),
      period: r['Evaluation Period'], type: r['Evaluation Type'], status: r['Evaluation Status'],
      evaluator: r['Evaluator Name'], totalScore: r['Total Score'], grade: r['Performance Grade'],
      nextEvaluationDate: dateStr_(r['Next Evaluation Date']),
      evaluationLocation: r['Evaluation Location'] || '', department: r['Department'] || '',
      reportingTo: r['Reporting To'] || '',
      kpiTargetPoint: r['KPI Target Points'], kpiEarnedPoint: r['KPI Earned Points'],
      kpiRating: r['KPI Rating'] || '', kpi: kpiDetail,
      kpiTemplateId: r['KPI Template ID'] || '',
      kpiTemplateName: (kpiDetail && kpiDetail.templateName) || '',
      overallComments: r['Overall Comments'] || '', acknowledgedBy: r['Acknowledged By'] || '',
      achievements: r['Achievements'], strengths: r['Strengths'],
      improvementAreas: r['Areas for Improvement'], developmentPlan: r['Development Plan'],
      remarks: r['Remarks'],
      scores: {
        workQuality: r['Work Quality Score'], productivity: r['Productivity Score'],
        teamwork: r['Teamwork Score'], communication: r['Communication Score'],
        attendance: r['Attendance Score'], leadership: r['Leadership Score']
      }
      };
    });
    return { ok: true, data: { rows } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Parses the KPI snapshot stored in `KPI Detail`.
 * @param {*} raw Cell value.
 * @return {Object|null} Parsed detail or null when the row has no KPI data.
 */
function parseKpiDetail_(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch (e) { return null; }
}


function savePerformanceEvaluation(data) {
  try {
    assertPermission_('saveEvaluation');
    data = data || {};
    const settings = getAppSettings_();
    const now = new Date();
    const patch = {
      'Evaluation Period': data.period || '', 'Evaluation Type': data.evaluationType || '',
      'Evaluation Date': data.evaluationDate || '', 'Evaluator Name': data.evaluator || '',
      'Achievements': data.achievements || '', 'Strengths': data.strengths || '',
      'Areas for Improvement': data.improvementAreas || '', 'Development Plan': data.developmentPlan || '',
      'Evaluation Status': data.status || 'Draft', 'Next Evaluation Date': data.nextEvaluationDate || '',
      'Approval Date': data.status === 'Approved' ? now : '', 'Remarks': data.remarks || '',
      'Evaluation Location': data.evaluationLocation || '', 'Department': data.department || '',
      'Reporting To': data.reportingTo || '', 'Updated At': now
    };
    let computed = { total: '', grade: '' };

    if (data.kpi && typeof data.kpi === 'object') {
      // KPI sheet: the template is resolved from the staff member's department /
      // position / employment type (or the explicit one picked in the form), and
      // every point is recomputed server-side.
      const resolved = resolveKpiTemplateFor_(getStaffKpiScope_(data.staffId), data.templateId || '');
      const template = resolved.template;
      const result = computeKpi_(template, data.kpi.values || {});
      patch['KPI Template ID'] = result.templateId;
      patch['KPI Target Points'] = result.targetPoint;
      patch['KPI Earned Points'] = result.earnedPoint;
      patch['KPI Rating'] = result.rating;
      patch['KPI Detail'] = JSON.stringify({
        templateId: result.templateId,
        templateName: result.templateName,
        matchedBy: resolved.matchedBy,
        ratings: template.ratings,
        sections: result.sections,
        targetPoint: result.targetPoint,
        earnedPoint: result.earnedPoint,
        contribution: result.contribution
      });
      patch['Overall Comments'] = data.overallComments || '';
      patch['Acknowledged By'] = data.acknowledgedBy || '';
      patch['Total Score'] = result.earnedPoint;
      patch['Performance Grade'] = result.rating;
      computed = {
        total: result.earnedPoint, grade: result.rating,
        kpi: {
          targetPoint: result.targetPoint, earnedPoint: result.earnedPoint,
          contribution: result.contribution, rating: result.rating
        }
      };
    } else if (data.scores) {
      // Legacy six-dimension weighted score (kept for evaluations saved before
      // the KPI sheet existed, and for profile edits of those records).
      const w = settings.weights || {};
      const scores = data.scores;
      let sum = 0, wSum = 0;
      ['workQuality','productivity','teamwork','communication','attendance','leadership'].forEach(k => {
        const n = Number(scores[k]); const weight = Number(w[k]) || 0;
        if (isFinite(n) && n >= 0 && n <= 100) { sum += n * weight; wSum += weight; }
      });
      const total = wSum > 0 ? Math.round((sum / wSum) * 100) / 100 : '';
      let grade = '';
      if (total !== '') {
        const match = settings.thresholds.slice().sort((a,b)=>b.min-a.min).find(t => total >= Number(t.min));
        grade = match ? match.grade : '';
      }
      patch['Work Quality Score'] = scores.workQuality ?? '';
      patch['Productivity Score'] = scores.productivity ?? '';
      patch['Teamwork Score'] = scores.teamwork ?? '';
      patch['Communication Score'] = scores.communication ?? '';
      patch['Attendance Score'] = scores.attendance ?? '';
      patch['Leadership Score'] = scores.leadership ?? '';
      patch['Total Score'] = total;
      patch['Performance Grade'] = grade;
      computed = { total: total, grade: grade };
    }

    if (data.evaluationId) {
      const r = findRowByPrimaryKey_(SHEETS.PERF, 'Evaluation ID', data.evaluationId);
      if (!r) throw new Error('Evaluation not found.');
      assertStaffInScope_(r['Staff ID']);
      updateRowByIndex_(SHEETS.PERF, r.__row, patch);
      logAudit_('UPDATE', 'Evaluation', data.evaluationId, 'Evaluation updated');
      return { ok: true, data: { evaluationId: data.evaluationId, computed: computed } };
    }
    if (!data.staffId) throw new Error('staffId is required.');
    assertStaffInScope_(data.staffId);
    const id = 'EVA-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    patch['Evaluation ID'] = id; patch['Staff ID'] = data.staffId; patch['Created At'] = now;
    writeRow_(SHEETS.PERF, patch);
    logAudit_('CREATE', 'Evaluation', id, 'Evaluation for ' + data.staffId);
    return { ok: true, data: { evaluationId: id, computed: computed } };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteEvaluation(evaluationId) {
  try {
    assertPermission_('approveEvaluation');
    const r = findRowByPrimaryKey_(SHEETS.PERF, 'Evaluation ID', evaluationId);
    if (!r) throw new Error('Evaluation not found.');
    assertStaffInScope_(r['Staff ID']);
    getSheet(SHEETS.PERF).deleteRow(r.__row);
    return { ok: true, data: { deleted: true } };
  } catch (e) { return { ok: false, error: e.message }; }
}
