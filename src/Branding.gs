/**
 * Branding.gs  -  Company logo: add, update and reset.
 *
 * The BVM Petroleum artwork in Logo.gs is the default. HR can replace it from
 * System Settings -> Company Logo with a raster upload (PNG / JPEG / WebP):
 * the bytes are stored as a Drive file inside the "HR Brand" folder and only
 * the metadata is written to the Config sheet under BRAND_LOGO, so the sheet
 * stays small and no binary ever travels through the spreadsheet.
 *
 * Every surface picks the custom file up automatically:
 *   - web app   -> getBrandLogo() returns the image as a data URI, which the
 *                  browser paints in the sidebar, the tab icon and the KPI
 *                  banner.
 *   - documents -> brandLogoForDocuments_() feeds logoLetterheadHtml_() in
 *                  Export.gs, so the Excel / PDF letterhead matches the app.
 *
 * SVG uploads are refused on purpose: Google's HTML to PDF converter silently
 * drops vector images, so an SVG letterhead would print empty. The client
 * resizes uploads to at most 1200 px and re-encodes them as PNG before they
 * reach the server.
 */

/**
 * Current logo + metadata for the app shell and the settings page.
 * @return {{ok: boolean, data: (Object|undefined), error: (string|undefined)}}
 */
function getBrandLogo() {
  try {
    assertPermission_('viewStaff');
    const rec = brandLogoRecord_();
    if (!rec) return { ok: true, data: brandLogoEmpty_() };
    return { ok: true, data: brandLogoPayload_(rec) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Stores a new logo (create or replace) and returns the new state.
 * @param {{dataUrl: string, filename: (string|undefined), width: (number|undefined), height: (number|undefined)}} payload
 *   `dataUrl` is a base64 data URL produced by the browser; width / height are
 *   the pixel size the browser measured (only used for the print aspect ratio).
 * @return {{ok: boolean, data: (Object|undefined), error: (string|undefined)}}
 */
function saveBrandLogo(payload) {
  try {
    const me = assertPermission_('manageSettings');
    payload = payload || {};
    const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(payload.dataUrl || ''));
    if (!m) throw new Error('Invalid image data. Choose a PNG, JPEG or WEBP file.');
    const mime = m[1].toLowerCase().trim();
    const b64 = m[2].replace(/\s+/g, '');
    if (BRAND_LOGO_ALLOWED_MIME.indexOf(mime) === -1) throw new Error('Unsupported image type. Use PNG, JPEG or WEBP.');
    if (!brandLogoSignatureOk_(b64, mime)) throw new Error('The file is not a valid ' + mime.replace('image/', '').toUpperCase() + ' image.');
    const bytes = Utilities.base64Decode(b64);
    if (!bytes.length) throw new Error('The image file is empty.');
    if (bytes.length > BRAND_LOGO_MAX_BYTES) throw new Error('Logo exceeds 2 MB. Upload a smaller image (1200 px wide is plenty).');

    const width = brandLogoDimension_(payload.width);
    const height = brandLogoDimension_(payload.height);
    const previous = brandLogoRecord_();
    const folder = getOrCreateBrandFolder_();
    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
    const name = 'company-logo-' + stamp + brandLogoExtension_(mime);
    const file = folder.createFile(Utilities.newBlob(bytes, mime, name));
    const rec = {
      fileId: file.getId(),
      mimeType: mime,
      name: name,
      originalName: String(payload.filename || '').slice(0, 120),
      width: width,
      height: height,
      bytes: bytes.length,
      updatedAt: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'),
      updatedBy: me.name || me.email || getEffectiveUserEmail_()
    };
    upsertConfigValue_(BRAND_LOGO_CONFIG_KEY, rec);
    brandLogoCacheClear_();
    if (previous && previous.fileId && previous.fileId !== rec.fileId) brandLogoTrash_(previous.fileId);
    logAudit_('Update', 'Brand Logo', rec.fileId,
      'Logo replaced with ' + name + ' (' + mime + ', ' + bytes.length + ' bytes)');
    return { ok: true, data: brandLogoPayload_(rec) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Removes the custom logo (the file goes to the Drive trash) and falls back to
 * the built-in BVM Petroleum mark.
 * @return {{ok: boolean, data: (Object|undefined), error: (string|undefined)}}
 */
function resetBrandLogo() {
  try {
    assertPermission_('manageSettings');
    const rec = brandLogoRecord_();
    if (rec && rec.fileId) brandLogoTrash_(rec.fileId);
    upsertConfigValue_(BRAND_LOGO_CONFIG_KEY, null);
    brandLogoCacheClear_();
    logAudit_('Reset', 'Brand Logo', rec ? rec.fileId : '', 'Reverted to the built-in BVM Petroleum mark');
    return { ok: true, data: brandLogoEmpty_() };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* ---------- reads used by the documents ---------- */

/**
 * Logo for the letterhead of the Excel / PDF documents.
 *
 * The exported files print the logo uploaded in System Settings -> Company Logo,
 * so the sidebar, tab icon, KPI banner and the Excel / PDF letterhead all carry
 * the same artwork. Set `BRAND_LOGO_DOCUMENTS_USE_UPLOAD` in Config.gs to false
 * to fall back to the built-in BVM Petroleum mark.
 *
 * @param {number=} heightPx Rendered height (default BRAND_LOGO_PRINT_HEIGHT).
 * @return {{custom: boolean, dataUri: string, width: number, height: number}}
 */
function brandLogoForDocuments_(heightPx) {
  let height = Number(heightPx) > 0 ? Number(heightPx) : BRAND_LOGO_PRINT_HEIGHT;
  if (BRAND_LOGO_DOCUMENTS_USE_UPLOAD) {
    const rec = brandLogoRecord_();
    if (rec) {
      try {
        const dataUri = brandLogoDataUri_(rec);
        if (dataUri) {
          const w = Number(rec.width) || 0;
          const h = Number(rec.height) || 0;
          let width = (w > 0 && h > 0) ? Math.round(height * w / h) : 0;
          if (width > BRAND_LOGO_PRINT_WIDTH) {
            // Keep the aspect ratio: shrink the height instead of stretching.
            width = BRAND_LOGO_PRINT_WIDTH;
            height = (w > 0 && h > 0) ? Math.round(width * h / w) : height;
          }
          return { custom: true, dataUri: dataUri, width: width, height: height };
        }
      } catch (e) { console.warn('Custom logo unavailable, using the built-in mark:', e); }
    }
  }
  return {
    custom: false,
    dataUri: logoDropPngUri_(),
    width: Math.round(height * 64 / 88),
    height: height
  };
}

/* ---------- internals ---------- */

/**
 * @return {Object|null} Stored logo metadata (CacheService backed, 5 minutes).
 */
function brandLogoRecord_() {
  const cache = CacheService.getScriptCache();
  try {
    const hit = cache.get(BRAND_LOGO_CONFIG_KEY);
    if (hit) {
      const cached = JSON.parse(hit);
      return cached && cached.fileId ? cached : null;
    }
  } catch (e) { /* cache miss or unparsable - fall through to the sheet */ }
  const rec = getConfigValue_(BRAND_LOGO_CONFIG_KEY);
  const value = rec && rec.fileId ? rec : null;
  try { cache.put(BRAND_LOGO_CONFIG_KEY, JSON.stringify(value || { none: true }), 300); } catch (e) {}
  return value;
}

/**
 * @param {Object=} rec Logo metadata (defaults to the stored one).
 * @return {string} Data URI of the stored logo, or '' when there is none.
 */
function brandLogoDataUri_(rec) {
  const r = rec || brandLogoRecord_();
  if (!r || !r.fileId) return '';
  const blob = DriveApp.getFileById(r.fileId).getBlob();
  const mime = r.mimeType || blob.getContentType() || 'image/png';
  return 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

/**
 * @param {Object} rec Logo metadata.
 * @return {Object} Envelope data for the browser. When the Drive file has been
 *   deleted by hand the Config row is healed and "no logo" is returned.
 */
function brandLogoPayload_(rec) {
  const data = brandLogoEmpty_();
  data.custom = true;
  data.name = rec.name || '';
  data.originalName = rec.originalName || '';
  data.mimeType = rec.mimeType || '';
  data.width = Number(rec.width) || 0;
  data.height = Number(rec.height) || 0;
  data.bytes = Number(rec.bytes) || 0;
  data.updatedAt = rec.updatedAt || '';
  data.updatedBy = rec.updatedBy || '';
  try {
    data.dataUrl = brandLogoDataUri_(rec);
    if (!data.dataUrl) return brandLogoEmpty_();
  } catch (e) {
    console.warn('Brand logo file is missing:', e);
    brandLogoCacheClear_();
    try { upsertConfigValue_(BRAND_LOGO_CONFIG_KEY, null); } catch (ignore) {}
    return brandLogoEmpty_();
  }
  return data;
}

/**
 * @return {Object} "No custom logo" payload - the built-in mark is used.
 */
function brandLogoEmpty_() {
  return {
    custom: false, dataUrl: '', name: '', originalName: '', mimeType: '',
    width: 0, height: 0, bytes: 0, updatedAt: '', updatedBy: ''
  };
}

/**
 * Checks the magic bytes of an upload through its base64 text (the decoded
 * bytes arrive as a Java array, which is not indexable in every runtime).
 * @param {string} b64 Base64 payload without line breaks.
 * @param {string} mime Declared image type.
 * @return {boolean} true when the payload starts with the signature of mime.
 */
function brandLogoSignatureOk_(b64, mime) {
  if (mime === 'image/png') return b64.indexOf('iVBORw0KGgo') === 0;   // 89 50 4E 47 0D 0A 1A 0A
  if (mime === 'image/jpeg') return b64.indexOf('/9j/') === 0;         // FF D8 FF
  if (mime === 'image/webp') return b64.indexOf('UklGR') === 0 && b64.slice(12, 16) === 'RUJQ'; // RIFF....WEBP
  return false;
}

/**
 * @param {*} value Candidate pixel size sent by the browser.
 * @return {number} The size when it looks sane, otherwise 0.
 */
function brandLogoDimension_(value) {
  const n = Math.round(Number(value));
  return isFinite(n) && n > 0 && n <= 20000 ? n : 0;
}

/**
 * @param {string} mime Image mime type.
 * @return {string} File extension, including the dot.
 */
function brandLogoExtension_(mime) {
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  return '.jpg';
}

/**
 * @return {Folder} Drive folder that holds the company logo.
 */
function getOrCreateBrandFolder_() {
  const it = DriveApp.getFoldersByName(BRAND_FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(BRAND_FOLDER_NAME);
}

/**
 * @param {string} fileId Logo file to remove.
 * @return {void}
 */
function brandLogoTrash_(fileId) {
  try { DriveApp.getFileById(fileId).setTrashed(true); }
  catch (e) { console.warn('Could not trash the previous logo:', e); }
}

/**
 * @return {void} Drops the cached metadata so the next read hits the Config sheet.
 */
function brandLogoCacheClear_() {
  try { CacheService.getScriptCache().remove(BRAND_LOGO_CONFIG_KEY); } catch (e) {}
}
