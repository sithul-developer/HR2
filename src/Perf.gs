/**
 * Perf.gs  -  The performance layer every other module reads through.
 *
 * Why this file exists
 * --------------------
 * A web app that talks to Google Sheets has three expensive operations:
 *
 *   1. SpreadsheetApp.openById() / getSheetByName()      (~100-400 ms each)
 *   2. Range.getValues() on a large range               (grows with cell count)
 *   3. google.script.run round trips to the browser     (~0.5-2 s each)
 *
 * Google Sheets has no query engine, so the only way to stay fast at 10K-50K
 * records is to (a) touch the spreadsheet as few times as possible per request,
 * (b) never move a whole sheet to the browser, and (c) keep small, frequently
 * reused results in CacheService between requests.
 *
 * Execution cache (PERF_EXEC_)
 * ----------------------------
 * Lives for one server execution only. Every sheet, header row, matrix and row
 * list read during that execution is memoised here, so a request that touches
 * six modules opens the spreadsheet once and reads each range once.
 *
 * Shared cache (CacheService)
 * ---------------------------
 * Small and medium payloads are stored as JSON or text under a key that embeds
 * `DATA_VERSION`. Every write to a data sheet increments DATA_VERSION, which
 * makes all older entries unreachable (they expire on their own TTL), so a
 * stale cache can never be served after a write. AuditLog writes are excluded:
 * they happen on nearly every action and invalidating everything for an audit
 * row would defeat the cache.
 *
 * Chunked text
 * ------------
 * CacheService allows 100 KB per key. `cacheTextPut_` splits anything larger
 * into 90 KB chunks (the same limit the Branding module already works around)
 * and refuses payloads over DATA_CACHE_MAX_CHARS outright, because the total
 * size per script is not documented and an oversized cache is worse than none.
 *
 * Persisted JSON
 * --------------
 * `propsGetJson_` / `propsSetJson_` store tiny derived values (facet lists,
 * dashboard aggregates) in Script Properties so they survive a cache eviction
 * and keep the first dashboard load after a deploy fast. The 9 KB per-property
 * limit is enforced before writing.
 */

const DATA_VERSION_PROPERTY = 'DATA_VERSION';
const DATA_CACHE_PREFIX     = 'HRDATA:';
const PERF_DEBUG_PROPERTY   = 'PERF_DEBUG';

/**
 * Per-execution memo store.
 *
 * sheet      SpreadsheetApp.Spreadsheet once per execution
 * sheets     sheet name -> Sheet
 * headers    sheet name -> header array
 * matrices   sheet name -> { headers, values }
 * rows       sheet name -> array of row objects (with __row)
 * rowLookups sheet+pkey -> Map(pk -> row|null)
 * columns    sheet+header -> array of [value]
 * configMap  parsed Config sheet (Settings.gs)
 * props      PropertiesService object
 * version    DATA_VERSION for this execution
 */
let PERF_EXEC_ = {
  spreadsheet: null,
  sheets: {},
  headers: {},
  matrices: {},
  rows: {},
  rowLookups: {},
  columns: {},
  configMap: null,
  props: null,
  version: null
};

/**
 * Drops every per-execution read cache. Writes call this (through
 * bumpDataVersion_), so a module that writes and then reads again sees the new
 * data. The spreadsheet/sheet objects are kept - they are still valid.
 */
function perfDropReadCaches_() {
  PERF_EXEC_.headers = {};
  PERF_EXEC_.matrices = {};
  PERF_EXEC_.rows = {};
  PERF_EXEC_.rowLookups = {};
  PERF_EXEC_.columns = {};
  PERF_EXEC_.configMap = null;
  // The staff-sheet signature feeds the directory index consistency check; a
  // write changes it, so the memoised value must go too (otherwise the index
  // stores the pre-write signature and rebuilds on the next request).
  PERF_EXEC_.staffSignature = null;
  PERF_EXEC_.staffPacks = null;
  try { DASHBOARD_PERF_MAP_ = null; } catch (e) {}
}

/**
 * Drops the cached reads of one sheet only - used for volatile sheets such as
 * AuditLog, which must not invalidate the world.
 * @param {string} sheetName Sheet name.
 */
function perfForgetSheet_(sheetName) {
  delete PERF_EXEC_.headers[sheetName];
  delete PERF_EXEC_.matrices[sheetName];
  delete PERF_EXEC_.rows[sheetName];
  delete PERF_EXEC_.columns[sheetName];
  if (sheetName === SHEETS.STAFF_INDEX) PERF_EXEC_.staffPacks = null;
  Object.keys(PERF_EXEC_.rowLookups).forEach(function (key) {
    if (key.indexOf(sheetName + '\u0000') === 0) delete PERF_EXEC_.rowLookups[key];
  });
}

/**
 * @return {PropertiesService.Properties} Script properties, memoised.
 */
function perfScriptProperties_() {
  if (!PERF_EXEC_.props) PERF_EXEC_.props = PropertiesService.getScriptProperties();
  return PERF_EXEC_.props;
}

/**
 * Current data generation. Every write to a data sheet increments it.
 * @return {string} Numeric string.
 */
function dataVersion_() {
  if (PERF_EXEC_.version) return PERF_EXEC_.version;
  let version = '1';
  try { version = perfScriptProperties_().getProperty(DATA_VERSION_PROPERTY) || '1'; } catch (e) {}
  if (!/^\d+$/.test(version)) version = '1';
  PERF_EXEC_.version = version;
  return version;
}

/**
 * Increments DATA_VERSION and clears the execution read cache.
 * @return {string} The new version.
 */
function bumpDataVersion_() {
  let next = String(Number(dataVersion_() || 0) + 1);
  if (!/^\d+$/.test(next)) next = '1';
  try { perfScriptProperties_().setProperty(DATA_VERSION_PROPERTY, next); } catch (e) {}
  PERF_EXEC_.version = next;
  perfDropReadCaches_();
  return next;
}

/**
 * FNV-style 32 bit string hash, used to keep cache keys short and unique.
 * @param {*} value Value to hash.
 * @return {string} Base-36 hash.
 */
function perfHash_(value) {
  const s = String(value == null ? '' : value);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Builds a cache key that is stamped with the data version.
 * @param {string} name Logical name.
 * @param {*=} extra Optional discriminator (filter object, generation, ...).
 * @return {string} Cache key (<= 240 characters).
 */
function dataCacheKey_(name, extra) {
  let key = DATA_CACHE_PREFIX + dataVersion_() + ':' + name;
  if (extra !== undefined && extra !== null && extra !== '') key += ':' + perfHash_(extra);
  return key.slice(0, 240);
}

/**
 * Reads a JSON value from CacheService.
 * @param {string} name Logical name.
 * @param {*=} extra Optional discriminator.
 * @return {*} Parsed value or null.
 */
function cacheJsonGet_(name, extra) {
  try {
    const raw = CacheService.getScriptCache().get(dataCacheKey_(name, extra));
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

/**
 * Stores a JSON value in CacheService when it fits.
 * @param {string} name Logical name.
 * @param {*} value JSON-serialisable value.
 * @param {number=} ttl Seconds (default DATA_CACHE_TTL_SECONDS).
 * @param {*=} extra Optional discriminator.
 * @return {boolean} True when cached.
 */
function cacheJsonPut_(name, value, ttl, extra) {
  try {
    const raw = JSON.stringify(value);
    if (!raw || raw.length > DATA_CACHE_MAX_CHARS) return false;
    CacheService.getScriptCache().put(dataCacheKey_(name, extra), raw,
      ttl || DATA_CACHE_TTL_SECONDS);
    return true;
  } catch (e) { return false; }
}

/**
 * Reads a (possibly chunked) text value from CacheService.
 * @param {string} name Logical name.
 * @param {*=} extra Optional discriminator.
 * @return {string|null} Text or null when missing.
 */
function cacheTextGet_(name, extra) {
  const key = dataCacheKey_(name, extra);
  const cache = CacheService.getScriptCache();
  try {
    const head = cache.get(key);
    if (head === null || head === undefined) return null;
    const marker = head.charAt(0);
    if (marker === 'T') return head.slice(1);
    if (marker !== 'M') return head;
    const manifest = JSON.parse(head.slice(1));
    if (!manifest || !manifest.n) return null;
    const keys = [];
    for (let i = 0; i < manifest.n; i++) keys.push(key + '#' + i);
    const parts = cache.getAll(keys);
    let out = '';
    for (let i = 0; i < manifest.n; i++) {
      const part = parts[key + '#' + i];
      if (part === null || part === undefined) return null;
      out += part;
    }
    return out;
  } catch (e) { return null; }
}

/**
 * Stores a (possibly chunked) text value in CacheService.
 * @param {string} name Logical name.
 * @param {string} text Text to cache.
 * @param {number=} ttl Seconds.
 * @param {*=} extra Optional discriminator.
 * @return {boolean} True when cached.
 */
function cacheTextPut_(name, text, ttl, extra) {
  const value = String(text == null ? '' : text);
  if (value.length > DATA_CACHE_MAX_CHARS) return false;
  const key = dataCacheKey_(name, extra);
  const cache = CacheService.getScriptCache();
  const seconds = ttl || DATA_CACHE_TTL_SECONDS;
  try {
    if (value.length <= DATA_CACHE_CHUNK_CHARS) {
      cache.put(key, 'T' + value, seconds);
      return true;
    }
    const count = Math.ceil(value.length / DATA_CACHE_CHUNK_CHARS);
    const payload = {};
    payload[key] = 'M' + JSON.stringify({ n: count, len: value.length });
    for (let i = 0; i < count; i++) {
      payload[key + '#' + i] = value.substr(i * DATA_CACHE_CHUNK_CHARS, DATA_CACHE_CHUNK_CHARS);
    }
    cache.putAll(payload, seconds);
    return true;
  } catch (e) { return false; }
}

/**
 * @param {string} name Logical name.
 * @param {*=} extra Optional discriminator.
 */
function cacheRemove_(name, extra) {
  try { CacheService.getScriptCache().remove(dataCacheKey_(name, extra)); } catch (e) {}
}

/**
 * Reads a small JSON value persisted in Script Properties.
 * @param {string} key Property key.
 * @return {*} Parsed value or null.
 */
function propsGetJson_(key) {
  try {
    const raw = perfScriptProperties_().getProperty(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

/**
 * Persists a small JSON value in Script Properties (9 KB per property).
 * @param {string} key Property key.
 * @param {*} value JSON-serialisable value.
 * @return {boolean} True when stored.
 */
function propsSetJson_(key, value) {
  try {
    const raw = JSON.stringify(value);
    if (!raw || raw.length > 8000) return false;
    perfScriptProperties_().setProperty(key, raw);
    return true;
  } catch (e) { return false; }
}

/**
 * Logs a timing line when PERF_DEBUG=1 is set in Script Properties.
 * @param {string} label What was measured.
 * @param {number} startedAt Date.now() from the start of the block.
 * @param {string=} extra Optional detail.
 */
function perfLog_(label, startedAt, extra) {
  try {
    if (perfScriptProperties_().getProperty(PERF_DEBUG_PROPERTY) !== '1') return;
    Logger.log('[perf] ' + label + ': ' + (Date.now() - startedAt) + ' ms' + (extra ? ' (' + extra + ')' : ''));
  } catch (e) {}
}

/**
 * Depth of the script lock held by this execution. A write helper can call
 * another write helper (for example updateStaff -> logAudit_ -> writeRow_);
 * the nested call must not try to re-acquire the lock or it would block on
 * itself.
 * @type {number}
 */
let DATA_LOCK_DEPTH_ = 0;

/**
 * Runs a critical write while holding the script lock.
 *
 * Reads never take a lock. Writes to the volatile AuditLog / HR Dashboard
 * sheets skip it too (they do not participate in business invariants and are
 * written on nearly every request). Everything else - staff, users, config,
 * KPI templates, evaluations, recruitment - is serialised so two users cannot
 * interleave a read-modify-write on the same row.
 *
 * The lock is released in `finally`, including when the callback throws, and
 * nested calls reuse it. A busy database produces a clear, retryable message
 * instead of a partial write.
 *
 * @param {Function} fn Callback that performs the write.
 * @param {string=} label What is being written (for the error message).
 * @return {*} The callback result.
 */
function withDataLock_(fn, label) {
  if (DATA_LOCK_DEPTH_ > 0) {
    DATA_LOCK_DEPTH_++;
    try { return fn(); } finally { DATA_LOCK_DEPTH_--; }
  }
  let lock = null;
  try { lock = LockService.getScriptLock(); } catch (e) { lock = null; }
  // No LockService (tests / a stripped-down runtime): still perform the write.
  if (!lock) return fn();

  let acquired = false;
  try { acquired = lock.tryLock(DATA_LOCK_TIMEOUT_MS); } catch (e) { acquired = false; }
  if (!acquired) {
    throw new Error('The database is busy (' + (label || 'write') +
      '). Another user is saving at the same time - please try again in a moment.');
  }
  DATA_LOCK_DEPTH_ = 1;
  try {
    return fn();
  } finally {
    DATA_LOCK_DEPTH_ = 0;
    try { lock.releaseLock(); } catch (e) {}
  }
}
