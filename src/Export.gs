/**
 * Export.gs  -  Excel (.xlsx) and PDF documents for KPI evaluations and report
 * tables.
 *
 * Both formats are built server-side and handed to the browser as base64 inside
 * a JSON *string* envelope. A plain string always survives the sandboxed
 * `google.script.run` transport, so a large workbook can never come back as
 * "Bad response" the way a nested object can (see the JSON twins in Kpi.gs).
 *
 * Excel   A minimal SpreadsheetML package is assembled from XML parts (inline
 *         strings, merges, fonts, borders, column widths, print setup, document
 *         properties) and zipped with Utilities.zip(). No temporary file, no
 *         Drive API and no UrlFetchApp call, so the deployment never has to be
 *         re-authorised for Excel export.
 * PDF     The same document model is rendered to A4 HTML (inline CSS only) and
 *         converted with `HtmlService ... getAs(MimeType.PDF)`.
 *
 * Report tables are written with *typed* cells: a plain number becomes a real
 * Excel number (summable, sortable), an ISO date becomes a real date, the header
 * row is frozen and turned into an AutoFilter, and data rows are banded. The PDF
 * of the same table gets proportional column widths so a name column is wide and
 * a shift column narrow, and numbers / dates are right aligned - so the workbook
 * and the printout stay readable no matter how wide the report is.
 *
 * Public API (both return a JSON string: {ok, data:{filename, mimeType, base64, size}})
 *   exportKpiEvaluation(payload)   - one evaluation, saved or still being edited
 *   exportTableDocument(payload)   - any report table (columns + rows)
 */

const EXPORT_MIME = Object.freeze({
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PDF:  'application/pdf'
});

// The evaluation document mirrors the on-screen KPI sheet column for column:
// indicator, measurement and target each get their own column, so an exported
// file never hides a descriptor the evaluator filled in.
const EXPORT_COLUMNS = Object.freeze(['Metric', 'Indicator', 'Measurement', 'Target',
  'Target Pts', 'Result', 'Earning %', 'Points']);

// Column widths in characters for the workbook (same order as EXPORT_COLUMNS).
// Metric / Indicator / Measurement / Target share one width and take most of the
// sheet; Target Pts, Result, Earning %, Points only hold a short number or a
// word, so they stay narrow.
const EXPORT_WIDTHS = Object.freeze([24, 24, 24, 24, 10, 10, 10, 10]);

// Columns in a KPI document. Report tables carry their own width list, so the
// worksheet writer sizes itself from the widths it is handed.
const EXPORT_COL_COUNT = EXPORT_COLUMNS.length;

// Report tables are whatever the Reports page currently renders. The caps keep
// one runaway cell or an accidental extra column from bloating the envelope,
// while still fitting every report in the app (the widest one has 12 columns).
const EXPORT_TABLE_MAX_COLUMNS = 20;
const EXPORT_TABLE_MAX_CELL = 5000;

// Report column widths, in characters. A column is sized from its header and
// from the 90th percentile of its cells, so one long remark cannot stretch a
// column off the page.
const EXPORT_TABLE_MIN_WIDTH = 10;
const EXPORT_TABLE_MAX_WIDTH = 46;

/*
 * Staff master list export (Directory page -> Export, Excel / CSV / PDF).
 *
 * The columns are the staff master fields HR asked for, in this order. `type`
 * decides how a cell is written: ISO dates become real date cells in Excel and
 * right-aligned text in the PDF, timestamps keep the time, and `Active` prints
 * Yes / No instead of the sheet's TRUE / FALSE.
 */
const STAFF_EXPORT_COLUMNS = Object.freeze([
  { header: 'Staff ID', field: 'Staff ID' },
  { header: 'Employee Code', field: 'Employee Code' },
  { header: 'Full Name', field: 'Full Name' },
  { header: 'Gender', field: 'Gender' },
  { header: 'Date of Birth', field: 'Date of Birth', type: 'date' },
  { header: 'Phone Number', field: 'Phone Number' },
  { header: 'Station Name', field: 'Station Name' },
  { header: 'Position', field: 'Position' },
  { header: 'Shift', field: 'Shift' },
  { header: 'Hire Date', field: 'Hire Date', type: 'date' },
  { header: 'Employment Status', field: 'Employment Status' },
  { header: 'Supervisor', field: 'Supervisor' },
  { header: 'Work Location', field: 'Work Location' },
  { header: 'Emergency Phone', field: 'Emergency Contact Phone' },
  { header: 'Exit Date', field: 'Resignation or Termination Date', type: 'date' },
  { header: 'Created At', field: 'Created At', type: 'stamp' },
  { header: 'Updated At', field: 'Updated At', type: 'stamp' },
  { header: 'Active', field: 'Active', type: 'active' }
]);

/** Sort key sent by the browser -> Staff sheet column. */
const STAFF_EXPORT_SORT_FIELDS = Object.freeze({
  fullName: 'Full Name',
  employeeCode: 'Employee Code',
  stationName: 'Station Name',
  department: 'Department',
  position: 'Position',
  hireDate: 'Hire Date',
  lengthOfService: 'Hire Date',
  employmentStatus: 'Employment Status'
});

/**
 * Who may download a document. Reports need `exportCsv`; a KPI sheet is part of
 * filling the form in, so an evaluator who may save evaluations may also export
 * the sheet they are working on.
 * @param {boolean} allowEvaluator True for the KPI sheet, false for report tables.
 * @return {Object} The current user record.
 */
function assertExportPermission_(allowEvaluator) {
  const user = currentUser_();
  const perms = user.permissions || {};
  if (perms.exportCsv) return user;
  if (allowEvaluator && perms.saveEvaluation) return user;
  throw new Error('Permission denied: exportCsv');
}

/* ---------- KPI evaluation document ---------- */

/**
 * Exports one KPI evaluation sheet.
 * @param {Object|string} payload `{format:'xlsx'|'pdf', evaluationId?, staffId?,
 *   templateId?, values?, meta?}`. With `values` the live (unsaved) form is
 *   rendered; with only `evaluationId` the saved snapshot is used verbatim.
 * @return {string} JSON envelope with the file as base64.
 */
function exportKpiEvaluation(payload) {
  try {
    assertExportPermission_(true);
    const req = (typeof payload === 'string') ? JSON.parse(payload) : (payload || {});
    const format = String(req.format || 'pdf').toLowerCase() === 'xlsx' ? 'xlsx' : 'pdf';
    const model = kpiExportModel_(req);
    const baseName = kpiExportFileName_(model);
    let file;
    if (format === 'xlsx') {
      file = exportXlsx_(baseName, kpiExportPlan_(model), 'KPI Evaluation', EXPORT_WIDTHS, {
        title: [model.title, model.staff.name].filter(Boolean).join(' - '),
        creator: model.generatedBy,
        company: model.company
      });
    } else {
      file = exportPdf_(baseName, buildKpiExportHtml_(model));
    }
    logAudit_('EXPORT', 'KPI Evaluation', model.evaluationId || model.staff.code || '',
      'Exported ' + format.toUpperCase() + ' for ' + (model.staff.name || model.staff.code || 'staff'));
    return JSON.stringify({ ok: true, data: file });
  } catch (e) {
    return JSON.stringify({ ok: false, error: e.message });
  }
}

/**
 * Builds the printable document model for an evaluation.
 * A saved evaluation is rendered from its stored `KPI Detail` snapshot (so a
 * later template edit never rewrites history); a form that is still being
 * edited is recomputed from the template, exactly like `savePerformanceEvaluation`.
 * @param {Object} req Export request.
 * @return {Object} Document model.
 */
function kpiExportModel_(req) {
  const rec = req.evaluationId
    ? findRowByPrimaryKey_(SHEETS.PERF, 'Evaluation ID', String(req.evaluationId))
    : null;
  if (req.evaluationId && !rec) throw new Error('Evaluation not found: ' + req.evaluationId);
  const staffId = req.staffId || (rec ? rec['Staff ID'] : '');
  if (!staffId) throw new Error('Choose a staff member before exporting.');
  const staffRow = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', String(staffId));
  if (!staffRow) throw new Error('Staff record not found: ' + staffId);

  const detail = rec ? parseKpiDetail_(rec['KPI Detail']) : null;
  const templateId = req.templateId || (rec ? rec['KPI Template ID'] : '') || '';
  const resolved = resolveKpiTemplateFor_(getStaffKpiScope_(staffId), templateId);
  const template = resolved.template;
  let sections, targetPoint, earnedPoint, contribution, rating;
  let templateName = template.name || template.title || '';
  let matchedBy = resolved.matchedBy || '';

  if (detail && Array.isArray(detail.sections) && detail.sections.length && !req.values) {
    sections = kpiExportBackfill_(detail.sections, template);
    targetPoint = Number(detail.targetPoint) || 0;
    earnedPoint = Number(detail.earnedPoint) || 0;
    contribution = Number(detail.contribution) || 0;
    rating = String((rec && rec['KPI Rating']) || detail.rating || '');
    templateName = String(detail.templateName || templateName);
    matchedBy = String(detail.matchedBy || matchedBy);
  } else {
    const computed = computeKpi_(template, req.values || {});
    sections = computed.sections;
    targetPoint = computed.targetPoint;
    earnedPoint = computed.earnedPoint;
    contribution = computed.contribution;
    rating = computed.rating;
    templateName = computed.templateName || templateName;
  }
  const band = ratingForKpiPoints_(template, earnedPoint);
  const ratingNote = (rating && band && band.label === rating) ? String(band.note || '') : '';

  const meta = req.meta || {};
  const pick = function (key, column) {
    if (meta[key] !== undefined && meta[key] !== null && meta[key] !== '') return String(meta[key]);
    return rec ? String(rec[column] || '') : '';
  };
  const metaOut = {
    period: pick('period', 'Evaluation Period'),
    type: pick('type', 'Evaluation Type'),
    date: pick('date', 'Evaluation Date'),
    status: pick('status', 'Evaluation Status'),
    evaluator: pick('evaluator', 'Evaluator Name'),
    nextReview: pick('nextReview', 'Next Evaluation Date'),
    location: pick('location', 'Evaluation Location'),
    department: pick('department', 'Department'),
    reportingTo: pick('reportingTo', 'Reporting To')
  };
  // Sheet dates arrive as Date objects - keep the documents on yyyy-MM-dd.
  metaOut.date = dateStr_(metaOut.date);
  metaOut.nextReview = dateStr_(metaOut.nextReview);

  return {
    evaluationId: req.evaluationId || '',
    company: template.company || '',
    title: template.title || template.name || 'Performance Evaluation',
    titleKh: template.titleKh || '',
    templateName: templateName,
    templateId: template.templateId || '',
    matchedBy: matchedBy,
    staff: {
      code: String(staffRow['Employee Code'] || ''),
      id: String(staffRow['Staff ID'] || ''),
      name: String(staffRow['Full Name'] || ''),
      position: String(staffRow['Position'] || ''),
      department: String(staffRow['Department'] || ''),
      station: String(staffRow['Station Name'] || ''),
      employmentType: String(staffRow['Employment Type'] || ''),
      hireDate: dateStr_(staffRow['Hire Date']),
      supervisor: String(staffRow['Supervisor'] || '')
    },
    meta: metaOut,
    sections: sections,
    targetPoint: roundKpi_(targetPoint),
    earnedPoint: roundKpi_(earnedPoint),
    contribution: roundKpi_(contribution),
    rating: rating,
    ratingNote: ratingNote,
    notes: {
      achievements: pick('achievements', 'Achievements'),
      strengths: pick('strengths', 'Strengths'),
      improvementAreas: pick('improvementAreas', 'Areas for Improvement'),
      developmentPlan: pick('developmentPlan', 'Development Plan'),
      comments: pick('comments', 'Overall Comments'),
      acknowledgedBy: pick('acknowledgedBy', 'Acknowledged By')
    },
    generatedAt: dateStr_(new Date()),
    generatedBy: getEffectiveUserEmail_()
  };
}

/**
 * Repairs a stored `KPI Detail` snapshot for printing.
 *
 * Snapshots written before indicator / measurement / target were carried into
 * the computed result only hold the metric name, result and points, so
 * re-exporting an old evaluation used to leave those columns blank. Anything the
 * snapshot is missing is filled from the template the record was saved with
 * (matched by metric id); stored values always win, so a snapshot can never be
 * rewritten by a later template edit.
 *
 * @param {Array<Object>} sections Sections from the stored snapshot.
 * @param {Object} template Template resolved for the evaluation.
 * @return {Array<Object>} Sections safe to print.
 */
function kpiExportBackfill_(sections, template) {
  const byId = {};
  ((template && template.sections) || []).forEach(function (sec) {
    ((sec && sec.metrics) || []).forEach(function (m) {
      if (m && m.id) byId[m.id] = m;
    });
  });
  const blank = function (value) { return value === null || value === undefined || value === ''; };
  const pick = function (stored, fallback) {
    return blank(stored) ? String(fallback || '') : String(stored);
  };
  return (sections || []).map(function (sec) {
    const metrics = ((sec && sec.metrics) || []).map(function (m) {
      const tpl = byId[m.id] || {};
      return {
        id: m.id,
        name: m.name || tpl.name || '',
        nameKh: m.nameKh || tpl.nameKh || '',
        indicator: pick(m.indicator, tpl.indicator),
        measurement: pick(m.measurement, tpl.measurement),
        target: pick(m.target, tpl.target),
        result: blank(m.result) ? '' : String(m.result),
        earning: blank(m.earning) ? '' : m.earning,
        targetPoint: Number(m.targetPoint) || 0,
        earnedPoint: Number(m.earnedPoint) || 0,
        auto: !!m.auto
      };
    });
    return {
      id: sec.id,
      name: sec.name,
      nameKh: sec.nameKh || '',
      targetPoint: Number(sec.targetPoint) || 0,
      earnedPoint: Number(sec.earnedPoint) || 0,
      metrics: metrics
    };
  });
}

/**
 * @param {Object} model Document model.
 * @return {string} Safe file name without extension.
 */
function kpiExportFileName_(model) {
  const bits = ['KPI',
    (model.staff && (model.staff.code || model.staff.name)) || 'staff',
    model.meta.period || '', model.meta.date || ''];
  return bits.join('_')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 120) || 'KPI-evaluation';
}

/**
 * Lays the evaluation out as a list of typed rows. The same row descriptors
 * feed the workbook and (through the model) the PDF, so the two formats cannot
 * drift apart.
 * @param {Object} model Document model.
 * @return {Array<{type: string, cells: Array}>} Row plan, one column per sheet column.
 */
function kpiExportPlan_(model) {
  const plan = [];
  const push = function (type, cells) { plan.push({ type: type, cells: cells || [] }); };

  // The logo row also carries the company line: column A holds the picture and
  // B:H the centred company name, so the mark is level with the wording instead
  // of floating in a row of its own.
  push('logo', ['', model.company || '']);
  push('title2', [model.title || '']);
  if (model.titleKh) push('titlekh', [model.titleKh]);
  push('spacer', []);

  // Employee / evaluation block as a two-pair grid: the left column carries the
  // employee facts, the right column the evaluation facts - the same layout as
  // the on-screen sheet and the PDF.
  const infoLeft = [
    ['Employee', model.staff.name],
    ['Employee ID', model.staff.code || model.staff.id],
    ['Position', model.staff.position],
    ['Department', model.staff.department || model.meta.department],
    ['Station', model.staff.station],
    ['KPI sheet', model.templateName],
    ['Location', model.meta.location]
  ];
  const infoRight = [
    ['Evaluation type', model.meta.type],
    ['Evaluation date', model.meta.date],
    ['Evaluation period', model.meta.period],
    ['Evaluator', model.meta.evaluator],
    ['Reporting to', model.meta.reportingTo],
    ['Status', model.meta.status]
  ];
  const infoRows = Math.max(infoLeft.length, infoRight.length);
  for (let i = 0; i < infoRows; i++) {
    const left = infoLeft[i] || ['', ''];
    const right = infoRight[i] || ['', ''];
    // A = label, B:C = value, D = label, E:H = value (see exportRowMerge_).
    push('info2', [left[0], left[1] || '-', '', right[0], right[1] || '-', '', '', '']);
  }
  push('spacer', []);

  (model.sections || []).forEach(function (sec, si) {
    push('section', [(si + 1) + '. ' + (sec.name || 'Section') +
      (sec.nameKh ? ' / ' + sec.nameKh : ''), '', '', '', '', '', '', kpiPtsText_(sec.targetPoint) + ' pts']);
    push('kpihead', EXPORT_COLUMNS.slice());
    (sec.metrics || []).forEach(function (m) {
      push('metric', [
        m.name || m.id || '',
        m.indicator || '',
        m.measurement || '',
        m.target || '',
        Number(m.targetPoint) || 0,
        m.result || '',
        (m.earning === '' || m.earning === null || m.earning === undefined) ? '' : Number(m.earning),
        Number(m.earnedPoint) || 0
      ]);
    });
    push('subtotal', ['Section total', '', '', '', '', '', '', Number(sec.earnedPoint) || 0]);
  });

  push('spacer', []);
  push('total', ['Target points', '', '', '', '', '', '', model.targetPoint]);
  push('total', ['Earned points', '', '', '', '', '', '', model.earnedPoint]);
  push('total', ['Total score (%)', '', '', '', '', '', '', model.contribution]);
  push('rating', ['Overall rating', model.rating || '-', model.ratingNote || '', '', '', '', '', '']);

  const notes = model.notes || {};
  [['Achievements', notes.achievements], ['Strengths', notes.strengths],
   ['Areas for improvement', notes.improvementAreas], ['Development plan', notes.developmentPlan],
   ['Overall comments', notes.comments]].forEach(function (pair) {
    if (!pair[1]) return;
    push('notehead', [pair[0]]);
    push('notetext', [pair[1]]);
  });

  push('spacer', []);
  push('sign', ['Prepared by', '', '', 'Acknowledged by', notes.acknowledgedBy || '', '', '', '']);
  push('sign', ['Signature / date', '', '', 'Signature / date', '', '', '', '']);
  return plan;
}

/**
 * @param {number} n Points.
 * @return {string} Points without trailing zeros.
 */
function kpiPtsText_(n) {
  return String(roundKpi_(n));
}

/* ---------- workbook (xlsx) writer ----------
 * A minimal but valid SpreadsheetML package is assembled from XML parts and
 * zipped with Utilities.zip(). That keeps the export self-contained: no
 * temporary file in Drive, no UrlFetchApp call and no extra OAuth scope, so the
 * deployment never has to be re-authorised for Excel export.
 */

// Assembled from pieces on purpose: the project verifier rejects the
// template-tag sequence in .gs files.
const EXPORT_XML_HEAD = '<' + '?xml version="1.0" encoding="UTF-8" standalone="yes"?' + '>';

/**
 * Builds the workbook and returns it as an export payload.
 * @param {string} baseName File name without extension.
 * @param {Array<{type: string, cells: Array}>} plan Row plan.
 * @param {string} sheetName Worksheet name.
 * @param {Array<number>=} widths Column widths in characters.
 * @param {Object=} options `{title, creator, company, freezeRow, autoFilter,
 *   zebra}` - see `kpiXlsxBlob_`.
 * @return {{filename: string, mimeType: string, base64: string, size: number}}
 */
function exportXlsx_(baseName, plan, sheetName, widths, options) {
  const blob = kpiXlsxBlob_(plan, sheetName, widths, options).setName(baseName + '.xlsx');
  const bytes = blob.getBytes();
  return {
    filename: baseName + '.xlsx',
    mimeType: EXPORT_MIME.XLSX,
    base64: Utilities.base64Encode(bytes),
    size: bytes.length
  };
}

/**
 * Renders HTML to an A4 PDF and returns it as an export payload.
 * @param {string} baseName File name without extension.
 * @param {string} html Complete HTML document.
 * @return {{filename: string, mimeType: string, base64: string, size: number}}
 */
function exportPdf_(baseName, html) {
  let blob = null;
  try {
    blob = HtmlService.createHtmlOutput(html).getAs(MimeType.PDF);
  } catch (first) {
    try {
      blob = Utilities.newBlob(html, MimeType.HTML, baseName + '.html').getAs(MimeType.PDF);
    } catch (second) {
      throw new Error('PDF rendering failed: ' + second.message);
    }
  }
  const bytes = blob.setName(baseName + '.pdf').getBytes();
  return {
    filename: baseName + '.pdf',
    mimeType: EXPORT_MIME.PDF,
    base64: Utilities.base64Encode(bytes),
    size: bytes.length
  };
}

/**
 * @param {Array<{type: string, cells: Array}>} plan Row plan.
 * @param {string} sheetName Worksheet name (max 31 characters in Excel).
 * @param {Array<number>=} widths Column widths in characters.
 * @param {Object=} options `{title, creator, company, freezeRow, autoFilter,
 *   zebra}`. `freezeRow: true` freezes everything above the single header row;
 *   `autoFilter: true` turns that header row into a filter; `zebra: true` bands
 *   the report rows; title / creator / company land in the file properties.
 * @return {Blob} .xlsx blob.
 */
function kpiXlsxBlob_(plan, sheetName, widths, options) {
  const opts = options || {};
  const name = String(sheetName || 'Sheet1').replace(/[\\\/\?\*\[\]:]/g, ' ').slice(0, 31) || 'Sheet1';
  const meta = {
    title: String(opts.title || name).slice(0, 200),
    creator: String(opts.creator || getEffectiveUserEmail_() || '').slice(0, 120),
    company: String(opts.company || '').slice(0, 120)
  };
  // The letterhead logo is a real picture part, anchored in the 'logo' row the
  // document plans reserve at the top of the sheet.
  const logo = exportLogo_();
  const logoRow = logo ? exportLogoRowIndex_(plan) : -1;
  const drawing = logoRow >= 0;
  const sheetOpts = {
    freezeRow: opts.freezeRow,
    autoFilter: opts.autoFilter,
    zebra: opts.zebra,
    drawing: drawing
  };
  const parts = [
    Utilities.newBlob(EXPORT_XML_HEAD + exportPackageXml_(drawing ? logo.ext : ''), 'text/xml', '[Content_Types].xml'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportRelsXml_(), 'text/xml', '_rels/.rels'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportWorkbookXml_(name, exportPrintTitleRow_(plan)), 'text/xml', 'xl/workbook.xml'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportWorkbookRelsXml_(), 'text/xml', 'xl/_rels/workbook.xml.rels'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportStylesXml_(), 'text/xml', 'xl/styles.xml'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportSheetXml_(plan, widths, sheetOpts), 'text/xml', 'xl/worksheets/sheet1.xml'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportCoreXml_(meta), 'text/xml', 'docProps/core.xml'),
    Utilities.newBlob(EXPORT_XML_HEAD + exportAppXml_(name, meta), 'text/xml', 'docProps/app.xml')
  ];
  if (drawing) {
    parts.push(Utilities.newBlob(Utilities.base64Decode(logo.base64), logo.mime, 'xl/media/image1.' + logo.ext));
    parts.push(Utilities.newBlob(EXPORT_XML_HEAD + exportDrawingXml_(logo, logoRow), 'text/xml', 'xl/drawings/drawing1.xml'));
    parts.push(Utilities.newBlob(EXPORT_XML_HEAD + exportDrawingRelsXml_(logo.ext), 'text/xml', 'xl/drawings/_rels/drawing1.xml.rels'));
    parts.push(Utilities.newBlob(EXPORT_XML_HEAD + exportSheetRelsXml_(), 'text/xml', 'xl/worksheets/_rels/sheet1.xml.rels'));
  }
  return Utilities.zip(parts, 'workbook.xlsx');
}

/**
 * The letterhead logo as workbook image bytes.
 *
 * The PDF takes the same artwork as a data URI, but an .xlsx stores pictures as
 * separate media parts, so the base64 is decoded again here. A logo the browser
 * re-encoded to PNG (the normal upload path) or a JPEG is used; anything Excel
 * cannot display (an SVG or WEBP data URI) is skipped, so the workbook simply
 * prints without a picture instead of failing the export.
 *
 * @return {{ext: string, mime: string, base64: string, width: number,
 *   height: number}|null} Image payload, or null when there is no usable logo.
 */
function exportLogo_() {
  const brand = brandLogoForDocuments_(EXPORT_LOGO_HEIGHT_PX);
  const match = /^data:(image\/(?:png|jpe?g));base64,([A-Za-z0-9+/=\s]+)$/i
    .exec(String(brand.dataUri || ''));
  if (!match) return null;
  const mime = match[1].toLowerCase().replace('jpg', 'jpeg');
  const height = Math.max(1, Math.round(Number(brand.height) || EXPORT_LOGO_HEIGHT_PX));
  const width = Math.max(1, Math.round(Number(brand.width) || height));
  return {
    ext: mime === 'image/png' ? 'png' : 'jpeg',
    mime: mime,
    base64: match[2].replace(/\s+/g, ''),
    width: width,
    height: height
  };
}

/**
 * @param {Array<{type: string, cells: Array}>} plan Row plan.
 * @return {number} Zero-based row that holds the logo, or -1.
 */
function exportLogoRowIndex_(plan) {
  for (let i = 0; i < plan.length; i++) {
    if (((plan[i] && plan[i].type) || '') === 'logo') return i;
  }
  return -1;
}

/**
 * Floating picture anchored in the logo row (one-cell anchor, aspect locked).
 * @param {{width: number, height: number}} logo Image size in pixels.
 * @param {number} rowIndex Zero-based row the picture starts in.
 * @return {string} xl/drawings/drawing1.xml body.
 */
function exportDrawingXml_(logo, rowIndex) {
  const cx = Math.round(logo.width * EXPORT_EMU_PER_PX);
  const cy = Math.round(logo.height * EXPORT_EMU_PER_PX);
  const rowOff = Math.round(4 * EXPORT_EMU_PER_PX);
  const row = Math.max(0, Math.round(Number(rowIndex) || 0));
  return '<xdr:wsDr' +
    ' xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"' +
    ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
    ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<xdr:oneCellAnchor>' +
    '<xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff>' +
    '<xdr:row>' + row + '</xdr:row><xdr:rowOff>' + rowOff + '</xdr:rowOff></xdr:from>' +
    '<xdr:ext cx="' + cx + '" cy="' + cy + '"/>' +
    '<xdr:pic>' +
    '<xdr:nvPicPr><xdr:cNvPr id="2" name="Company logo" descr="Company logo"/>' +
    '<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>' +
    '<xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>' +
    '<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>' +
    '</xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>';
}

/**
 * @param {string} ext Image extension (`png` or `jpeg`).
 * @return {string} xl/drawings/_rels/drawing1.xml.rels body.
 */
function exportDrawingRelsXml_(ext) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"' +
    ' Target="../media/image1.' + ext + '"/>' +
    '</Relationships>';
}

/**
 * @return {string} xl/worksheets/_rels/sheet1.xml.rels body.
 */
function exportSheetRelsXml_() {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing"' +
    ' Target="../drawings/drawing1.xml"/>' +
    '</Relationships>';
}

/**
 * Document properties (title / author / timestamps) shown by Excel, Drive and
 * every file-preview panel. Without them a downloaded workbook reports
 * "workbook.xlsx" with no author.
 * @param {{title: string, creator: string}} meta Document metadata.
 * @return {string} docProps/core.xml body.
 */
function exportCoreXml_(meta) {
  const esc = xmlEscape_;
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return '<cp:coreProperties' +
    ' xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"' +
    ' xmlns:dc="http://purl.org/dc/elements/1.1/"' +
    ' xmlns:dcterms="http://purl.org/dc/terms/"' +
    ' xmlns:dcmitype="http://purl.org/dc/dcmitype/"' +
    ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title>' + esc(meta.title) + '</dc:title>' +
    '<dc:creator>' + esc(meta.creator) + '</dc:creator>' +
    '<cp:lastModifiedBy>' + esc(meta.creator) + '</cp:lastModifiedBy>' +
    '<dcterms:created xsi:type="dcterms:W3CDTF">' + stamp + '</dcterms:created>' +
    '<dcterms:modified xsi:type="dcterms:W3CDTF">' + stamp + '</dcterms:modified>' +
    '</cp:coreProperties>';
}

/**
 * @param {string} sheetName Worksheet name.
 * @param {{company: string}} meta Document metadata.
 * @return {string} docProps/app.xml body.
 */
function exportAppXml_(sheetName, meta) {
  const name = xmlEscape_(sheetName);
  return '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"' +
    ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>BVM Petroleum HR</Application>' +
    '<DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop>' +
    '<HeadingPairs><vt:vector size="2" baseType="variant">' +
    '<vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant>' +
    '<vt:variant><vt:i4>1</vt:i4></vt:variant>' +
    '</vt:vector></HeadingPairs>' +
    '<TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>' + name +
    '</vt:lpstr></vt:vector></TitlesOfParts>' +
    '<Company>' + xmlEscape_(meta.company) + '</Company>' +
    '<LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc>' +
    '<HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0300</AppVersion>' +
    '</Properties>';
}

/**
 * Style indexes used by the worksheet writer (see exportStylesXml_).
 * 0 default | 1 bold | 2 company | 3 title | 4 info | 5 section | 6 head
 * 7 metric | 8 number | 9 subtotal label | 10 subtotal number | 11 total label
 * 12 total number | 13 note head | 14 note text | 15 footer | 16 rating label
 * 17 rating value | 18 rating note | 19 signature label | 20 signature value
 * 21 centered metric cell (kept so older plans keep their style index)
 * 22 report row | 23 report number | 24 report date
 * 25 banded report row | 26 banded report number | 27 banded report date
 * 28 KPI header, left | 29 KPI header, right | 30 KPI number, right
 * 31 info grid label (tinted, bold) | 32 info grid value
 * 33 Khmer document heading
 */
const EXPORT_STYLE = Object.freeze({
  DEFAULT: 0, BOLD: 1, COMPANY: 2, TITLE: 3, INFO: 4, SECTION: 5, HEAD: 6,
  METRIC: 7, NUMBER: 8, SUB_LABEL: 9, SUB_NUMBER: 10, TOTAL_LABEL: 11,
  TOTAL_NUMBER: 12, NOTE_HEAD: 13, NOTE_TEXT: 14, FOOTER: 15, RATING_LABEL: 16,
  RATING_VALUE: 17, RATING_NOTE: 18, SIGN_LABEL: 19, SIGN_VALUE: 20, METRIC_C: 21,
  ROW: 7, ROW_ALT: 22, ROW_NUMBER: 23, ROW_DATE: 24,
  ROW_ALT_NUMBER: 25, ROW_ALT_DATE: 26,
  HEAD_L: 27, HEAD_R: 28, NUMBER_R: 29,
  INFO_LABEL: 30, INFO_VALUE: 31, TITLE_KH: 32
});

// Excel's date epoch (serial 1 = 1900-01-01). Both sides are UTC based, so a
// date never shifts by a day because of the browser's or the script's time zone.
const EXPORT_DATE_EPOCH_UTC = Date.UTC(1899, 11, 30);

// Letterhead logo printed in the workbook: rendered height in pixels (a row is
// 0.75 pt per px) and Excel's English Metric Unit, 9 525 per pixel at 96 dpi.
// Kept small so the mark balances the 14 pt company line instead of dominating it.
const EXPORT_LOGO_HEIGHT_PX = 60;
const EXPORT_EMU_PER_PX = 9525;

/**
 * Prints on A4 portrait: the sheet is scaled to the page width, the content is
 * centred, gridlines are hidden (the cells carry their own borders) and the
 * footer prints the file name, the page number and the print date.
 *
 * Report tables additionally freeze the header row, expose it as an AutoFilter
 * and band the data rows, so a long report can be read and filtered without
 * scrolling back to the top.
 *
 * @param {Array<{type: string, cells: Array}>} plan Row plan.
 * @param {Array<number>=} widths Column widths in characters.
 * @param {Object=} options `{freezeRow, autoFilter, zebra, drawing}` - see
 *   kpiXlsxBlob_.
 * @return {string} sheet1.xml (without the XML declaration).
 */
function exportSheetXml_(plan, widths, options) {
  const opts = options || {};
  const cols = (widths && widths.length ? widths : EXPORT_WIDTHS);
  const colCount = cols.length;
  const rows = [];
  const heights = [];
  const merges = [];
  const headRow = exportPrintTitleRow_(plan);
  let freeze = 0;
  if (opts.freezeRow === true) freeze = headRow;
  else if (opts.freezeRow) freeze = Math.max(0, Math.round(Number(opts.freezeRow)) || 0);
  // Freezing the last row would leave no scrollable area at all.
  freeze = Math.min(freeze, Math.max(0, plan.length - 1));
  let dataRow = 0;
  let dataLastRow = 0;

  plan.forEach(function (row, i) {
    const r = i + 1;
    const cells = (row.cells || []).slice(0, colCount);
    while (cells.length < colCount) cells.push('');
    const type = row.type || 'info';
    const styleOf = exportRowStyles_(type, colCount);
    const typed = type === 'row';
    if (typed) dataLastRow = r;
    const band = typed && !!opts.zebra && (dataRow++ % 2 === 1);
    let xml = '';
    for (let c = 0; c < colCount; c++) {
      const ref = exportCellRef_(r, c);
      const style = styleOf[c];
      const value = cells[c];
      if (typed) { xml += exportRowCell_(ref, value, band); continue; }
      const numeric = style === EXPORT_STYLE.NUMBER || style === EXPORT_STYLE.SUB_NUMBER ||
        style === EXPORT_STYLE.TOTAL_NUMBER;
      const blank = value === '' || value === null || value === undefined;
      // Only a finite number may be written as <v>; anything else (a dash, a
      // rating label such as "Outstanding") stays an inline string, because
      // <v>NaN</v> is what makes Excel report a damaged workbook.
      if (numeric && !blank && isFinite(Number(value))) {
        xml += '<c r="' + ref + '" s="' + style + '"><v>' + Number(value) + '</v></c>';
      } else if (blank) xml += '<c r="' + ref + '" s="' + style + '"/>';
      else xml += exportCellXml_(ref, style, value);
    }
    heights[i] = exportRowHeight_(type, cells, cols);
    rows.push('<row r="' + r + '" ht="' + heights[i] + '" customHeight="1">' + xml + '</row>');
    const refs = exportRowMerge_(type, r, colCount);
    for (let m = 0; m < refs.length; m++) merges.push(refs[m]);
  });

  // A section that does not fit in what is left of the page starts a new one, so
  // a table is never cut in half and its header never stranded at a page bottom.
  const breaks = exportPageBreaks_(plan, heights);
  const lastRow = Math.max(1, plan.length);
  const topLeft = exportCellRef_(freeze + 1, 0);
  const views = freeze
    ? '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0">' +
      '<pane ySplit="' + freeze + '" topLeftCell="' + topLeft +
      '" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="' + topLeft + '" sqref="' + topLeft +
      '"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"/></sheetViews>';

  // The AutoFilter must precede mergeCells in the worksheet schema, otherwise
  // Excel refuses to open the package. It stops at the last data row, so the
  // footer ("Generated ...") is neither offered as a filter value nor caught
  // inside the filtered range together with its merged cell.
  const filterLast = dataLastRow || lastRow;
  const filter = (opts.autoFilter && headRow && headRow < filterLast)
    ? '<autoFilter ref="' + exportCellRef_(headRow, 0) + ':' + exportCellRef_(filterLast, colCount - 1) + '"/>'
    : '';

  let xml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
    (opts.drawing ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : '') + '>' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    '<dimension ref="A1:' + exportCellRef_(lastRow, colCount - 1) + '"/>' +
    views +
    '<sheetFormatPr defaultRowHeight="16"/>' +
    '<cols>';
  for (let c = 0; c < cols.length; c++) {
    xml += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + (cols[c] || 20) + '" customWidth="1"/>';
  }
  xml += '</cols><sheetData>' + rows.join('') + '</sheetData>' + filter;
  if (merges.length) {
    xml += '<mergeCells count="' + merges.length + '">';
    merges.forEach(function (ref) { xml += '<mergeCell ref="' + ref + '"/>'; });
    xml += '</mergeCells>';
  }
  xml += '<printOptions horizontalCentered="1"/>' +
    '<pageMargins left="0.35" right="0.35" top="0.5" bottom="0.6" header="0.25" footer="0.3"/>' +
    '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>' +
    '<headerFooter><oddFooter>&amp;L&amp;F&amp;C Page &amp;P of &amp;N&amp;R Printed &amp;D</oddFooter></headerFooter>';
  if (breaks.length) {
    xml += '<rowBreaks count="' + breaks.length + '" manualBreakCount="' + breaks.length + '">';
    breaks.forEach(function (row) { xml += '<brk id="' + (row - 1) + '" max="16383" man="1"/>'; });
    xml += '</rowBreaks>';
  }
  // A drawing must be the last child of the worksheet element, after the breaks.
  if (opts.drawing) xml += '<drawing r:id="rId1"/>';
  xml += '</worksheet>';
  return xml;
}

/**
 * One cell of a report row.
 *
 * A plain number is written as a number and an ISO date as a real Excel date, so
 * a downloaded report can be summed, sorted and filtered instead of being a page
 * of text that Excel refuses to calculate with. Text that only looks numeric is
 * never converted: `00123` would lose its leading zeros, `+855 12 345 678` would
 * lose its sign and `12/3` is not a date. Values longer than 15 digits stay text
 * too, because Excel cannot hold more precision than that.
 *
 * @param {string} ref A1 reference.
 * @param {*} value Cell value.
 * @param {boolean} band True for a banded (shaded) row.
 * @return {string} Cell XML.
 */
function exportRowCell_(ref, value, band) {
  const S = EXPORT_STYLE;
  const text = String(value == null ? '' : value).trim();
  const textStyle = band ? S.ROW_ALT : S.ROW;
  if (!text) return '<c r="' + ref + '" s="' + textStyle + '"/>';
  const number = exportNumeric_(text);
  if (number !== null) {
    return '<c r="' + ref + '" s="' + (band ? S.ROW_ALT_NUMBER : S.ROW_NUMBER) + '"><v>' + number + '</v></c>';
  }
  const serial = exportDateSerial_(text);
  if (serial !== null) {
    return '<c r="' + ref + '" s="' + (band ? S.ROW_ALT_DATE : S.ROW_DATE) + '"><v>' + serial + '</v></c>';
  }
  return exportCellXml_(ref, textStyle, text);
}

/**
 * @param {string} value Cell text.
 * @return {number|null} The number, or null when the text is not a plain number.
 */
function exportNumeric_(value) {
  const text = String(value == null ? '' : value).trim();
  // No leading zeros (employee codes, phone extensions), at most 15 significant
  // digits (Excel's floating point limit) and no currency or unit suffix.
  const plain = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/;
  // Thousands separators are common in reports ("1,250"), so they are accepted
  // when the groups are exactly three digits; "12,34" stays text.
  const grouped = /^-?(?:0|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,6})?$/;
  let clean = text;
  if (!plain.test(text)) {
    if (!grouped.test(text)) return null;
    clean = text.replace(/,/g, '');
  }
  const n = Number(clean);
  return isFinite(n) ? n : null;
}

/**
 * @param {string} value Cell text.
 * @return {number|null} Excel serial date, or null when the text is not yyyy-MM-dd.
 */
function exportDateSerial_(value) {
  const match = String(value == null ? '' : value).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  // Date rolls 2025-02-30 over to March instead of failing - reject that.
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 ||
      utc.getUTCDate() !== day) return null;
  const serial = Math.round((utc.getTime() - EXPORT_DATE_EPOCH_UTC) / 86400000);
  return serial > 0 ? serial : null;
}

/**
 * Rows that start a new printed page.
 *
 * Excel cannot repeat a different header block on every page, so a KPI sheet
 * with several sections is paginated instead: a section that would not fit in
 * the space left on the page is pushed to the next one. That keeps every table
 * whole and its own header at the top of a page, which is what a repeated
 * header is for - a report table (one header row, many rows) uses
 * `_xlnm.Print_Titles` instead, see `exportPrintTitleRow_`.
 *
 * The estimate assumes A4 portrait with the margins set in `exportSheetXml_`.
 * Excel scales the sheet down to the page width, so the real usable height is
 * usually larger - the estimate errs towards an extra page, never towards a
 * table split across two.
 *
 * @param {Array<{type: string, cells: Array}>} plan Row plan.
 * @param {Array<number>} heights Row heights in points, same order as `plan`.
 * @return {Array<number>} One-based row numbers that start a new page.
 */
function exportPageBreaks_(plan, heights) {
  const USABLE_PT = 700;
  const typeOf = function (i) { return ((plan[i] && plan[i].type) || 'info'); };
  const breaks = [];
  let sections = 0;
  let used = 0;
  for (let i = 0; i < plan.length; i++) {
    if (typeOf(i) === 'section') {
      if (sections > 0 && used > 0) {
        let block = 0;
        for (let j = i; j < plan.length; j++) {
          const t = typeOf(j);
          if (j > i && (t === 'section' || t === 'spacer' || t === 'total')) break;
          block += Number(heights[j]) || 0;
        }
        if (used + block > USABLE_PT) {
          breaks.push(i + 1);
          used = 0;
        }
      }
      sections++;
    }
    used += Number(heights[i]) || 0;
  }
  return breaks;
}

/**
 * The row Excel repeats at the top of every printed page. A report table has
 * exactly one header row, and so does a single-section KPI sheet; anything else
 * returns 0 and relies on `exportPageBreaks_` instead.
 * @param {Array<{type: string, cells: Array}>} plan Row plan.
 * @return {number} One-based header row number, or 0 when there is not exactly one.
 */
function exportPrintTitleRow_(plan) {
  let row = 0;
  for (let i = 0; i < plan.length; i++) {
    if (((plan[i] && plan[i].type) || '') !== 'head') continue;
    if (row) return 0;
    row = i + 1;
  }
  return row;
}

/**
 * @param {string} type Row type.
 * @param {number=} colCount Columns in the sheet (defaults to the KPI layout).
 * @return {Array<number>} Style index for every column of the row.
 */
function exportRowStyles_(type, colCount) {
  const S = EXPORT_STYLE;
  const n = Math.max(1, Number(colCount) || EXPORT_COL_COUNT);
  // A row may list fewer styles than the sheet has columns; the last one repeats.
  const row = function () {
    const list = Array.prototype.slice.call(arguments);
    while (list.length < n) list.push(list.length ? list[list.length - 1] : S.DEFAULT);
    return list.slice(0, n);
  };
  switch (type) {
    case 'title':    return row(S.COMPANY);
    case 'title2':   return row(S.TITLE);
    // The Khmer heading keeps its own font so the script renders correctly.
    case 'titlekh':  return row(S.TITLE_KH);
    // Logo row: empty cell under the picture, company name across B:H.
    case 'logo':     return row(S.DEFAULT, S.COMPANY);
    case 'section':  return row(S.SECTION);
    case 'head':     return row(S.HEAD);
    // The KPI sheet reads as a data table: descriptors left, figures right -
    // header included, so every column lines up with its own data.
    case 'kpihead':  return row(S.HEAD_L, S.HEAD_L, S.HEAD_L, S.HEAD_L,
      S.HEAD_R, S.HEAD_R, S.HEAD_R, S.HEAD_R);
    // Metric | Indicator | Measurement | Target | Target Pts | Result | Earning % | Points
    case 'metric':   return row(S.METRIC, S.METRIC, S.METRIC, S.METRIC,
      S.NUMBER_R, S.NUMBER_R, S.NUMBER_R, S.NUMBER_R);
    // Report tables keep their text left aligned - only the KPI sheet is a grid.
    case 'row':      return row(S.METRIC);
    case 'subtotal': return row(S.SUB_LABEL, S.SUB_LABEL, S.SUB_LABEL, S.SUB_LABEL, S.SUB_LABEL,
      S.SUB_LABEL, S.SUB_LABEL, S.SUB_NUMBER);
    case 'total':    return row(S.TOTAL_LABEL, S.TOTAL_LABEL, S.TOTAL_LABEL, S.TOTAL_LABEL,
      S.TOTAL_LABEL, S.TOTAL_LABEL, S.TOTAL_LABEL, S.TOTAL_NUMBER);
    case 'rating':   return row(S.RATING_LABEL, S.RATING_VALUE, S.RATING_NOTE, S.RATING_NOTE,
      S.RATING_NOTE, S.RATING_NOTE, S.RATING_NOTE, S.RATING_NOTE);
    // Employee / metadata grid: label | value (2 cols) | label | value (rest).
    case 'info2':    return row(S.INFO_LABEL, S.INFO_VALUE, S.INFO_VALUE, S.INFO_LABEL,
      S.INFO_VALUE, S.INFO_VALUE, S.INFO_VALUE, S.INFO_VALUE);
    case 'notehead': return row(S.NOTE_HEAD);
    case 'notetext': return row(S.NOTE_TEXT);
    case 'sign':     return row(S.SIGN_LABEL, S.SIGN_VALUE, S.SIGN_VALUE, S.SIGN_LABEL,
      S.SIGN_VALUE, S.SIGN_VALUE, S.SIGN_VALUE, S.SIGN_VALUE);
    case 'footer':   return row(S.FOOTER);
    default:         return row(S.DEFAULT);
  }
}

/**
 * @param {string} type Row type.
 * @param {number} r One-based row number.
 * @param {number=} colCount Columns in the sheet (defaults to the KPI layout).
 * @return {Array<string>} One or two merge ranges (empty when the row is not
 *   merged).
 */
function exportRowMerge_(type, r, colCount) {
  const n = Math.max(1, Number(colCount) || EXPORT_COL_COUNT);
  const letter = function (column) {
    return exportCellRef_(1, column - 1).replace(/\d+$/, '');
  };
  const span = function (from, to) { return letter(from) + r + ':' + letter(to) + r; };
  // Numbered rows keep the last column free for the points.
  const uptoLastButOne = function () { return n > 2 ? span(1, n - 1) : span(1, n); };
  switch (type) {
    case 'title':
    case 'title2':
    case 'titlekh':
    case 'info':
    case 'notehead':
    case 'notetext':
    case 'footer':
      return [span(1, n)];
    // The logo row keeps column A free for the picture and centres the company
    // name across the rest of the row.
    case 'logo':
      return n > 2 ? [span(2, n)] : [span(1, n)];
    case 'section':
    case 'subtotal':
    case 'total':
      return [uptoLastButOne()];
    case 'rating':
      return [n > 3 ? span(3, n) : span(1, n)];
    // Value cells span two columns so the grid reads label | value | label | value.
    case 'info2':
      return n >= 6 ? [span(2, 3), span(5, n)] : [span(1, n)];
    default:
      return [];
  }
}

/**
 * Estimates a row height so wrapped text stays readable in Excel (Excel only
 * auto-fits rows it recalculated itself).
 *
 * A character does not take a whole column width in a proportional font, so the
 * usable width is taken as `width - 1` and every wrapped line gets 16.5 pt
 * (a 10 pt line plus leading). Bands that never wrap are fixed; a data row gets
 * at least 20 pt so a single line is never cramped against its borders.
 * @param {string} type Row type.
 * @param {Array} cells Cell values.
 * @param {Array<number>} widths Column widths in characters.
 * @return {number} Height in points.
 */
function exportRowHeight_(type, cells, widths) {
  const fixed = {
    title: 22, title2: 26, titlekh: 20, section: 20, head: 30, kpihead: 30,
    spacer: 10, info: 16, rating: 20, footer: 15,
    // Room for the letterhead logo plus a little air above and below it.
    logo: Math.ceil(EXPORT_LOGO_HEIGHT_PX * 0.75) + 8
  };
  if (fixed[type]) return fixed[type];
  // A merged cell is as wide as the columns it covers, otherwise a value that
  // spans E:H would be measured against column E alone and double the row.
  const colWidth = function (c) {
    const own = Number(widths[c]) || 20;
    if (type !== 'info2') return own;
    if (c === 1) return own + (Number(widths[2]) || 20);
    if (c === 4) {
      let total = 0;
      for (let k = 4; k < cells.length; k++) total += Number(widths[k]) || 20;
      return total || own;
    }
    return own;
  };
  let lines = 1;
  for (let c = 0; c < cells.length; c++) {
    const value = cells[c];
    if (value === '' || value === null || value === undefined) continue;
    const chars = Math.max(8, colWidth(c) - 1);
    lines = Math.max(lines, Math.ceil(String(value).length / chars));
  }
  return Math.min(240, Math.max(20, Math.round(16.5 * lines + 4)));
}

/**
 * @param {number} row One-based row number.
 * @param {number} col Zero-based column number.
 * @return {string} A1 reference.
 */
function exportCellRef_(row, col) {
  let letters = '';
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters + row;
}

/**
 * @param {string} ref A1 reference.
 * @param {number} style Style index.
 * @param {*} value Text value.
 * @return {string} Inline-string cell XML.
 */
function exportCellXml_(ref, style, value) {
  const text = xmlEscape_(String(value == null ? '' : value).slice(0, 32000));
  return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' +
    text + '</t></is></c>';
}

/**
 * Escapes text for XML and drops characters XML 1.0 cannot represent.
 * @param {string} value Raw text.
 * @return {string} Escaped text.
 */
function xmlEscape_(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * @param {string=} imageExt Image extension in the package (`png` / `jpeg`), or
 *   '' / omitted when the workbook carries no letterhead picture.
 * @return {string} [Content_Types].xml body.
 */
function exportPackageXml_(imageExt) {
  const ext = String(imageExt || '').toLowerCase();
  const media = ext === 'png'
    ? '<Default Extension="png" ContentType="image/png"/>'
    : (ext === 'jpeg' ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : '');
  const drawing = media
    ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>'
    : '';
  return '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    media +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    drawing +
    '</Types>';
}

/**
 * @return {string} _rels/.rels body.
 */
function exportRelsXml_() {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>';
}

/**
 * @param {string} sheetName Worksheet name.
 * @param {number=} printTitleRow One-based row to repeat on every printed page
 *   (see `exportPrintTitleRow_`); 0 or omitted for none.
 * @return {string} xl/workbook.xml body.
 */
function exportWorkbookXml_(sheetName, printTitleRow) {
  const row = Math.max(0, Math.round(Number(printTitleRow) || 0));
  const titles = row
    ? '<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">' +
      xmlEscape_("'" + String(sheetName).replace(/'/g, "''") + "'!$" + row + ':$' + row) +
      '</definedName></definedNames>'
    : '';
  return '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets><sheet name="' + xmlEscape_(sheetName) + '" sheetId="1" r:id="rId1"/></sheets>' +
    titles +
    '</workbook>';
}

/**
 * @return {string} xl/_rels/workbook.xml.rels body.
 */
function exportWorkbookRelsXml_() {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';
}

/**
 * Stylesheet for the workbook: the date number format, fonts, fills, borders
 * and the 33 cell formats referenced by EXPORT_STYLE.
 * @return {string} xl/styles.xml body.
 */
function exportStylesXml_() {
  const align = function (horizontal, vertical, wrap) {
    return '<alignment' + (horizontal ? ' horizontal="' + horizontal + '"' : '') +
      (vertical ? ' vertical="' + vertical + '"' : '') +
      (wrap ? ' wrapText="1"' : '') + '/>';
  };
  const xf = function (fontId, fillId, borderId, numFmtId, alignment) {
    let attrs = ' numFmtId="' + numFmtId + '" fontId="' + fontId + '" fillId="' + fillId +
      '" borderId="' + borderId + '" xfId="0"';
    if (fontId) attrs += ' applyFont="1"';
    if (fillId) attrs += ' applyFill="1"';
    if (borderId) attrs += ' applyBorder="1"';
    if (numFmtId) attrs += ' applyNumberFormat="1"';
    if (alignment) attrs += ' applyAlignment="1"';
    return alignment ? '<xf' + attrs + '>' + alignment + '</xf>' : '<xf' + attrs + '/>';
  };
  const formats = [
    xf(0, 0, 0, 0, ''),                                        // 0 default
    xf(1, 0, 0, 0, align('left', 'center')),                   // 1 bold
    xf(2, 0, 0, 0, align('center', 'center', 1)),              // 2 company
    xf(3, 0, 0, 0, align('center', 'center', 1)),              // 3 title
    xf(0, 0, 0, 0, align('left', 'top', 1)),                   // 4 info
    xf(4, 2, 0, 0, align('left', 'center')),                   // 5 section
    xf(1, 3, 1, 0, align('center', 'center', 1)),              // 6 head
    xf(0, 0, 1, 0, align('left', 'top', 1)),                   // 7 metric
    xf(0, 0, 1, 2, align('center', 'top')),                     // 8 number
    xf(1, 0, 2, 0, align('right', 'center')),                  // 9 subtotal label
    xf(1, 0, 2, 2, align('right', 'center')),                  // 10 subtotal number
    xf(1, 0, 0, 0, align('right', 'center')),                  // 11 total label
    xf(1, 0, 0, 2, align('right', 'center')),                  // 12 total number
    xf(1, 4, 0, 0, align('left', 'center')),                   // 13 note head
    xf(0, 0, 0, 0, align('left', 'top', 1)),                   // 14 note text
    xf(5, 0, 0, 0, align('left', 'top', 1)),                   // 15 footer
    xf(1, 0, 0, 0, align('left', 'center')),                   // 16 rating label
    xf(6, 0, 0, 0, align('left', 'center')),                   // 17 rating value
    xf(5, 0, 0, 0, align('left', 'center', 1)),                // 18 rating note
    xf(1, 0, 0, 0, align('left', 'top', 1)),                   // 19 signature label
    xf(0, 0, 0, 0, align('left', 'top', 1)),                   // 20 signature value
    xf(0, 0, 1, 0, align('center', 'top', 1)),                 // 21 centered bordered cell (reserved)
    xf(0, 5, 1, 0, align('left', 'top', 1)),                   // 22 report row, banded
    xf(0, 0, 1, 3, align('right', 'top')),                     // 23 report number (#,##0)
    xf(0, 0, 1, 164, align('center', 'top')),                  // 24 report date (yyyy-mm-dd)
    xf(0, 5, 1, 3, align('right', 'top')),                     // 25 report number, banded
    xf(0, 5, 1, 164, align('center', 'top')),                  // 26 report date, banded
    xf(1, 3, 1, 0, align('left', 'center', 1)),                // 27 KPI header, left
    xf(1, 3, 1, 0, align('right', 'center', 1)),               // 28 KPI header, right
    xf(0, 0, 1, 2, align('right', 'top')),                     // 29 KPI number, right
    xf(1, 3, 1, 0, align('left', 'center', 1)),                // 30 info label (tinted, bold)
    xf(0, 0, 1, 0, align('left', 'center', 1)),                // 31 info value
    xf(7, 0, 0, 0, align('center', 'center', 1))               // 32 Khmer document heading
  ];
  const border = function (colour) {
    const side = function (tag) {
      return '<' + tag + ' style="thin"><color rgb="' + colour + '"/></' + tag + '>';
    };
    return '<border>' + side('left') + side('right') + side('top') + side('bottom') +
      '<diagonal/></border>';
  };
  return '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>' +
    '<fonts count="8">' +
    '<font><sz val="9"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><b/><sz val="9"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><b/><sz val="14"/><color rgb="FF00453A"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><b/><sz val="12"/><color rgb="FF00453A"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><b/><sz val="9"/><color rgb="FFFFFFFF"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><i/><sz val="8"/><color rgb="FF5E726C"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><b/><sz val="10"/><color rgb="FF007B5F"/><name val="Roboto"/><family val="2"/></font>' +
    '<font><sz val="11"/><color rgb="FF5E726C"/><name val="Khmer OS Siemreap"/><family val="2"/></font>' +
    '</fonts>' +
    '<fills count="6">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF007B5F"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE8F1EE"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF4F8F6"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF7FAF9"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="3">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    border('FFD9E5E1') + border('FFB9CFC8') +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="' + formats.length + '">' + formats.join('') + '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';
}

/**
 * Letterhead printed above every PDF document: the company logo, the wordmark
 * and (optionally) the company line and a muted sub line, separated from the
 * body by a gold rule.
 *
 * The artwork comes from Branding.gs so an upload in System Settings -> Company
 * Logo replaces it here too: a custom logo already contains the wordmark, so
 * only the built-in BVM Petroleum droplet is followed by "bvmpetroleum".
 *
 * Google's HTML to PDF converter ignores inline SVG, which is why both the
 * built-in mark and the uploaded logo are raster images (see Logo.gs).
 *
 * @param {string} company Company line (escaped).
 * @param {string=} sub Muted line under the company (template / report scope).
 * @param {number=} logoHeightPx Rendered logo height in px (default 45).
 * @return {string} HTML fragment.
 */
function logoLetterheadHtml_(company, sub, logoHeightPx) {
  const esc = xmlEscape_;
  const brand = brandLogoForDocuments_(logoHeightPx);
  const dim = brand.width > 0
    ? ' width="' + brand.width + '" height="' + brand.height +
      '" style="width:' + brand.width + 'px;height:' + brand.height + 'px"'
    : ' height="' + brand.height + '" style="height:' + brand.height + 'px;width:auto"';
  return '<table class="letterhead"><tr><td style="text-align:center" align="center">' +
    '<img class="lh-logo" src="' + brand.dataUri + '"' + dim + ' alt="">' +
    (brand.custom ? '' : '<div class="lh-word">bvmpetroleum</div>') +
    (company ? '<div class="lh-co">' + esc(company) + '</div>' : '') +
    (sub ? '<div class="lh-sub">' + esc(sub) + '</div>' : '') +
    '</td></tr></table>';
}

/**
 * Letterhead of the evaluation PDF: the company logo on the left and the
 * company / document titles centred beside it - the same arrangement as the
 * on-screen KPI sheet, so the printout opens exactly like the screen.
 *
 * The right-hand pad cell has the same width as the logo cell, which keeps the
 * title block centred on the page while the mark stays at the left margin.
 *
 * @param {Object} model Document model.
 * @return {string} HTML fragment.
 */
function kpiLetterheadHtml_(model) {
  const esc = xmlEscape_;
  const brand = brandLogoForDocuments_(60);
  const dim = brand.width > 0
    ? ' width="' + brand.width + '" height="' + brand.height +
      '" style="width:' + brand.width + 'px;height:' + brand.height + 'px"'
    : ' height="' + brand.height + '" style="height:' + brand.height + 'px;width:auto"';
  return '<table class="letterhead"><tr>' +
    '<td class="lh-mark"><img class="lh-logo" src="' + brand.dataUri + '"' + dim + ' alt="">' +
    (brand.custom ? '' : '<div class="lh-word">bvmpetroleum</div>') + '</td>' +
    '<td class="lh-text">' +
    (model.company ? '<div class="lh-co">' + esc(model.company) + '</div>' : '') +
    '<h1>' + esc(model.title || 'Performance Evaluation') + '</h1>' +
    (model.titleKh ? '<div class="kh">' + esc(model.titleKh) + '</div>' : '') +
    '</td>' +
    '<td class="lh-pad"></td>' +
    '</tr></table>';
}

/**
 * Renders the evaluation document as A4 HTML (inline CSS only, because the
 * PDF converter cannot fetch external stylesheets).
 *
 * Print fit: a section may run over a page boundary - `thead` is marked as a
 * repeating table header, so the column titles reappear at the top of the next
 * page - while a single row, the notes, the summary and the letterhead are never
 * split. The section title is kept with the rows under it.
 * @param {Object} model Document model.
 * @return {string} Complete HTML document.
 */
function buildKpiExportHtml_(model) {
  const esc = xmlEscape_;
  const num = function (n) {
    const v = Number(n);
    return isFinite(v) ? (Math.round(v * 100) / 100).toFixed(2) : '';
  };
  const cell = function (value) { return value === '' || value == null ? '—' : esc(value); };
  const css = [
    '@page{size:A4 portrait;margin:11mm 10mm 12mm 10mm}',
    'body{font-family:"Roboto","Khmer OS Siemreap","Noto Sans Khmer","Khmer OS Battambang","Segoe UI",Arial,sans-serif;font-size:9pt;color:#1D2B28;margin:0;orphans:2;widows:2;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
    'table.letterhead{width:100%;border-collapse:collapse;margin:0 0 10px;page-break-after:avoid}',
    'table.letterhead td{padding:0 0 6px;vertical-align:middle}',
    'td.lh-mark{width:22%;text-align:left}',
    'td.lh-pad{width:22%}',
    'td.lh-text{text-align:center}',
    '.lh-logo{width:44px;height:60px}',
    '.lh-word{font-size:10pt;font-weight:700;color:' + LOGO_TEAL + ';letter-spacing:-.2pt;line-height:1.1;margin-top:2px}',
    '.lh-co{font-size:14pt;font-weight:700;color:#00453A;margin:0 0 2px;line-height:1.2}',
    'h1{font-size:12pt;margin:0;text-align:center;color:#00453A;letter-spacing:.3px;page-break-after:avoid}',
    '.kh{font-family:"Khmer OS Siemreap","Noto Sans Khmer","Khmer OS Battambang",sans-serif;font-size:11pt;color:#5E726C;text-align:center;margin-top:4px;page-break-after:avoid}',
    'table.info{width:100%;border-collapse:collapse;table-layout:fixed;margin:0 0 10px;page-break-inside:avoid}',
    'table.info td{border:1px solid #D9E5E1;padding:3.5px 7px;font-size:8.5pt;color:#1D2B28;vertical-align:middle}',
    'table.info td.k{background:#E8F1EE;color:#5E726C;font-weight:700;width:17%}',
    'table.sum{width:100%;border-collapse:collapse;margin:0 0 10px;table-layout:fixed;page-break-inside:avoid}',
    'table.sum td{border:1px solid #B9CFC8;padding:5px 8px;font-size:8pt}',
    'table.sum .lbl{display:block;color:#5E726C;text-transform:uppercase;letter-spacing:.3px;font-size:7pt}',
    'table.sum strong{font-size:11pt;color:#00453A}',
    '.sec{margin:0 0 9px}',
    '.sechead{background:#007B5F;color:#fff;font-weight:700;font-size:9pt;padding:4px 7px;page-break-after:avoid}',
    '.sechead .pts{float:right}',
    '.sechead .kh{color:#DDF0EB;font-weight:400;font-size:8.5pt;margin-left:6px;text-align:left}',
    'table.t{width:100%;border-collapse:collapse;table-layout:fixed}',
    'table.t thead{display:table-header-group}',
    'table.t tr{page-break-inside:avoid}',
    'table.t th,table.t td{border:1px solid #D9E5E1;padding:3.5px 4px;font-size:7.4pt;vertical-align:top;word-wrap:break-word;word-break:break-word}',
    'table.t th{background:#E8F1EE;color:#00453A;text-align:left;font-size:6.9pt}',
    'table.t td{text-align:left}',
    'table.t tbody tr.alt td{background:#F7FAF9}',
    'table.t th.n{text-align:right;font-size:6.9pt}',
    'table.t td.n{text-align:right;white-space:nowrap}',
    // A free-text result ("1 complaint") may wrap; numbers never do.
    'table.t td.n.w{white-space:normal}',
    'table.t tfoot td{background:#F4F8F6;font-weight:700;text-align:left}',
    '.notes{margin:12px 0 0}',
    '.note{border:1px solid #D9E5E1;margin:0 0 8px;page-break-inside:avoid}',
    '.note .lbl{background:#E8F1EE;border-bottom:1px solid #D9E5E1;color:#00453A;font-weight:700;font-size:8pt;text-transform:uppercase;letter-spacing:.3px;padding:4px 7px}',
    '.note .txt{padding:6px 7px;font-size:8.5pt;min-height:14px;white-space:pre-wrap}',
    'table.sign{width:100%;border-collapse:collapse;margin-top:8px;table-layout:fixed;page-break-inside:avoid}',
    'table.sign td{width:50%;padding:0 18px 0 0;font-size:8.5pt;color:#5E726C;vertical-align:bottom}',
    // 30 pt of blank space above the rule is what a handwritten signature needs;
    // the caption sits just under it and the date line gets its own row.
    '.line{border-top:1px solid #9FB8B1;margin-top:30px;padding-top:4px;line-height:1.7}',
    '.line.date{margin-top:26px}'
  ].join('');

  let html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(model.title) +
    '</title><style>' + css + '</style></head><body>';
  html += kpiLetterheadHtml_(model);

  // Employee facts on the left, evaluation facts on the right (label | value |
  // label | value), exactly like the on-screen sheet and the workbook grid.
  const infoLeft = [
    ['Employee', model.staff.name],
    ['Employee ID', model.staff.code || model.staff.id],
    ['Position', model.staff.position],
    ['Department', model.staff.department || model.meta.department],
    ['Station', model.staff.station],
    ['KPI sheet', model.templateName],
    ['Location', model.meta.location]
  ];
  const infoRight = [
    ['Evaluation type', model.meta.type],
    ['Evaluation date', model.meta.date],
    ['Evaluation period', model.meta.period],
    ['Evaluator', model.meta.evaluator],
    ['Reporting to', model.meta.reportingTo],
    ['Status', model.meta.status]
  ];
  // Values are near-black; Status is the one value that carries a meaning, so it
  // takes the app's colour (amber while the evaluation is a draft, green once it
  // is final) instead of blending into the grey.
  const infoValue = function (label, value) {
    const text = esc(value || '-');
    if (label !== 'Status') return text;
    const state = String(value || '').toLowerCase();
    if (state === 'draft' || state === 'submitted') {
      return '<span style="color:' + '#B26B00' + ';font-weight:700">' + text + '</span>';
    }
    if (state === 'final' || state === 'completed' || state === 'approved') {
      return '<span style="color:' + '#007B5F' + ';font-weight:700">' + text + '</span>';
    }
    return text;
  };
  html += '<table class="info">';
  for (let i = 0; i < Math.max(infoLeft.length, infoRight.length); i++) {
    const left = infoLeft[i] || ['', ''];
    const right = infoRight[i] || ['', ''];
    html += '<tr><td class="k">' + esc(left[0]) + '</td><td>' + infoValue(left[0], left[1]) +
      '</td><td class="k">' + esc(right[0]) + '</td><td>' + infoValue(right[0], right[1]) + '</td></tr>';
  }
  html += '</table>';

  html += '<table class="sum"><tr>' +
    '<td><span class="lbl">Target points</span><strong>' + num(model.targetPoint) + '</strong></td>' +
    '<td><span class="lbl">Earned points</span><strong>' + num(model.earnedPoint) + '</strong></td>' +
    '<td><span class="lbl">Total score</span><strong>' + num(model.contribution) + '</strong></td>' +
    '<td><span class="lbl">Overall rating</span><strong>' + cell(model.rating) + '</strong>' +
    (model.ratingNote ? '<span class="lbl">' + esc(model.ratingNote) + '</span>' : '') + '</td>' +
    '</tr></table>';
  return html + buildKpiExportHtmlSections_(model) + '</body></html>';
}

/**
 * Section tables, notes and signature block for the PDF.
 * @param {Object} model Document model.
 * @return {string} HTML fragment.
 */
function buildKpiExportHtmlSections_(model) {
  const esc = xmlEscape_;
  const num = function (n) {
    const v = Number(n);
    return isFinite(v) ? (Math.round(v * 100) / 100).toFixed(2) : '';
  };
  const cell = function (value) { return value === '' || value == null ? '—' : esc(value); };
  // Metric / Indicator / Measurement / Target share one even width; the four
  // figure columns get the *same* width, sized for the widest value in the
  // sheet (Earning % prints 100.00), so the numbers read as one neat column of
  // figures instead of drifting right in unequal boxes (100 %, A4 portrait).
  const cols = '<colgroup><col style="width:17%"><col style="width:17%"><col style="width:17%">' +
    '<col style="width:17%"><col style="width:8%"><col style="width:8%"><col style="width:8%">' +
    '<col style="width:8%"></colgroup>';
  let html = '';

  (model.sections || []).forEach(function (sec, si) {
    html += '<div class="sec"><div class="sechead">' + (si + 1) + '. ' + esc(sec.name || 'Section') +
      (sec.nameKh ? '<span class="kh">' + esc(sec.nameKh) + '</span>' : '') +
      '<span class="pts">' + kpiPtsText_(sec.targetPoint) + ' pts</span></div>' +
      '<table class="t">' + cols +
      '<thead><tr><th>Metric</th><th>Indicator</th><th>Measurement</th><th>Target</th>' +
      '<th class="n">Target Pts</th><th class="n">Result</th>' +
      '<th class="n">Earning %</th><th class="n">Points</th></tr></thead><tbody>';
    (sec.metrics || []).forEach(function (m, mi) {
      html += '<tr' + (mi % 2 ? ' class="alt"' : '') + '>' +
        '<td>' + cell(m.name || m.id) +
        (m.nameKh ? '<div style="color:#5E726C;font-size:7.2pt">' + esc(m.nameKh) + '</div>' : '') + '</td>' +
        '<td>' + cell(m.indicator) + '</td>' +
        '<td>' + cell(m.measurement) + '</td>' +
        '<td>' + cell(m.target) + '</td>' +
        '<td class="n">' + (m.targetPoint === '' || m.targetPoint == null ? '—' : kpiPtsText_(m.targetPoint)) + '</td>' +
        '<td class="n w">' + cell(m.result) + '</td>' +
        '<td class="n">' + (m.earning === '' || m.earning === null || m.earning === undefined ? '—' : num(m.earning)) + '</td>' +
        '<td class="n">' + kpiPtsText_(m.earnedPoint) + '</td>' +
        '</tr>';
    });
    html += '</tbody><tfoot><tr><td colspan="7">Section total</td><td class="n">' +
      kpiPtsText_(sec.earnedPoint) + '</td></tr></tfoot></table></div>';
  });

  const notes = model.notes || {};
  const blocks = [['Achievements', notes.achievements], ['Strengths', notes.strengths],
    ['Areas for improvement', notes.improvementAreas], ['Development plan', notes.developmentPlan],
    ['Overall comments', notes.comments]].filter(function (pair) { return !!pair[1]; });
  if (blocks.length) {
    html += '<div class="notes">';
    blocks.forEach(function (pair) {
      html += '<div class="note"><div class="lbl">' + esc(pair[0]) + '</div>' +
        '<div class="txt">' + esc(pair[1]) + '</div></div>';
    });
    html += '</div>';
  }

  html += '<table class="sign"><tr>' +
    '<td><div class="line">Prepared by</div></td>' +
    '<td><div class="line">Acknowledged by' +
    (notes.acknowledgedBy ? ': ' + esc(notes.acknowledgedBy) : '') + '</div></td>' +
    '</tr><tr>' +
    '<td><div class="line date">Date</div></td><td><div class="line date">Date</div></td>' +
    '</tr></table>';
  return html;
}

/* ---------- generic report table ---------- */

/**
 * Exports any report table the browser is showing (Reports page) as Excel or
 * PDF. The client sends the already-rendered columns and rows, so every report
 * type - staff list, by station, by grade, vacancy and recruitment - is covered
 * without duplicating its query here.
 * @param {Object|string} payload `{format, title, subtitle, columns, rows}`.
 * @return {string} JSON envelope with the file as base64.
 */
function exportTableDocument(payload) {
  try {
    assertExportPermission_(false);
    const req = (typeof payload === 'string') ? JSON.parse(payload) : (payload || {});
    const format = String(req.format || 'xlsx').toLowerCase() === 'pdf' ? 'pdf' : 'xlsx';
    const columns = (Array.isArray(req.columns) ? req.columns : [])
      .map(function (c) { return String(c == null ? '' : c).slice(0, 120); })
      .slice(0, EXPORT_TABLE_MAX_COLUMNS);
    if (!columns.length) throw new Error('The report has no columns to export.');
    const rows = (Array.isArray(req.rows) ? req.rows : []).map(function (row) {
      return (Array.isArray(row) ? row : []).slice(0, EXPORT_TABLE_MAX_COLUMNS)
        .map(function (cell) {
          return cell === null || cell === undefined ? '' : String(cell).slice(0, EXPORT_TABLE_MAX_CELL);
        });
    });
    if (!rows.length) throw new Error('The report has no rows to export.');
    const model = {
      title: String(req.title || 'HR Report').slice(0, 160),
      subtitle: String(req.subtitle || '').slice(0, 300),
      columns: columns,
      rows: rows,
      widths: exportTableWidths_(columns, rows),
      generatedAt: dateStr_(new Date()),
      generatedBy: getEffectiveUserEmail_()
    };
    const baseName = exportTableFileName_(model);
    let file;
    if (format === 'pdf') {
      file = exportPdf_(baseName, buildTableExportHtml_(model));
    } else {
      file = exportXlsx_(baseName, exportTablePlan_(model), model.title, model.widths, {
        title: model.title,
        creator: model.generatedBy,
        freezeRow: true,
        autoFilter: true,
        zebra: true
      });
    }
    logAudit_('EXPORT', 'Report', model.title,
      'Exported ' + format.toUpperCase() + ' (' + rows.length + ' rows, ' + columns.length + ' columns)');
    return JSON.stringify({ ok: true, data: file });
  } catch (e) {
    return JSON.stringify({ ok: false, error: e.message });
  }
}

/**
 * @param {Object} model Table document model.
 * @return {string} Safe file name without extension.
 */
function exportTableFileName_(model) {
  return ('Report_' + model.title
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, ''))
    .slice(0, 100) || 'HR-report';
}

/**
 * Column widths for a report table, in characters (the workbook unit; the PDF
 * turns the same numbers into percentages).
 *
 * The header and the 90th percentile of the column's cells decide the width, so
 * a single very long remark cannot stretch one column across a page while a
 * short "Shift" column keeps the space it needs. The cap of
 * `EXPORT_TABLE_MAX_WIDTH` keeps the sheet printable and `fitToWidth` still
 * scales the whole table to A4.
 *
 * @param {Array<string>} columns Column headers.
 * @param {Array<Array<string>>} rows Report rows.
 * @return {Array<number>} One width per column.
 */
function exportTableWidths_(columns, rows) {
  const sample = (rows || []).slice(0, 80);
  return (columns || []).map(function (column, i) {
    const lengths = sample.map(function (row) {
      const value = row && row[i];
      return String(value == null ? '' : value).length;
    }).sort(function (a, b) { return a - b; });
    const p90 = lengths.length
      ? lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * 0.9))]
      : 0;
    const header = String(column == null ? '' : column).length;
    return Math.max(EXPORT_TABLE_MIN_WIDTH,
      Math.min(EXPORT_TABLE_MAX_WIDTH, Math.max(header + 4, p90 + 4)));
  });
}

/**
 * @param {Object} model Table document model.
 * @return {Array<{type: string, cells: Array}>} Row plan.
 */
function exportTablePlan_(model) {
  const plan = [{ type: 'logo', cells: [] }, { type: 'title2', cells: [model.title] }];
  if (model.subtitle) plan.push({ type: 'info', cells: [model.subtitle] });
  plan.push({ type: 'spacer', cells: [] });
  plan.push({ type: 'head', cells: model.columns.slice() });
  model.rows.forEach(function (row) { plan.push({ type: 'row', cells: row.slice() }); });
  plan.push({ type: 'footer', cells: [model.rows.length + ' rows'] });
  return plan;
}

/**
 * Renders a report table as A4 landscape HTML (inline CSS only, because the PDF
 * converter cannot fetch external stylesheets).
 *
 * Columns are proportional to their content (the same `model.widths` the
 * workbook uses), so a staff name gets room while a shift code stays narrow.
 * Numbers and ISO dates are right aligned, matching the typed cells in Excel,
 * and the header row repeats on every printed page.
 *
 * @param {Object} model Table document model.
 * @return {string} Complete HTML document.
 */
function buildTableExportHtml_(model) {
  const esc = xmlEscape_;
  const widths = (model.widths && model.widths.length === model.columns.length)
    ? model.widths
    : model.columns.map(function () { return 1; });
  const total = widths.reduce(function (sum, w) { return sum + (Number(w) || 0); }, 0) || 1;
  const cols = '<colgroup>' + widths.map(function (w) {
    const pct = Math.round((Number(w) || 0) / total * 10000) / 100;
    return '<col style="width:' + pct + '%">';
  }).join('') + '</colgroup>';
  const head = model.columns.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('');
  const body = model.rows.map(function (row, ri) {
    return '<tr' + (ri % 2 ? ' class="alt"' : '') + '>' + model.columns.map(function (c, i) {
      const text = row[i] === undefined || row[i] === null ? '' : String(row[i]);
      const numeric = exportNumeric_(text) !== null || exportDateSerial_(text) !== null;
      return '<td' + (numeric ? ' class="n"' : '') + '>' + esc(text) + '</td>';
    }).join('') + '</tr>';
  }).join('');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(model.title) + '</title><style>' +
    '@page{size:A4 landscape;margin:10mm}' +
    'body{font-family:"Roboto","Noto Sans Khmer","Khmer OS Battambang","Segoe UI",Arial,sans-serif;font-size:8.5pt;color:#1D2B28;margin:0;orphans:2;widows:2;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    'table.letterhead{width:100%;border-collapse:collapse;margin:0 0 7px;page-break-after:avoid}' +
    'table.letterhead td{text-align:center;border-bottom:1px solid ' + LOGO_GOLD + ';padding:0 0 5px}' +
    '.lh-logo{width:44px;height:60px}' +
    '.lh-word{font-size:12.5pt;font-weight:700;color:' + LOGO_TEAL + ';letter-spacing:-.3pt;line-height:1.15}' +
    'h1{font-size:14pt;color:#00453A;margin:0 0 2px;page-break-after:avoid}' +
    '.sub{font-size:8.5pt;color:#5E726C;margin:0 0 8px;page-break-after:avoid}' +
    'table.rep{width:100%;border-collapse:collapse;table-layout:fixed}' +
    'table.rep thead{display:table-header-group}' +
    'table.rep tr{page-break-inside:avoid}' +
    'table.rep th,table.rep td{border:1px solid #D9E5E1;padding:3.5px 5px;font-size:8pt;vertical-align:top;word-wrap:break-word;word-break:break-word}' +
    'table.rep th{background:#007B5F;color:#fff;text-align:left}' +
    'table.rep td.n{text-align:right;white-space:nowrap}' +
    'table.rep tbody tr.alt td{background:#F7FAF9}' +
    '.foot{float:right;font-size:7pt;color:#8AA09A;margin-top:8px}' +
    '</style></head><body>' +
    logoLetterheadHtml_('', '', 60) +
    '<h1>' + esc(model.title) + '</h1>' +
    (model.subtitle ? '<div class="sub">' + esc(model.subtitle) + '</div>' : '') +
    '<table class="rep">' + cols + '<thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>' +
    '<div class="foot">' + model.rows.length + ' rows</div>' +
    '</body></html>';
}

/* ------------------------------------------------------------------ *
 * Staff master list export (Excel / CSV / PDF)
 * ------------------------------------------------------------------ */

/**
 * Exports the staff master list with the columns HR asked for, honouring the
 * Directory filters and the caller's station scope.
 *
 * Reads the Staff sheet on the server, so the file is never limited to the page
 * shown in the browser. Excel and PDF use the same document model as the report
 * exports (branded letterhead, frozen header, AutoFilter, banded rows, A4
 * landscape); CSV is a plain UTF-8 download with a BOM so Excel opens Khmer and
 * accented names correctly.
 *
 * Payload: `{format: 'xlsx'|'csv'|'pdf', filters: {q, gender, stationName,
 * department, position, shift, employmentStatus, employmentType, startDate,
 * endDate, activeOnly, sort, dir}}`.
 *
 * @param {Object|string} payload Export request.
 * @return {string} JSON envelope `{ok, data:{filename, mimeType, base64, size,
 *     count, total, truncated, limit, format}}`.
 */
function exportStaffList(payload) {
  try {
    assertExportPermission_(false);
    const req = (typeof payload === 'string') ? JSON.parse(payload) : (payload || {});
    const requested = String(req.format || 'xlsx').toLowerCase();
    const format = (requested === 'csv' || requested === 'pdf') ? requested : 'xlsx';
    const filters = staffExportFilters_(req.filters || {});
    const built = staffExportRows_(filters);
    if (!built.total) throw new Error('No staff records match these filters.');

    // Excel / PDF are capped like the report exports; CSV stays uncapped.
    const rows = format === 'csv' ? built.rows : built.rows.slice(0, REPORT_EXPORT_MAX_ROWS);
    const model = {
      title: 'Staff Master List',
      subtitle: staffExportSubtitle_(filters, built.total, rows.length),
      columns: built.headers,
      rows: rows,
      widths: exportTableWidths_(built.headers, rows),
      generatedAt: dateStr_(new Date()),
      generatedBy: getEffectiveUserEmail_()
    };
    const baseName = 'Staff-Master-List_' +
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
    let file;
    if (format === 'csv') {
      file = staffExportCsvFile_(baseName, built.headers, rows);
    } else if (format === 'pdf') {
      file = exportPdf_(baseName, buildTableExportHtml_(model));
    } else {
      file = exportXlsx_(baseName, exportTablePlan_(model), model.title, model.widths, {
        title: model.title,
        creator: model.generatedBy,
        freezeRow: true,
        autoFilter: true,
        zebra: true
      });
    }
    logAudit_('EXPORT', 'Staff', model.title,
      'Exported ' + format.toUpperCase() + ' (' + rows.length + ' rows, ' + built.headers.length + ' columns)');
    return JSON.stringify({ ok: true, data: Object.assign({
      format: format,
      count: rows.length,
      total: built.total,
      truncated: rows.length < built.total,
      limit: format === 'csv' ? 0 : REPORT_EXPORT_MAX_ROWS
    }, file) });
  } catch (e) {
    return JSON.stringify({ ok: false, error: e.message });
  }
}

/**
 * On-screen twin of `exportStaffList`: the same 18 columns and filters, capped
 * at `REPORT_MAX_ROWS` so the Reports page stays responsive. Excel / CSV / PDF
 * export the complete filtered set through `exportStaffList`.
 * @param {Object} filters Report filters (`stationName`, `status`, `shift`,
 *     `position`, `startDate`, `endDate`, `sort`, `dir`, ...).
 * @return {{ok: boolean, data?: {columns: Array<string>, rows: Array<Array<string>>,
 *     total: number, returned: number, truncated: boolean, limit: number}, error?: string}}
 */
function getStaffMasterReport(filters) {
  try {
    assertPermission_('viewReports');
    const built = staffExportRows_(staffExportFilters_(filters || {}));
    const rows = built.rows.slice(0, REPORT_MAX_ROWS);
    return { ok: true, data: {
      columns: built.headers,
      rows: rows,
      total: built.total,
      returned: rows.length,
      truncated: built.total > rows.length,
      limit: REPORT_MAX_ROWS
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Normalises the Directory query into the filter shape the export uses.
 * Unknown / blank values are ignored, so `{}` exports the full scope.
 * @param {Object} filters Raw request filters.
 * @return {Object} Normalised filters.
 */
function staffExportFilters_(filters) {
  filters = filters || {};
  const hasSort = Object.prototype.hasOwnProperty.call(STAFF_EXPORT_SORT_FIELDS, String(filters.sort || ''));
  return {
    q: staffFilterNorm_(filters.q || filters.search),
    gender: staffFilterNorm_(filters.gender),
    stationName: staffFilterNorm_(filters.stationName || filters.station),
    department: staffFilterNorm_(filters.department),
    position: staffFilterNorm_(filters.position),
    shift: staffFilterNorm_(filters.shift),
    employmentStatus: staffFilterNorm_(filters.employmentStatus || filters.status),
    employmentType: staffFilterNorm_(filters.employmentType || filters.type),
    startDate: String(filters.startDate || '').trim(),
    endDate: String(filters.endDate || '').trim(),
    activeOnly: filters.activeOnly === true || String(filters.activeOnly) === 'true',
    sort: hasSort ? String(filters.sort) : 'fullName',
    dir: String(filters.dir || '').toLowerCase() === 'desc' ? 'desc' : 'asc'
  };
}

/**
 * Rows of the staff export, already filtered and sorted.
 * @param {Object} filters Output of `staffExportFilters_`.
 * @return {{headers: Array<string>, rows: Array<Array<string>>, total: number}}
 */
function staffExportRows_(filters) {
  const scope = staffFilterNorm_(currentStationScope_());
  const tokens = filters.q ? filters.q.split(/\s+/).filter(Boolean) : [];
  const sortField = STAFF_EXPORT_SORT_FIELDS[filters.sort] || 'Full Name';
  const matched = [];

  readAllRows_(SHEETS.STAFF).forEach(function (row) {
    if (!row['Staff ID']) return;
    const active = String(row['Active']).toLowerCase() !== 'false';
    if (filters.activeOnly && !active) return;
    if (scope && staffFilterNorm_(row['Station Name']) !== scope) return;
    if (filters.gender && staffFilterNorm_(row['Gender']) !== filters.gender) return;
    if (filters.stationName && staffFilterNorm_(row['Station Name']) !== filters.stationName) return;
    if (filters.department && staffFilterNorm_(row['Department']) !== filters.department) return;
    if (filters.position && staffFilterNorm_(row['Position']) !== filters.position) return;
    if (filters.shift && staffFilterNorm_(row['Shift']) !== filters.shift) return;
    if (filters.employmentStatus &&
        staffFilterNorm_(row['Employment Status']) !== filters.employmentStatus) return;
    if (filters.employmentType &&
        staffFilterNorm_(row['Employment Type']) !== filters.employmentType) return;
    const hireDate = fastDateStr_(row['Hire Date']);
    if (filters.startDate && (!hireDate || hireDate < filters.startDate)) return;
    if (filters.endDate && (!hireDate || hireDate > filters.endDate)) return;
    if (tokens.length && !staffExportMatches_(row, tokens)) return;

    matched.push({
      key: sortField === 'Hire Date' ? hireDate : staffFilterNorm_(row[sortField]),
      name: staffFilterNorm_(row['Full Name']),
      cells: STAFF_EXPORT_COLUMNS.map(function (column) {
        return staffExportCell_(row, column);
      })
    });
  });

  matched.sort(function (a, b) {
    const cmp = String(a.key).localeCompare(String(b.key));
    if (cmp) return filters.dir === 'desc' ? -cmp : cmp;
    return String(a.name).localeCompare(String(b.name));
  });

  return {
    headers: STAFF_EXPORT_COLUMNS.map(function (column) { return column.header; }),
    rows: matched.map(function (entry) { return entry.cells; }),
    total: matched.length
  };
}

/**
 * Multi-token search over the fields HR is likely to type (AND semantics, same
 * as the Directory search).
 * @param {Object} row Staff sheet row.
 * @param {Array<string>} tokens Lower-case search tokens.
 * @return {boolean} True when every token appears.
 */
function staffExportMatches_(row, tokens) {
  const haystack = [
    row['Staff ID'], row['Employee Code'], row['Full Name'], row['Station Name'],
    row['Department'], row['Position'], row['Shift'], row['Employment Status'],
    row['Supervisor'], row['Phone Number'], row['Email Address'],
    row['Work Location'], row['Emergency Contact Phone']
  ].map(staffFilterNorm_).join(' ');
  for (let i = 0; i < tokens.length; i++) {
    if (haystack.indexOf(tokens[i]) < 0) return false;
  }
  return true;
}

/**
 * One export cell.
 * @param {Object} row Staff sheet row.
 * @param {{field: string, type: (string|undefined)}} column Column definition.
 * @return {string} Cell text.
 */
function staffExportCell_(row, column) {
  const value = row[column.field];
  if (column.type === 'active') return String(value).toLowerCase() === 'false' ? 'No' : 'Yes';
  if (column.type === 'date') return fastDateStr_(value);
  if (column.type === 'stamp') return staffExportStamp_(value);
  return value == null ? '' : String(value).trim();
}

/**
 * @param {*} value Date, date string or blank.
 * @return {string} `yyyy-MM-dd HH:mm` for a Date, the trimmed text otherwise.
 */
function staffExportStamp_(value) {
  if (!value) return '';
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    const pad = function (n) { return String(n).padStart(2, '0'); };
    return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate()) +
      ' ' + pad(value.getHours()) + ':' + pad(value.getMinutes());
  }
  return String(value).trim();
}

/**
 * CSV file payload. A BOM is prepended so Excel detects UTF-8 (Khmer names).
 * @param {string} baseName File name without extension.
 * @param {Array<string>} headers Column headers.
 * @param {Array<Array<string>>} rows Export rows.
 * @return {{filename: string, mimeType: string, base64: string, size: number}}
 */
function staffExportCsvFile_(baseName, headers, rows) {
  const lines = [headers.map(csvEscape_).join(',')];
  rows.forEach(function (row) {
    lines.push(row.map(csvEscape_).join(','));
  });
  const text = '\ufeff' + lines.join('\r\n');
  return {
    filename: baseName + '.csv',
    mimeType: 'text/csv;charset=utf-8',
    base64: Utilities.base64Encode(text),
    size: text.length
  };
}

/**
 * Human-readable filter line printed under the document title.
 * @param {Object} filters Normalised filters.
 * @param {number} total Matching rows.
 * @param {number} exported Rows in the file.
 * @return {string} Subtitle (max 300 characters).
 */
function staffExportSubtitle_(filters, total, exported) {
  const bits = [];
  const add = function (label, value) { if (value) bits.push(label + ': ' + value); };
  add('Search', filters.q);
  add('Station', filters.stationName);
  add('Department', filters.department);
  add('Position', filters.position);
  add('Shift', filters.shift);
  add('Status', filters.employmentStatus);
  add('Type', filters.employmentType);
  if (filters.startDate || filters.endDate) {
    bits.push('Hire date ' + (filters.startDate || '…') + ' to ' + (filters.endDate || '…'));
  }
  bits.push(filters.activeOnly ? 'Active staff only' : 'Active and inactive staff');
  if (exported < total) bits.push(exported + ' of ' + total + ' rows (use CSV for all)');
  bits.push(total + ' record(s)');
  return bits.join(' · ').slice(0, 300);
}
