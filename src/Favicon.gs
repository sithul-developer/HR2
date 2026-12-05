/**
 * Favicon.gs  -  Browser tab icon: add, update and reset.
 *
 * The tab icon used to be only the BVM Petroleum droplet printed by Index.html
 * (Logo.gs). HR can now upload a dedicated icon from System Settings ->
 * Browser Tab Icon without touching the company logo: the bytes are stored as
 * a Drive file inside the "HR Brand" folder and only the metadata is written to
 * the Config sheet under FAVICON, so the sheet stays small and no binary ever
 * travels through the spreadsheet.
 *
 * Every surface picks the upload up automatically:
 *   - web app  -> faviconLinkTag_() prints the saved icon into the <head> of
 *                 Index.html, so the tab shows it before any script runs, and
 *                 getFavicon() returns the same image as a data URI for the
 *                 settings card preview.
 *   - fallback -> without an upload the tab keeps the built-in droplet, or the
 *                 company logo when one is set (Branding.gs).
 *
 * The browser trims raster uploads to a 64 px square PNG before they reach the
 * server. A Windows .ico is posted unchanged, because the browser paints it
 * natively and a canvas cannot decode every ICO variant.
 */

/**
 * Current favicon + metadata for the settings card.
 * @return {{ok: boolean, data: (Object|undefined), error: (string|undefined)}}
 */
function getFavicon() {
  try {
    assertPermission_('viewStaff');
    const rec = faviconRecord_();
    if (!rec) return { ok: true, data: faviconEmpty_() };
    return { ok: true, data: faviconPayload_(rec) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Stores a new favicon (create or replace) and returns the new state.
 * @param {{dataUrl: string, filename: (string|undefined), width: (number|undefined), height: (number|undefined)}} payload
 *   `dataUrl` is a base64 data URL produced by the browser; width / height are
 *   the pixel size it measured.
 * @return {{ok: boolean, data: (Object|undefined), error: (string|undefined)}}
 */
function saveFavicon(payload) {
  try {
    const me = assertPermission_('manageSettings');
    payload = payload || {};
    const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(payload.dataUrl || ''));
    if (!m) throw new Error('Invalid image data. Choose a PNG, JPEG, WEBP or ICO file.');
    const mime = faviconMime_(m[1]);
    const b64 = m[2].replace(/\s+/g, '');
    if (FAVICON_ALLOWED_MIME.indexOf(mime) === -1) throw new Error('Unsupported image type. Use PNG, JPEG, WEBP, SVG or ICO.');
    if (!faviconSignatureOk_(b64, mime)) throw new Error('The file is not a valid ' + faviconLabel_(mime) + ' image.');
    const bytes = Utilities.base64Decode(b64);
    if (!bytes.length) throw new Error('The image file is empty.');
    if (bytes.length > FAVICON_MAX_BYTES) throw new Error('Favicon exceeds 256 KB. Use a 64 px PNG or a small ICO.');

    const previous = faviconRecord_();
    const folder = getOrCreateBrandFolder_();
    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
    const name = 'favicon-' + stamp + faviconExtension_(mime);
    const file = folder.createFile(Utilities.newBlob(bytes, mime, name));
    const rec = {
      fileId: file.getId(),
      mimeType: mime,
      name: name,
      originalName: String(payload.filename || '').slice(0, 120),
      width: faviconDimension_(payload.width),
      height: faviconDimension_(payload.height),
      bytes: bytes.length,
      updatedAt: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'),
      updatedBy: me.name || me.email || getEffectiveUserEmail_()
    };
    upsertConfigValue_(FAVICON_CONFIG_KEY, rec);
    faviconCacheClear_();
    if (previous && previous.fileId && previous.fileId !== rec.fileId) faviconTrash_(previous.fileId);
    logAudit_('Update', 'Favicon', rec.fileId,
      'Tab icon replaced with ' + name + ' (' + mime + ', ' + bytes.length + ' bytes)');
    return { ok: true, data: faviconPayload_(rec) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Removes the uploaded favicon (the file goes to the Drive trash) so the tab
 * falls back to the built-in BVM Petroleum droplet / the company logo.
 * @return {{ok: boolean, data: (Object|undefined), error: (string|undefined)}}
 */
function resetFavicon() {
  try {
    assertPermission_('manageSettings');
    const rec = faviconRecord_();
    if (rec && rec.fileId) faviconTrash_(rec.fileId);
    upsertConfigValue_(FAVICON_CONFIG_KEY, null);
    faviconCacheClear_();
    logAudit_('Reset', 'Favicon', rec ? rec.fileId : '', 'Tab icon reverted to the built-in BVM Petroleum droplet');
    return { ok: true, data: faviconEmpty_() };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* ---------- read used by Index.html ---------- */

/**
 * `<link rel="icon">` tag for the <head> of Index.html.
 *
 * It carries two hints for the client: `data-custom="1"` when the href is the
 * uploaded favicon (so the company logo must not replace it on boot) and
 * `data-builtin` with the droplet data URI (so "Use Built-in Icon" can restore
 * it without reloading the page).
 *
 * @return {string} Link tag markup.
 */
function faviconLinkTag_() {
  let href = '';
  let mime = 'image/svg+xml';
  let custom = false;
  try {
    const rec = faviconRecord_();
    if (rec) {
      href = faviconDataUriCached_(rec);
      if (href) { mime = faviconUriMime_(href, rec.mimeType); custom = true; }
    }
  } catch (e) {
    console.warn('Saved favicon unavailable, using the built-in droplet:', e);
    href = '';
  }
  const builtIn = logoMarkDataUri_();
  if (!href) { href = builtIn; mime = 'image/svg+xml'; custom = false; }
  const sizes = mime === 'image/svg+xml' ? 'sizes="any" ' : (custom ? 'sizes="64x64" ' : '');
  return '<link rel="icon" id="appFavicon" ' + sizes + 'type="' + mime + '" href="' + href + '"' +
    ' data-builtin="' + builtIn + '"' + (custom ? ' data-custom="1"' : '') + '>';
}

/* ---------- internals ---------- */

/** Script-cache key for the data URI printed into every page render. */
const FAVICON_URI_CACHE_KEY = 'FAVICON_URI';

/**
 * @return {Object|null} Stored favicon metadata (CacheService backed, 5 minutes).
 */
function faviconRecord_() {
  const cache = CacheService.getScriptCache();
  try {
    const hit = cache.get(FAVICON_CONFIG_KEY);
    if (hit) {
      const cached = JSON.parse(hit);
      return cached && cached.fileId ? cached : null;
    }
  } catch (e) { /* cache miss or unparsable - fall through to the sheet */ }
  const rec = getConfigValue_(FAVICON_CONFIG_KEY);
  const value = rec && rec.fileId ? rec : null;
  try { cache.put(FAVICON_CONFIG_KEY, JSON.stringify(value || { none: true }), 300); } catch (e) {}
  return value;
}

/**
 * @param {Object=} rec Favicon metadata (defaults to the stored one).
 * @return {string} Data URI of the stored favicon, or '' when there is none.
 */
function faviconDataUri_(rec) {
  const r = rec || faviconRecord_();
  if (!r || !r.fileId) return '';
  const blob = DriveApp.getFileById(r.fileId).getBlob();
  const b64 = Utilities.base64Encode(blob.getBytes());
  // The stored type wins (it matched the magic bytes on upload). Drive can
  // relabel an .ico as octet-stream, so fall back to the file and then to the
  // bytes themselves rather than handing the browser a type it cannot paint.
  let mime = faviconMime_(r.mimeType);
  if (FAVICON_ALLOWED_MIME.indexOf(mime) === -1) mime = faviconMime_(blob.getContentType());
  if (FAVICON_ALLOWED_MIME.indexOf(mime) === -1) mime = faviconSniffMime_(b64);
  return 'data:' + mime + ';base64,' + b64;
}

/**
 * Detects the image type from its base64 bytes.
 * @param {string} b64 File bytes.
 * @return {string} One of FAVICON_ALLOWED_MIME (PNG when nothing matches).
 */
function faviconSniffMime_(b64) {
  const types = ['image/png', 'image/jpeg', 'image/webp', 'image/x-icon', 'image/svg+xml'];
  for (let i = 0; i < types.length; i++) {
    if (faviconSignatureOk_(b64, types[i])) return types[i];
  }
  return 'image/png';
}

/**
 * @param {string} uri Data URI.
 * @param {string=} fallback Used when the URI carries no readable type.
 * @return {string} The mime type written in the URI.
 */
function faviconUriMime_(uri, fallback) {
  const semi = String(uri || '').indexOf(';');
  if (semi > 5) return faviconMime_(uri.slice(5, semi)) || fallback || 'image/png';
  return faviconMime_(fallback) || 'image/png';
}

/**
 * Data URI used by the page render, memoised in the script cache because
 * Index.html asks for it on every load. Values over 100 KB are not cached
 * (CacheService refuses them) - the Drive read is then repeated per page.
 * @param {Object=} rec Favicon metadata.
 * @return {string} Data URI, or '' when there is no upload.
 */
function faviconDataUriCached_(rec) {
  const r = rec || faviconRecord_();
  if (!r || !r.fileId) return '';
  const cache = CacheService.getScriptCache();
  try {
    const hit = cache.get(FAVICON_URI_CACHE_KEY);
    if (hit) return hit;
  } catch (e) { /* cache unavailable - read the file */ }
  const uri = faviconDataUri_(r);
  if (uri && uri.length < 90000) {
    try { cache.put(FAVICON_URI_CACHE_KEY, uri, 300); } catch (e) {}
  }
  return uri;
}

/**
 * @param {Object} rec Favicon metadata.
 * @return {Object} Envelope data for the browser. When the Drive file has been
 *   deleted by hand the Config row is healed and "no favicon" is returned.
 */
function faviconPayload_(rec) {
  const data = faviconEmpty_();
  data.custom = true;
  data.name = rec.name || '';
  data.originalName = rec.originalName || '';
  data.mimeType = faviconMime_(rec.mimeType);
  data.width = Number(rec.width) || 0;
  data.height = Number(rec.height) || 0;
  data.bytes = Number(rec.bytes) || 0;
  data.updatedAt = rec.updatedAt || '';
  data.updatedBy = rec.updatedBy || '';
  try {
    data.dataUrl = faviconDataUri_(rec);
    if (!data.dataUrl) return faviconEmpty_();
    // Keep the reported type in step with the data URI the browser receives.
    data.mimeType = faviconUriMime_(data.dataUrl, data.mimeType);
  } catch (e) {
    console.warn('Favicon file is missing:', e);
    faviconCacheClear_();
    try { upsertConfigValue_(FAVICON_CONFIG_KEY, null); } catch (ignore) {}
    return faviconEmpty_();
  }
  return data;
}

/**
 * @return {Object} "No uploaded favicon" payload - the built-in droplet is used.
 */
function faviconEmpty_() {
  return {
    custom: false, dataUrl: '', name: '', originalName: '', mimeType: '',
    width: 0, height: 0, bytes: 0, updatedAt: '', updatedBy: ''
  };
}

/**
 * Normalises the declared image type (lower case + aliases).
 * @param {*} raw Mime type from the data URL or from Drive metadata.
 * @return {string} Normalised mime type, or ''.
 */
function faviconMime_(raw) {
  const mime = String(raw || '').toLowerCase().trim();
  if (!mime) return '';
  return FAVICON_MIME_ALIASES[mime] || mime;
}

/**
 * @param {string} mime Normalised image type.
 * @return {string} Human readable label for error messages.
 */
function faviconLabel_(mime) {
  if (mime === 'image/png') return 'PNG';
  if (mime === 'image/jpeg') return 'JPEG';
  if (mime === 'image/webp') return 'WEBP';
  if (mime === 'image/x-icon') return 'ICO';
  if (mime === 'image/svg+xml') return 'SVG';
  return mime.replace('image/', '').toUpperCase();
}

/**
 * Checks the magic bytes of an upload through its base64 text (the decoded
 * bytes arrive as a Java array, which is not indexable in every runtime).
 * @param {string} b64 Base64 payload without line breaks.
 * @param {string} mime Declared image type.
 * @return {boolean} true when the payload starts with the signature of mime.
 */
function faviconSignatureOk_(b64, mime) {
  if (mime === 'image/png') return b64.indexOf('iVBORw0KGgo') === 0;   // 89 50 4E 47 0D 0A 1A 0A
  if (mime === 'image/jpeg') return b64.indexOf('/9j/') === 0;         // FF D8 FF
  if (mime === 'image/webp') return b64.indexOf('UklGR') === 0 && b64.slice(12, 16) === 'RUJQ'; // RIFF....WEBP
  if (mime === 'image/x-icon') return b64.indexOf('AAABAA') === 0 || b64.indexOf('AAACAA') === 0; // 00 00 01|02 00
  if (mime === 'image/svg+xml') {
    // Vector icons may open with a BOM, an XML prolog or comments: decode the
    // first few hundred bytes and look for the root <svg> element.
    try {
      const head = Utilities.newBlob(Utilities.base64Decode(b64.slice(0, 400)))
        .getDataAsString().slice(0, 600);
      return /<svg[\s>]/i.test(head);
    } catch (e) { return false; }
  }
  return false;
}

/**
 * @param {*} value Candidate pixel size sent by the browser.
 * @return {number} The size when it looks sane, otherwise 0.
 */
function faviconDimension_(value) {
  const n = Math.round(Number(value));
  return isFinite(n) && n > 0 && n <= 4096 ? n : 0;
}

/**
 * @param {string} mime Normalised image type.
 * @return {string} File extension, including the dot.
 */
function faviconExtension_(mime) {
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/x-icon') return '.ico';
  if (mime === 'image/svg+xml') return '.svg';
  return '.jpg';
}

/**
 * @param {string} fileId Favicon file to remove.
 * @return {void}
 */
function faviconTrash_(fileId) {
  try { DriveApp.getFileById(fileId).setTrashed(true); }
  catch (e) { console.warn('Could not trash the previous favicon:', e); }
}

/**
 * @return {void} Drops the cached metadata / data URI so the next read hits
 *   the Config sheet and Drive.
 */
function faviconCacheClear_() {
  try {
    const cache = CacheService.getScriptCache();
    cache.remove(FAVICON_CONFIG_KEY);
    cache.remove(FAVICON_URI_CACHE_KEY);
  } catch (e) {}
}
