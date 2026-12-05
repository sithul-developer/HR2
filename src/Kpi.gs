/**
 * Kpi.gs  -  Dynamic KPI templates: storage, scope resolution, server-side
 * point calculation and the overall performance rating.
 *
 * Storage  ('KPI Templates' sheet - one row per template)
 *   Template ID | Name | Name (Khmer) | Title | Title (Khmer) | Company |
 *   Department | Position | Employment Type | Sections | Ratings |
 *   Is Default | Active | Version | Metric Count | Target Points | Notes |
 *   Created At | Created By | Updated At | Updated By
 *
 *   `Sections` and `Ratings` hold JSON, so a template can carry any number of
 *   sections and any number of metrics per section. Nothing about the shape of
 *   an evaluation sheet is hard-coded any more.
 *
 * Model
 *   template.sections[].metrics[] = { id, name, nameKh, indicator,
 *                                     measurement, target, targetPoint,
 *                                     targetValue?, direction?, unit? }
 *   values      = { <metricId>: { result, earning, auto } }  // earning = 0-200 %
 *   earnedPoint = targetPoint * earning / 100
 *   total       = sum(earnedPoint)
 *   rating      = template.ratings lookup on the total
 *
 * Automatic earning %
 *   A metric with a `direction` derives its earning percentage from the numeric
 *   part of `result` instead of asking the evaluator to type it:
 *     points (default)             : earning = result / targetPoint * 100
 *     higher (at least the target) : earning = result / targetValue * 100
 *     lower  (at most the target)  : earning = result <= target ? 100
 *                                             : targetValue / result * 100
 *   `points` needs nothing but the metric's Target Pts, so "result 8 of 10
 *   points" earns 80 %; `higher` / `lower` compare the result against the
 *   numeric `targetValue` in the metric's own unit. Results are parsed from
 *   free text ("52 %", "1,200 L", "<= 2 mistakes"), clamped to 0-200 % and
 *   rounded to two decimals. Typing into the Earning % box sends `auto: false`
 *   for that metric and the typed figure wins, so a qualitative judgement can
 *   always override the formula. A metric without a direction, or without the
 *   numbers its direction needs, stays manual (typed earning, 0-200 %).
 *
 * Scope resolution  (which template a staff member gets)
 *   A blank Department / Position / Employment Type means "any". A template is
 *   only eligible when every non-blank scope field equals the staff record, so
 *   a cashier never inherits the station manager sheet. The most specific
 *   template wins (department 4 pts, position 2, employment type 1); ties go to
 *   the default template.
 */

/* ---------- public API ---------- */

/**
 * All templates as light summaries, for pickers and the settings list.
 * @return {{ok: boolean, data?: {templates: Array, defaultId: string}, error?: string}}
 */
function getKpiTemplates() {
  try {
    assertPermission_('viewStaff');
    const templates = kpiTemplateSummaries_();
    return { ok: true, data: { templates: templates, defaultId: kpiDefaultId_(templates) } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * One full template (evaluation form + settings editor).
 * Without an id the default / generic template is returned.
 * @param {string=} templateId Template ID.
 * @return {{ok: boolean, data?: {template: Object, templates: Array}, error?: string}}
 */
function getKpiTemplate(templateId) {
  try {
    assertPermission_('viewStaff');
    const id = String(templateId || '').trim();
    let template = id ? getKpiTemplate_(id) : null;
    if (id && !template) throw new Error('KPI template not found: ' + id);
    if (!template) template = resolveKpiTemplateFor_(null, '').template;
    return { ok: true, data: { template: template, templates: kpiTemplateSummaries_() } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Template that applies to a staff member, plus the reason it was picked.
 * @param {string} staffId Staff ID.
 * @param {string=} templateId Explicit template override (from the form picker).
 * @return {{ok: boolean, data?: {template: Object, matchedBy: string, templates: Array, defaultId: string}, error?: string}}
 */
function getKpiTemplateForStaff(staffId, templateId) {
  try {
    assertPermission_('viewStaff');
    const resolved = resolveKpiTemplateFor_(getStaffKpiScope_(staffId), templateId || '');
    return { ok: true, data: {
      template: resolved.template, matchedBy: resolved.matchedBy,
      templates: kpiTemplateSummaries_(), defaultId: kpiDefaultId_()
    } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* ---------- JSON string channel ----------
 * `google.script.run` marshals return values through the sandboxed iframe. When
 * that object channel drops a nested payload the success handler receives
 * `null` ("Bad response" on the client). A plain string always survives the
 * trip, so every read API above also has a `...Json` twin. The client prefers
 * the twin and falls back to the object call, so a marshalling quirk can never
 * block the evaluation form again.
 */

/**
 * @return {string} JSON for `getKpiTemplates()`.
 */
function getKpiTemplatesJson() {
  return kpiResultJson_(getKpiTemplates);
}

/**
 * @param {string=} templateId Template ID.
 * @return {string} JSON for `getKpiTemplate(templateId)`.
 */
function getKpiTemplateJson(templateId) {
  return kpiResultJson_(function () { return getKpiTemplate(templateId); });
}

/**
 * @param {string} staffId Staff ID.
 * @param {string=} templateId Explicit template override.
 * @return {string} JSON for `getKpiTemplateForStaff(staffId, templateId)`.
 */
function getKpiTemplateForStaffJson(staffId, templateId) {
  return kpiResultJson_(function () { return getKpiTemplateForStaff(staffId, templateId); });
}

/**
 * Runs a KPI read function and serialises its envelope, never throwing (a
 * thrown error would surface to the client as a null response, which is exactly
 * what this channel exists to avoid).
 * @param {function(): Object} fn Envelope producer.
 * @return {string} JSON text.
 */
function kpiResultJson_(fn) {
  try {
    return JSON.stringify(fn());
  } catch (e) {
    return JSON.stringify({ ok: false, error: 'KPI response could not be serialised: ' + e.message });
  }
}

/* ---------- template management (System Settings) ---------- */

/**
 * Creates or updates a template. Sections, metrics and rating bands are
 * validated server-side, so a malformed payload can never reach the sheet.
 * @param {Object|string} payload Template object, `{template: ...}` wrapper or JSON string.
 * @return {{ok: boolean, data?: {template: Object, templates: Array}, error?: string}}
 */
function saveKpiTemplate(payload) {
  try {
    assertPermission_('manageSettings');
    const input = (payload && typeof payload === 'object' && payload.template) ? payload.template : payload;
    const clean = sanitizeKpiTemplate_(input);
    const rows = getKpiTemplateRows_();
    const existing = clean.templateId
      ? rows.filter(function (r) { return String(r['Template ID']) === clean.templateId; })[0]
      : null;
    const isNew = !existing;
    if (isNew) {
      clean.templateId = clean.templateId || nextKpiTemplateId_(clean.name, rows);
      clean.version = 1;
    } else {
      clean.version = (Number(existing['Version']) || 1) + 1;
    }
    const otherDefaults = rows.filter(function (r) {
      return String(r['Template ID']) !== clean.templateId && kpiBool_(r['Is Default']);
    });
    if (clean.isDefault) {
      otherDefaults.forEach(function (r) {
        updateRowByIndex_(SHEETS.KPI_TEMPLATES, r.__row, { 'Is Default': false, 'Updated At': new Date() });
      });
    } else if (!otherDefaults.length) {
      clean.isDefault = true;   // the system always keeps exactly one default
    }
    writeKpiTemplateRow_(clean, existing || null);
    logAudit_(isNew ? 'CREATE' : 'UPDATE', 'KPI Template', clean.templateId,
      clean.name + ' - ' + kpiMetricCount_(clean) + ' metrics, ' + kpiTotalPoints_(clean) + ' pts, v' + clean.version);
    return { ok: true, data: { template: clean, templates: kpiTemplateSummaries_() } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Copies a template, including its sections and rating bands.
 * @param {string} templateId Source template.
 * @param {string=} name Name for the copy.
 * @return {{ok: boolean, data?: {template: Object, templates: Array}, error?: string}}
 */
function duplicateKpiTemplate(templateId, name) {
  try {
    assertPermission_('manageSettings');
    const row = findRowByPrimaryKey_(SHEETS.KPI_TEMPLATES, 'Template ID', String(templateId));
    if (!row) throw new Error('KPI template not found.');
    const copy = kpiTemplateFromRow_(row);
    const rows = getKpiTemplateRows_();
    copy.name = String(name || (copy.name + ' copy')).slice(0, 120);
    copy.templateId = nextKpiTemplateId_(copy.name, rows);
    copy.isDefault = false;
    copy.active = true;
    copy.version = 1;
    writeKpiTemplateRow_(copy, null);
    logAudit_('CREATE', 'KPI Template', copy.templateId, 'Duplicated from ' + templateId);
    return { ok: true, data: { template: copy, templates: kpiTemplateSummaries_() } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Deletes a template. The last remaining template cannot be deleted, and a
 * deleted default is replaced automatically by the newest active template.
 * @param {string} templateId Template ID.
 * @return {{ok: boolean, data?: {deleted: boolean, templates: Array}, error?: string}}
 */
function deleteKpiTemplate(templateId) {
  try {
    assertPermission_('manageSettings');
    const row = findRowByPrimaryKey_(SHEETS.KPI_TEMPLATES, 'Template ID', String(templateId));
    if (!row) throw new Error('KPI template not found.');
    const rows = getKpiTemplateRows_();
    if (rows.length <= 1) throw new Error('At least one KPI template must exist - edit this one instead of deleting it.');
    const wasDefault = kpiBool_(row['Is Default']);
    getSheet(SHEETS.KPI_TEMPLATES).deleteRow(row.__row);
    if (wasDefault) {
      const rest = getKpiTemplateRows_();
      const next = rest.filter(function (r) { return kpiBool_(r['Active']) !== false; })
        .sort(function (a, b) { return (Number(b['Version']) || 0) - (Number(a['Version']) || 0); })[0] || rest[0];
      if (next) updateRowByIndex_(SHEETS.KPI_TEMPLATES, next.__row, { 'Is Default': true, 'Updated At': new Date() });
    }
    logAudit_('DELETE', 'KPI Template', String(templateId), String(row['Name'] || ''));
    return { ok: true, data: { deleted: true, templates: kpiTemplateSummaries_() } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Marks one template as the default fallback for everyone else.
 * @param {string} templateId Template ID.
 * @return {{ok: boolean, data?: {templateId: string, templates: Array}, error?: string}}
 */
function setDefaultKpiTemplate(templateId) {
  try {
    assertPermission_('manageSettings');
    const target = String(templateId);
    const rows = getKpiTemplateRows_();
    const row = rows.filter(function (r) { return String(r['Template ID']) === target; })[0];
    if (!row) throw new Error('KPI template not found.');
    rows.forEach(function (r) {
      const shouldBeDefault = String(r['Template ID']) === target;
      if (kpiBool_(r['Is Default']) !== shouldBeDefault) {
        updateRowByIndex_(SHEETS.KPI_TEMPLATES, r.__row, { 'Is Default': shouldBeDefault, 'Updated At': new Date() });
      }
    });
    logAudit_('UPDATE', 'KPI Template', target, 'Set as default template');
    return { ok: true, data: { templateId: target, templates: kpiTemplateSummaries_() } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* ---------- storage helpers ---------- */

/**
 * @return {Array<Object>} Raw `KPI Templates` rows.
 */
function getKpiTemplateRows_() {
  return readAllRows_(SHEETS.KPI_TEMPLATES);
}

/**
 * @return {Array<Object>} Light template descriptors (default first).
 *   Before the sheet is seeded the built-in template is reported as the single
 *   entry, so the settings list is never empty and the default sheet can be
 *   edited (saving it materialises the row).
 */
function kpiTemplateSummaries_() {
  const rows = getKpiTemplateRows_();
  if (!rows.length) return [kpiTemplateSummary_(normalizeKpiTemplate_(DEFAULT_KPI_TEMPLATE))];
  return rows.map(function (r) {
    return kpiTemplateSummary_(kpiTemplateFromRow_(r));
  }).sort(function (a, b) {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

/**
 * @param {Object} tpl Normalised template.
 * @return {Object} Summary used by pickers and the settings list.
 */
function kpiTemplateSummary_(tpl) {
  return {
    templateId: tpl.templateId,
    name: tpl.name,
    nameKh: tpl.nameKh,
    title: tpl.title,
    department: tpl.department,
    position: tpl.position,
    employmentType: tpl.employmentType,
    isDefault: !!tpl.isDefault,
    active: tpl.active !== false,
    version: Number(tpl.version) || 1,
    sectionCount: (tpl.sections || []).length,
    metricCount: kpiMetricCount_(tpl),
    targetPoint: kpiTotalPoints_(tpl),
    updatedAt: dateStr_(tpl.updatedAt)
  };
}

/**
 * @param {Array=} templates Summaries (read when omitted).
 * @return {string} Template ID flagged as default (or the first one).
 */
function kpiDefaultId_(templates) {
  const list = templates || kpiTemplateSummaries_();
  const def = list.filter(function (t) { return t.isDefault; })[0] || list[0];
  return def ? def.templateId : '';
}

/**
 * Converts a `KPI Templates` row (JSON columns) into a template object.
 * @param {Object} row Sheet row.
 * @return {Object} Normalised template.
 */
function kpiTemplateFromRow_(row) {
  const parse = function (value) {
    if (!value) return null;
    if (typeof value === 'object') return value;
    try { return JSON.parse(String(value)); } catch (e) { return null; }
  };
  const activeRaw = row['Active'];
  const tpl = normalizeKpiTemplate_({
    templateId: row['Template ID'],
    name: row['Name'],
    nameKh: row['Name (Khmer)'],
    title: row['Title'],
    titleKh: row['Title (Khmer)'],
    company: row['Company'],
    department: row['Department'],
    position: row['Position'],
    employmentType: row['Employment Type'],
    sections: parse(row['Sections']),
    ratings: parse(row['Ratings']),
    isDefault: kpiBool_(row['Is Default']),
    active: (activeRaw === '' || activeRaw === null || activeRaw === undefined) ? true : kpiBool_(activeRaw),
    version: Number(row['Version']) || 1,
    notes: row['Notes']
  });
  tpl.createdAt = dateStr_(row['Created At']);
  tpl.createdBy = row['Created By'] || '';
  tpl.updatedAt = dateStr_(row['Updated At']);
  tpl.updatedBy = row['Updated By'] || '';
  return tpl;
}

/**
 * Writes a template back to the sheet (insert or update in place).
 * @param {Object} tpl Normalised template.
 * @param {Object|null} row Existing sheet row, or null to append.
 * @return {void}
 */
function writeKpiTemplateRow_(tpl, row) {
  const now = new Date();
  const me = getEffectiveUserEmail_();
  const values = {
    'Template ID': tpl.templateId,
    'Name': tpl.name,
    'Name (Khmer)': tpl.nameKh,
    'Title': tpl.title,
    'Title (Khmer)': tpl.titleKh,
    'Company': tpl.company,
    'Department': tpl.department,
    'Position': tpl.position,
    'Employment Type': tpl.employmentType,
    'Sections': JSON.stringify(tpl.sections || []),
    'Ratings': JSON.stringify(tpl.ratings || []),
    'Is Default': !!tpl.isDefault,
    'Active': tpl.active !== false,
    'Version': Number(tpl.version) || 1,
    'Metric Count': kpiMetricCount_(tpl),
    'Target Points': kpiTotalPoints_(tpl),
    'Notes': tpl.notes || '',
    'Updated At': now,
    'Updated By': me
  };
  if (row) updateRowByIndex_(SHEETS.KPI_TEMPLATES, row.__row, values);
  else {
    values['Created At'] = now;
    values['Created By'] = me;
    writeRow_(SHEETS.KPI_TEMPLATES, values);
  }
}

/**
 * Builds a readable, unique template id such as `KPI-FINANCE-2`.
 * @param {string} name Template name.
 * @param {Array<Object>=} rows Existing rows.
 * @return {string} Unused template id.
 */
function nextKpiTemplateId_(name, rows) {
  const slug = String(name || 'TEMPLATE').toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
  const base = 'KPI-' + (slug || 'TEMPLATE');
  const taken = (rows || []).map(function (r) { return String(r['Template ID']); });
  let id = base, n = 2;
  while (taken.indexOf(id) !== -1) { id = base + '-' + n; n++; }
  return id;
}

/**
 * Seeds the template sheet on first use. An existing `KPI_TEMPLATE` Config
 * value (the single-template version of the app) is migrated instead of being
 * thrown away.
 * @return {{seeded: boolean, templateId?: string}}
 */
function seedKpiTemplates_() {
  if (getKpiTemplateRows_().length) return { seeded: false };
  let legacy = null;
  try { legacy = getConfigValue_('KPI_TEMPLATE'); } catch (e) { legacy = null; }
  const base = (legacy && Array.isArray(legacy.sections) && legacy.sections.length)
    ? legacy : DEFAULT_KPI_TEMPLATE;
  const tpl = normalizeKpiTemplate_(base);
  tpl.templateId = tpl.templateId || DEFAULT_KPI_TEMPLATE.templateId;
  tpl.name = tpl.name || DEFAULT_KPI_TEMPLATE.name;
  tpl.title = tpl.title || DEFAULT_KPI_TEMPLATE.title;
  tpl.isDefault = true;
  tpl.active = true;
  tpl.version = 1;
  writeKpiTemplateRow_(tpl, null);
  return { seeded: true, templateId: tpl.templateId };
}

/**
 * @param {string=} templateId Template ID.
 * @return {Object|null} Template, or null when the id is unknown.
 */
function getKpiTemplate_(templateId) {
  const id = String(templateId || '').trim();
  if (id) {
    const row = getKpiTemplateRows_().filter(function (r) { return String(r['Template ID']) === id; })[0];
    if (row) return kpiTemplateFromRow_(row);
    // Not seeded yet: the built-in default is still editable / savable.
    if (id === DEFAULT_KPI_TEMPLATE.templateId) return normalizeKpiTemplate_(DEFAULT_KPI_TEMPLATE);
    return null;
  }
  return resolveKpiTemplateFor_(null, '').template;
}

/**
 * Picks the template for a staff member (or the default when staff is null).
 * @param {Object|null} staff `{department, position, employmentType}`.
 * @param {string=} templateId Explicit override.
 * @return {{template: Object, matchedBy: string}}
 */
function resolveKpiTemplateFor_(staff, templateId) {
  const all = getKpiTemplateRows_().map(kpiTemplateFromRow_);
  if (!all.length) return { template: normalizeKpiTemplate_(DEFAULT_KPI_TEMPLATE), matchedBy: 'Built-in default' };
  const wanted = String(templateId || '').trim();
  if (wanted) {
    const explicit = all.filter(function (t) { return t.templateId === wanted; })[0];
    if (explicit) return { template: explicit, matchedBy: '' };
  }
  const active = all.filter(function (t) { return t.active !== false; });
  const pool = active.length ? active : all;
  let best = null, bestScore = -1, bestMatched = 'Fallback template';
  pool.forEach(function (t) {
    const score = staff ? scopeMatchScore_(t, staff) : 0;
    if (staff && score === null) return;
    if (score > bestScore || (score === bestScore && t.isDefault && !(best && best.isDefault))) {
      best = t;
      bestScore = score;
      bestMatched = score > 0 ? scopeLabel_(t) : (t.isDefault ? 'Default template' : 'Generic template');
    }
  });
  if (best) return { template: best, matchedBy: bestMatched };
  // Every template is scoped away from this staff member: fall back to the
  // default (or the first template) so an evaluation can still be recorded.
  const fallback = pool.filter(function (t) { return t.isDefault; })[0] || pool[0];
  return { template: fallback, matchedBy: 'Fallback template' };
}

/**
 * Scores how well a template's scope fits a staff member.
 * @param {Object} tpl Template.
 * @param {Object} staff `{department, position, employmentType}`.
 * @return {number|null} Specificity score, or null when the template does not apply.
 */
function scopeMatchScore_(tpl, staff) {
  const pairs = [
    [tpl.department, staff && staff.department, 4],
    [tpl.position, staff && staff.position, 2],
    [tpl.employmentType, staff && staff.employmentType, 1]
  ];
  let score = 0, restricted = false;
  for (let i = 0; i < pairs.length; i++) {
    const want = String(pairs[i][0] || '').trim();
    if (!want) continue;                       // blank = applies to everyone
    restricted = true;
    if (want.toLowerCase() !== String(pairs[i][1] || '').trim().toLowerCase()) return null;
    score += pairs[i][2];
  }
  return restricted ? score : 0;
}

/**
 * @param {Object} tpl Template.
 * @return {string} Human readable scope, e.g. "Department: Finance".
 */
function scopeLabel_(tpl) {
  const bits = [];
  if (tpl.department) bits.push('Department: ' + tpl.department);
  if (tpl.position) bits.push('Position: ' + tpl.position);
  if (tpl.employmentType) bits.push('Employment type: ' + tpl.employmentType);
  return bits.length ? bits.join(' - ') : 'Generic template';
}

/**
 * Reads the fields that drive template resolution for a staff member.
 * @param {string} staffId Staff ID.
 * @return {Object|null} `{department, position, employmentType}`.
 */
function getStaffKpiScope_(staffId) {
  if (!staffId) return null;
  const r = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', String(staffId));
  if (!r) return null;
  return {
    department: String(r['Department'] || '').trim(),
    position: String(r['Position'] || '').trim(),
    employmentType: String(r['Employment Type'] || '').trim()
  };
}

/* ---------- normalisation, validation and calculation ---------- */

/**
 * Tolerant normalisation used whenever a template is read: missing pieces are
 * completed from DEFAULT_KPI_TEMPLATE / DEFAULT_KPI_RATINGS so a hand-edited
 * sheet row or a legacy Config value can never break the evaluation form.
 * @param {Object} raw Raw template (may be null).
 * @return {Object} Normalised template.
 */
function normalizeKpiTemplate_(raw) {
  const src = raw || {};
  const sectionsIn = (Array.isArray(src.sections) && src.sections.length)
    ? src.sections : DEFAULT_KPI_TEMPLATE.sections;
  const ratingsIn = (Array.isArray(src.ratings) && src.ratings.length)
    ? src.ratings : DEFAULT_KPI_RATINGS;
  const sections = sectionsIn.map(function (sec, si) {
    const metricsIn = (sec && Array.isArray(sec.metrics)) ? sec.metrics : [];
    return {
      id: String((sec && sec.id) || ('sec' + (si + 1))),
      name: String((sec && sec.name) || ('Section ' + (si + 1))),
      nameKh: String((sec && sec.nameKh) || ''),
      metrics: metricsIn.map(function (m, mi) {
        const points = Number(m && m.targetPoint);
        const targetValue = kpiNumberOrNull_(m && m.targetValue);
        const directionIn = String((m && m.direction) || '').trim().toLowerCase();
        const autoReady = targetValue !== null && targetValue > 0;
        const pointsReady = isFinite(points) && points > 0;
        // Direction decides how the earning % is derived:
        //   points -> result / targetPoint      (no target value needed)
        //   higher -> result / targetValue      (needs a numeric target)
        //   lower  -> targetValue / result      (needs a numeric target)
        //   manual -> the evaluator types it
        const direction = (directionIn === 'points')
          ? (pointsReady ? 'points' : 'manual')
          : (directionIn === 'higher' || directionIn === 'lower')
            ? (autoReady ? directionIn : 'manual')
            : (autoReady ? 'higher' : 'manual');
        return {
          id: String((m && m.id) || ('sec' + (si + 1) + '_m' + (mi + 1))),
          name: String((m && m.name) || ('Metric ' + (mi + 1))),
          nameKh: String((m && m.nameKh) || ''),
          indicator: String((m && m.indicator) || ''),
          measurement: String((m && m.measurement) || ''),
          target: String((m && m.target) || ''),
          targetPoint: (isFinite(points) && points > 0) ? points : 0,
          // A positive numeric target is what makes target-value comparison
          // possible; the `points` direction reads targetPoint instead.
          targetValue: autoReady ? targetValue : null,
          direction: direction,
          unit: String((m && m.unit) || '').trim()
        };
      })
    };
  });
  const ratings = ratingsIn.map(function (r) {
    const min = Number(r && r.min);
    return {
      label: String((r && r.label) || '').trim(),
      labelKh: String((r && r.labelKh) || ''),
      min: isFinite(min) ? min : 0,
      note: String((r && r.note) || '')
    };
  }).filter(function (r) { return r.label; });
  return {
    templateId: String(src.templateId || ''),
    name: String(src.name || src.title || DEFAULT_KPI_TEMPLATE.name),
    nameKh: String(src.nameKh || ''),
    title: String(src.title || src.name || DEFAULT_KPI_TEMPLATE.title),
    titleKh: String(src.titleKh || DEFAULT_KPI_TEMPLATE.titleKh || ''),
    company: String(src.company || DEFAULT_KPI_TEMPLATE.company || ''),
    department: String(src.department || '').trim(),
    position: String(src.position || '').trim(),
    employmentType: String(src.employmentType || '').trim(),
    notes: String(src.notes || ''),
    active: (src.active === undefined || src.active === null || src.active === '') ? true : kpiBool_(src.active),
    isDefault: kpiBool_(src.isDefault),
    version: Math.max(1, Number(src.version) || 1),
    ratings: ratings.length ? ratings : DEFAULT_KPI_RATINGS.map(function (r) {
      return { label: r.label, labelKh: r.labelKh, min: r.min, note: r.note };
    }),
    sections: sections
  };
}

/**
 * Strict validation used before persisting a template edited in Settings.
 * @param {Object|string} input Template object or JSON string.
 * @return {Object} Normalised template.
 */
function sanitizeKpiTemplate_(input) {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); }
    catch (e) { throw new Error('KPI template is not valid JSON: ' + e.message); }
  }
  if (!raw || typeof raw !== 'object') throw new Error('KPI template must be an object.');
  if (!Array.isArray(raw.sections) || !raw.sections.length) throw new Error('KPI template needs at least one section.');
  if (!String(raw.name || raw.title || '').trim()) throw new Error('Give the template a name.');
  const seen = {};
  const sectionIds = {};
  raw.sections.forEach(function (sec, si) {
    if (!sec || !Array.isArray(sec.metrics) || !sec.metrics.length) {
      throw new Error('Section ' + (si + 1) + ' needs at least one metric.');
    }
    if (!String(sec.name || '').trim()) throw new Error('Section ' + (si + 1) + ' needs a name.');
    const secId = String(sec.id || '').trim();
    if (secId) {
      if (sectionIds[secId]) throw new Error('Duplicate section id "' + secId + '" - section ids must be unique.');
      sectionIds[secId] = true;
    }
    sec.metrics.forEach(function (m, mi) {
      const id = String((m && m.id) || '').trim();
      if (!id) throw new Error('Metric ' + (mi + 1) + ' in section ' + (si + 1) + ' needs an id.');
      if (seen[id]) throw new Error('Duplicate metric id "' + id + '" - metric ids must be unique in a template.');
      seen[id] = true;
      if (!String((m && m.name) || '').trim()) throw new Error('Metric "' + id + '" needs a name.');
      const pts = Number(m && m.targetPoint);
      if (!isFinite(pts) || pts < 0) throw new Error('Metric "' + m.name + '" needs target points of 0 or more.');
      if (pts > 1000) throw new Error('Metric "' + m.name + '" has too many target points (max 1000).');
      const tvRaw = m && m.targetValue;
      if (tvRaw !== '' && tvRaw !== null && tvRaw !== undefined) {
        const tv = kpiParseNumber_(tvRaw);
        if (tv === null || tv < 0) {
          throw new Error('Metric "' + m.name + '" has an invalid numeric target - use 0 or more, or leave it blank for a manual earning %.');
        }
        if (tv > 1000000000) throw new Error('Metric "' + m.name + '" has an unreasonably large numeric target.');
      }
      const dir = String((m && m.direction) || '').trim().toLowerCase();
      if (dir && dir !== 'higher' && dir !== 'lower' && dir !== 'points' && dir !== 'manual') {
        throw new Error('Metric "' + m.name + '" has an unknown comparison "' + dir +
          '" - use points (result / target pts), higher, lower or manual.');
      }
      if (dir === 'points' && !(pts > 0)) {
        throw new Error('Metric "' + m.name + '" calculates its earning % from the result divided by ' +
          'its Target Pts, so Target Pts must be greater than 0.');
      }
    });
  });
  if (!Array.isArray(raw.ratings) || !raw.ratings.length) throw new Error('Add at least one rating band.');
  raw.ratings.forEach(function (r, ri) {
    const min = Number(r && r.min);
    if (!r || !String(r.label || '').trim()) throw new Error('Rating band ' + (ri + 1) + ' needs a label.');
    if (!isFinite(min) || min < 0) throw new Error('Rating band "' + r.label + '" needs a minimum score of 0 or more.');
  });
  const clean = normalizeKpiTemplate_(raw);
  if (kpiTotalPoints_(clean) <= 0) throw new Error('Add target points to at least one metric.');
  return clean;
}

/**
 * Computes section subtotals, earned points and the overall rating.
 * Points are always recomputed here - browser figures are never trusted.
 * @param {Object} template Normalised KPI template.
 * @param {Object} values Map of metricId -> { result, earning }.
 * @return {Object} Computed KPI result.
 */
function computeKpi_(template, values) {
  const tpl = template || getKpiTemplate_();
  const input = values || {};
  let targetTotal = 0;
  let earnedTotal = 0;

  const sections = (tpl.sections || []).map(function (sec) {
    let secTarget = 0;
    let secEarned = 0;
    const metrics = (sec.metrics || []).map(function (m) {
      const v = input[m.id] || {};
      const points = Number(m.targetPoint) || 0;
      const autoWanted = (v.auto === '' || v.auto === null || v.auto === undefined)
        ? null : kpiBool_(v.auto);
      let earning = (v.earning === '' || v.earning === null || v.earning === undefined)
        ? null : Number(v.earning);
      if (earning !== null && !isFinite(earning)) earning = null;
      if (earning !== null) earning = Math.min(200, Math.max(0, earning));
      // The browser mirrors this formula for live feedback, but the sheet is the
      // authority: an auto metric is always recomputed from the typed result, so
      // a hand-edited field or an old client cannot fake the percentage.
      let auto = false;
      if (autoWanted === true) {
        const derived = kpiEarningFromResult_(m, v.result);
        if (derived !== null) { earning = derived; auto = true; }
      }
      // Keep the raw figure for totalling and round only for display, so a
      // metric-level rounding error cannot shift the overall rating band.
      const earnedRaw = earning === null ? 0 : points * earning / 100;
      secTarget += points;
      secEarned += earnedRaw;
      return {
        id: m.id,
        name: m.name,
        nameKh: m.nameKh || '',
        // The descriptors travel with the result: the saved `KPI Detail`
        // snapshot and every Excel / PDF export read them from here, so a
        // metric can never lose its indicator, measurement or target.
        indicator: String(m.indicator || ''),
        measurement: String(m.measurement || ''),
        target: String(m.target || ''),
        result: (v.result === null || v.result === undefined) ? '' : String(v.result),
        earning: earning === null ? '' : earning,
        targetPoint: roundKpi_(points),
        earnedPoint: roundKpi_(earnedRaw),
        auto: auto,
        targetValue: (m.targetValue === null || m.targetValue === undefined) ? '' : m.targetValue,
        direction: m.direction || 'manual',
        unit: m.unit || ''
      };
    });
    targetTotal += secTarget;
    earnedTotal += secEarned;
    return {
      id: sec.id,
      name: sec.name,
      nameKh: sec.nameKh || '',
      targetPoint: roundKpi_(secTarget),
      earnedPoint: roundKpi_(secEarned),
      metrics: metrics
    };
  });

  const rating = ratingForKpiPoints_(tpl, earnedTotal);
  return {
    templateId: tpl.templateId || '',
    templateName: tpl.name || tpl.title || '',
    sections: sections,
    targetPoint: roundKpi_(targetTotal),
    earnedPoint: roundKpi_(earnedTotal),
    contribution: targetTotal > 0 ? roundKpi_(earnedTotal / targetTotal * 100) : 0,
    rating: rating.label || '',
    ratingNote: rating.note || ''
  };
}

/**
 * @param {Object} template Normalised KPI template.
 * @param {number} points Earned points.
 * @return {{label: string, min: number, note: string, labelKh: string}} Matching rating.
 */
function ratingForKpiPoints_(template, points) {
  const list = (template && Array.isArray(template.ratings) && template.ratings.length)
    ? template.ratings : DEFAULT_KPI_RATINGS;
  const sorted = list.slice().sort(function (a, b) { return Number(b.min) - Number(a.min); });
  const value = roundKpi_(Number(points) || 0);
  for (let i = 0; i < sorted.length; i++) {
    if (value >= Number(sorted[i].min)) return sorted[i];
  }
  return sorted[sorted.length - 1] || { label: 'Below', min: 0, note: '', labelKh: '' };
}

/**
 * @param {Object} tpl Template.
 * @return {number} Sum of every metric's target points.
 */
function kpiTotalPoints_(tpl) {
  let total = 0;
  ((tpl && tpl.sections) || []).forEach(function (sec) {
    ((sec && sec.metrics) || []).forEach(function (m) { total += Number(m.targetPoint) || 0; });
  });
  return roundKpi_(total);
}

/**
 * @param {Object} tpl Template.
 * @return {number} Number of metrics in the template.
 */
function kpiMetricCount_(tpl) {
  let count = 0;
  ((tpl && tpl.sections) || []).forEach(function (sec) {
    count += ((sec && sec.metrics) || []).length;
  });
  return count;
}

/**
 * Sheet booleans arrive as TRUE/FALSE, true/false or 1/0.
 * @param {*} value Raw cell value.
 * @return {boolean} Normalised boolean.
 */
function kpiBool_(value) {
  if (value === true || value === 1) return true;
  const s = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1';
}

/**
 * Pulls the first number out of a free-text result.
 * "52 %", "1,200 L", "<= 2 mistakes" and "-3" all yield a number, so an
 * evaluator can keep describing the result in words and still get an earning %.
 * @param {*} value Result text, number or empty cell.
 * @return {number|null} Parsed number, or null when there is none.
 */
function kpiParseNumber_(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return isFinite(value) ? value : null;
  const text = String(value).replace(/,/g, '');
  const match = text.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return isFinite(n) ? n : null;
}

/**
 * @param {*} value Raw target value (empty, text or number).
 * @return {number|null} Parsed number, or null when the field is blank/invalid.
 */
function kpiNumberOrNull_(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  return kpiParseNumber_(text);
}

/**
 * Derives the earning percentage of a metric from its result.
 * Mirrors `kpiEarningFor()` in JavaScript.html - keep both in step.
 *
 *   points : result / targetPoint * 100   ("8 of 10 points" earns 80 %)
 *   higher : result / targetValue * 100
 *   lower  : result <= targetValue ? 100 : targetValue / result * 100
 *
 * @param {Object} metric Normalised metric (`direction`, `targetValue`, `targetPoint`).
 * @param {*} result Raw result text.
 * @return {number|null} Earning % (0-200, two decimals), or null when the metric
 *   is not auto-calculable or the result holds no number.
 */
function kpiEarningFromResult_(metric, result) {
  const direction = String((metric && metric.direction) || '').toLowerCase();
  const actual = kpiParseNumber_(result);
  if (actual === null) return null;
  if (direction === 'points') {
    // The target points are the denominator, so a metric needs no extra
    // numeric target to be calculable.
    const points = Number(metric && metric.targetPoint);
    if (!isFinite(points) || points <= 0) return null;
    const fromPoints = actual / points * 100;
    return isFinite(fromPoints) ? roundKpi_(Math.min(200, Math.max(0, fromPoints))) : null;
  }
  const target = Number(metric && metric.targetValue);
  if (!isFinite(target) || target <= 0) return null;
  if (direction !== 'higher' && direction !== 'lower') return null;
  let earning;
  if (direction === 'lower') earning = actual <= target ? 100 : target / actual * 100;
  else earning = actual / target * 100;
  if (!isFinite(earning)) return null;
  return roundKpi_(Math.min(200, Math.max(0, earning)));
}

/**
 * @param {number} n Value.
 * @return {number} Value rounded to two decimals.
 */
function roundKpi_(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
