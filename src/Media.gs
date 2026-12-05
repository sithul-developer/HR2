/**
 * Media.gs  -  Staff photos: upload to Drive and read back as data URLs.
 */

function uploadProfilePhoto(payload) {
  try {
    assertPermission_('updateStaff');
    if (!payload || !payload.staffId) throw new Error('Missing staffId.');
    assertStaffInScope_(payload.staffId);
    const m = /^data:([^;]+);base64,(.+)$/.exec(payload.dataUrl || '');
    if (!m) throw new Error('Invalid image data.');
    const mime = m[1], b64 = m[2];
    if (PHOTO_ALLOWED_MIME.indexOf(mime) === -1) throw new Error('Unsupported image type.');
    const bytes = Utilities.base64Decode(b64);
    if (bytes.length > PHOTO_MAX_BYTES) throw new Error('Image exceeds 4 MB.');
    const folder = getOrCreatePhotoFolder_();
    const blob = Utilities.newBlob(bytes, mime, payload.filename || (payload.staffId + '.jpg'));
    const file = folder.createFile(blob);
    const url = 'drive://' + file.getId();
    const r = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', payload.staffId);
    if (r) updateRowByIndex_(SHEETS.STAFF, r.__row, { 'Profile Photo URL': url, 'Updated At': new Date() });
    return { ok: true, data: { url } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Profile photo as a data URL.
 *
 * Drive reads are cached for six hours by file id (a 400 px JPEG stays below
 * the 100 KB per-key limit), and the staff row is found with TextFinder instead
 * of a full-sheet read. The client asks for at most one page of photos at a
 * time through `getProfilePhotos`, so a 50K directory no longer launches
 * thousands of `google.script.run` executions.
 *
 * @param {string} staffId Staff ID.
 * @return {{ok: boolean, data?: {dataUrl: string}, error?: string}}
 */
/**
 * Resolves a stored photo reference to something the browser can display.
 *
 * `drive://<fileId>` is read from Drive and cached for six hours (400 px JPEGs
 * stay under the 100 KB per-key limit); an http(s) URL is returned untouched.
 * Permission/scope checks belong to the callers - this helper only resolves.
 *
 * @param {string} url Stored photo URL.
 * @return {string} Data URL or the URL itself ('' when empty).
 */
function profilePhotoUrlData_(url) {
  const value = String(url || '');
  if (!value) return '';
  if (value.indexOf('drive://') !== 0) return value;
  const fileId = value.replace('drive://', '');
  const cacheKey = 'PHOTO:' + fileId;
  const cache = CacheService.getScriptCache();
  let dataUrl = null;
  try { dataUrl = cache.get(cacheKey); } catch (e) {}
  if (dataUrl) return dataUrl;
  const blob = DriveApp.getFileById(fileId).getBlob();
  dataUrl = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
  try {
    if (dataUrl.length <= 95000) cache.put(cacheKey, dataUrl, SESSION_TTL_SECONDS);
  } catch (e) {}
  return dataUrl;
}

/**
 * One photo (profile page, photo modal).
 * @param {string} staffId Staff ID.
 * @return {{ok: boolean, data?: {dataUrl: string}, error?: string}}
 */
function getProfilePhotoData(staffId) {
  try {
    assertPermission_('viewStaff');
    assertStaffInScope_(staffId);
    const row = findRowByPrimaryKey_(SHEETS.STAFF, 'Staff ID', staffId);
    if (!row || !row['Profile Photo URL']) throw new Error('No photo.');
    return { ok: true, data: { dataUrl: profilePhotoUrlData_(row['Profile Photo URL']) } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Photos for one screenful of cards in a single round trip.
 *
 * Photo URLs come from the packed index, so the batch needs one column read -
 * not one TextFinder + row read per staff member - and only the Drive files on
 * screen are touched.
 *
 * @param {Array<string>} staffIds Up to 40 staff IDs.
 * @return {{ok: boolean, data?: {photos: Object}, error?: string}}
 */
function getProfilePhotos(staffIds) {
  try {
    assertPermission_('viewStaff');
    const ids = Array.isArray(staffIds) ? staffIds.slice(0, 40) : [];
    const wanted = {};
    ids.forEach(function (id) { wanted[String(id)] = true; });
    const scope = staffFilterNorm_(currentStationScope_());
    const packs = staffIndexPacks_();
    const urls = {};
    for (let i = 0; i < packs.length; i++) {
      const p = staffPackParts_(packs[i]);
      if (!wanted[p[0]]) continue;
      if (scope && staffFilterNorm_(p[3]) !== scope) continue;
      urls[p[0]] = p[11];
    }
    const photos = {};
    for (let i = 0; i < ids.length; i++) {
      const id = String(ids[i]);
      const url = urls[id];
      if (!url) continue;
      try { photos[id] = profilePhotoUrlData_(url); } catch (e) {}
    }
    return { ok: true, data: { photos: photos } };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Backwards-compatible batch endpoint used by older report views.
 * @param {Array<string>} staffIds Staff IDs.
 * @return {{ok: boolean, data?: {photos: Object}, error?: string}}
 */
function getReportPhotosBatch(staffIds) {
  return getProfilePhotos(staffIds);
}

function getOrCreatePhotoFolder_() {
  const it = DriveApp.getFoldersByName(PHOTO_FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_FOLDER_NAME);
}
