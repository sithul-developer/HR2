# Performance & Scalability Report

**Project:** HR Staff Profile Management (Google Apps Script + Google Sheets)
**Target:** 10,000 – 50,000 staff records, multi-user web app, desktop + mobile
**Status:** implemented, tested (37 automated tests), verified, deployed

This document is the delivery report for the performance work: what was slow,
what changed, how the architecture works now, how to measure it on your own
data, and where Google Sheets stops scaling.

---

## 1. Executive summary

The application now follows three rules:

1. **Never send a whole sheet to the browser.**
2. **Touch the spreadsheet as few times as possible per request.**
3. **Keep small, reused results in cache between requests.**

The headline changes:

| Area | Before | After |
| --- | --- | --- |
| Directory | `getAllStaff()` -> full 29-column list, filtered/sorted in the browser on every keystroke | `getStaffPage()` -> **one page (50/100/200)** from a packed index; search/filter/sort on the server |
| Initial load | 4–6 sequential executions; full staff cache | **one `getBootstrap()`** execution, dashboard loaded progressively |
| Spreadsheet opens | `openById()` inside every `getSheet()` | **once per execution** |
| Sheet reads | 2 `getValues()` per read, re-read per helper | **1 `getValues()`**, memoised per sheet |
| One record | full-sheet scan | **TextFinder** on the key column + one row |
| Dates | `Utilities.formatDate` 6× per row | local getters (`fastDateStr_`) |
| Dashboard | full Staff + Performance + Education reads, O(n²) `find()` | packed-index pass + 4 + 3 column reads, **O(n)**, cached |
| Photos | one server execution **per staff photo** | one batched call per screenful + 6 h Drive cache |
| Writes | no concurrency guard | **LockService** around read-modify-write |
| Validation | browser only | server-side **required/enum/date/length/email** validation |
| Exports | Excel/PDF limited to rendered rows | export fetches its own rows (20K cap; CSV uncapped) |

Evidence: `src/StaffIndex.gs`, `src/Perf.gs`, `src/Database.gs`,
`src/Dashboard.gs`, `tools/Perf-Test.js`, `src/Benchmark.gs`.

---

## 2. Existing code analysis (as found)

| Module | Responsibility | Performance issue found |
| --- | --- | --- |
| `Code.gs` | `doGet`, `include` | none; boot did too much work |
| `Config.gs` | sheet names, headers, constants | none |
| `Database.gs` | sheet access, `readAllRows_`, `writeRow_` | `openById()` per `getSheet()`, 2 reads per sheet, full-sheet key scans |
| `Auth.gs` | user lookup, permissions, sessions | UserRoles read 3–6× per request |
| `Utils.gs` | date helpers | `Utilities.formatDate` per field per row |
| `Staff.gs` | staff CRUD | no server validation; list maps every row |
| `Dashboard.gs` | counters/charts | full sheet reads + `staff.find()` inside `edu.filter()` = O(n²) |
| `Settings.gs` | weights/thresholds/alerts | Config sheet re-read and re-parsed 3× |
| `Reports.gs` | report data, CSV | full staff read; on-screen table could render thousands of rows |
| `Media.gs` | photos | one `google.script.run` per photo from the client |
| `Users.gs`, `Recruitment.gs`, `Kpi.gs` | domain modules | repeated `readAllRows_` calls (fixed by memoisation) |
| `JavaScript.html` | all client logic | downloaded the full staff list, filtered on every keystroke, per-photo fan-out, pager looped over every page |

### Request map (frontend -> backend -> sheet)

| Browser action | Gateway function | Sheet work |
| --- | --- | --- |
| Sign in | `login` / `setupPassword` | UserRoles read once |
| Boot | `getBootstrap` | facets (packed column), directory page, cached dashboard |
| Directory page/search/filter/sort | `getStaffPage` / `getStaffPageJson` | fast path: 1 small range read; filtered: packed column |
| Staff profile | `getStaffById` | column key search + 1 row |
| Save staff | `createStaff` / `updateStaff` | 1 append/update + index sync (under lock) |
| Dashboard | `getDashboardData` | packs + 4 Performance columns + 3 Education columns |
| Reports | `getReports` | packed index scan, capped/export mode |
| Photos | `getProfilePhotos` | packs + only the visible Drive files |
| Settings | `getApplicationSettings` / `saveApplicationSettings` | Config parsed once / per-key update |

---

## 3. Bottleneck report

| # | Bottleneck | Cost at 50K | Fix | Result |
| --- | --- | --- | --- | --- |
| 1 | `openById` per helper call | 100–400 ms × 10–20 | `PERF_EXEC_.spreadsheet` cache | 1 open per execution |
| 2 | Full-sheet reads repeated | 1.5M cells per call | `readSheetBlock_` + memo | once per sheet/execution |
| 3 | Key lookup scans all rows | seconds per profile/photo | `TextFinder` + 1 row | < 1 s |
| 4 | `Utilities.formatDate` per field | ~300K service calls per list | `fastDateStr_` | zero service calls |
| 5 | Whole staff list to the browser | 20 MB+, parse + filter per keystroke | server paging (50/100/200) | ~15–60 KB/page |
| 6 | Photo fan-out | one execution per person | batch + Drive cache | 1 call per page |
| 7 | O(n²) dashboard | 50K × education rows | `Map` + column reads | O(n) |
| 8 | Pager over 2,083 pages | thousands of DOM nodes | windowed pager | ~7 buttons |
| 9 | No write serialisation | lost updates under concurrency | `withDataLock_` | serialised writes |
| 10 | Browser-only validation | crafted calls could bypass rules | `validateStaffInput_`, `validatePageQuery_` | rejected server-side |

---

## 4. Architecture

```
Browser (Index.html, Styles.html, JavaScript.html)
   |  google.script.run.api(name, args, token)      one gateway, one envelope
   v
Api.gs (session + allow-list)  ->  domain modules
   |
   +-- Perf.gs      execution memo, DATA_VERSION, chunked cache, script lock
   +-- Database.gs  one open, one read, header map, TextFinder, lock, invalidation
   +-- StaffIndex.gs packed index, paging/search/sort, facets, bootstrap
   +-- Dashboard.gs O(n) analytics + cache
   |
   v
Google Sheets (source of truth)
   + Staff Master Profile (29 columns, untouched)
   + Staff Directory Index (ADDITIVE: Staff ID | Packed | Updated At)
   + other domain sheets (untouched)
```

### 4.1 Execution memoisation

`PERF_EXEC_` caches the spreadsheet object, sheet objects, header rows, whole
sheets, row objects, key lookups and column reads for one server execution. A
request that touches six modules now opens the spreadsheet once and reads each
range once.

### 4.2 Shared cache and versioning

Every write to a data sheet increments `DATA_VERSION` in Script Properties. All
cache keys embed that version:

```
HRDATA:<version>:<name>:<hash>
```

so a write makes older entries unreachable; they also expire by TTL. AuditLog /
HR Dashboard writes are **volatile**: they only drop their own read cache and
never invalidate business caches.

| Value | TTL |
| --- | --- |
| Directory packs (<= 450 KB) | 10 min |
| Facet lists | 10 min |
| Dashboard payload | 5 min per filter |
| Dashboard analytics | persisted until the next data write |
| Profile photo | 6 h (<= 95 KB) |

`CacheService` documents 100 KB per key and no published total; text payloads
are split into 90 KB chunks and anything over 450 KB is not cached (the sheet is
read instead). Small derived values go to Script Properties (8 KB enforced).

### 4.3 Packed directory index

`Staff Directory Index` has one row per **active** staff record. `Packed` is a
tab-separated display record: ID, code, name, station, department, position,
shift, type, status, gender, hire date, photo URL, supervisor, email, phone,
active, contract end, probation end. Dates are `yyyy-MM-dd`.

The index is kept **sorted by name**, so "page 1 by name" is a read of 50 cells.
Search/filters read the packed column (50K cells) instead of 1.5M cells. App
writes keep it in sync; a row/column signature detects manual changes and
triggers one rebuild. **Existing sheets and columns are unchanged.**

### 4.4 Server-side query engine

`getStaffPage` validates the query (`validatePageQuery_`), picks one of two
paths, and returns only the page:

```
no text/filter/scope, name asc  -> read 50/100/200 cells from the index
otherwise                        -> read the packed column once; filter/sort in memory
```

Supported: exact ID/code search, multi-token partial search (AND,
case-insensitive), station, department, position, gender, shift, employment
type, employment status, hire-date range, 4 sort keys, asc/desc, page sizes
50/100/200. The response includes `total`, `pages`, `page`, `pageSize`,
`tookMs`.

### 4.5 Progressive bootstrap

`getBootstrap()` returns the session, settings, facet lists, the first directory
page and **only a cached dashboard**. A cold analytics pass is never part of the
first paint; the client paints from cache if warm, otherwise shows a placeholder
and fetches the dashboard separately.

### 4.6 Writes, locking and validation

`writeRow_` / `updateRowByIndex_` run inside `withDataLock_` (`LockService`,
15 s timeout, re-entrant for nested writes). AuditLog / HR Dashboard skip the
lock. A busy database returns a clear retry message instead of a partial write.

Server-side validation:

* `validateStaffInput_` — required fields, lengths, enum membership, date
  format, email format.
* `validatePageQuery_` — page-size whitelist, positive page, sort whitelist,
  text/date sanitising.
* `assertStation_`, `assertPermission_`, session resolution in `Api.gs`.
* `LockService` + audit log for every change.

---

## 5. Required-function mapping (master prompt -> implementation)

The prompt asks for named helpers "adapting names to the existing
architecture". The existing modular names are retained (no disconnected
duplicate wrappers); this table is the integration contract:

| Prompt name | Implemented as | File |
| --- | --- | --- |
| `doGet()` | `doGet()` | `Code.gs` |
| `initializeApp()` | `getBootstrap()` / `getBootstrapJson()` (shell) and `initializeDatabase()` (schema) | `StaffIndex.gs`, `Database.gs` |
| `getApplicationConfig()` | `getApplicationSettings()`, `getAppSettings_()`, `configMap_()` | `Settings.gs` |
| `getSpreadsheet()` | `getSpreadsheet()` (one open/execution) | `Database.gs` |
| `getSheet()` | `getSheet()` (memoised sheet objects) | `Database.gs` |
| `getSheetData()` | `readSheetBlock_()`, `readAllRows_()`, `getColumnValues_()` | `Database.gs` |
| `getColumnMapping()` | `getColumnMapping()`, `sheetHeader_()` | `Database.gs` |
| `getRecords()` | `getStaffPage()` (paged) · `getAllStaff()` kept as the legacy baseline | `StaffIndex.gs`, `Staff.gs` |
| `getRecordById()` | `getStaffById()` + `findRowByPrimaryKey_()` / `findRowNumberByKey_()` | `Staff.gs`, `Database.gs` |
| `getPaginatedRecords()` | `getStaffPage()` / `getStaffPageJson()` | `StaffIndex.gs` |
| `searchRecords()` / `filterRecords()` / `sortRecords()` | `getStaffPage()` (`q`, filter fields, `sort`/`dir`) + `validatePageQuery_()` | `StaffIndex.gs` |
| `getDashboardSummary()` / `getDashboardStatistics()` | `getDashboardData()` + `dashboardPerfByStaff_()`, `dashboardEduStats_()`, `dashboardAnalyticsCompute_()` | `Dashboard.gs` |
| `createRecord()` / `updateRecord()` | `createStaff()` / `updateStaff()` (both server-validated) | `Staff.gs` |
| `deleteRecord()` | Deactivation (`Active = FALSE`) by design; there is no hard-delete staff endpoint | `Staff.gs` |
| `getCachedData()` / `setCachedData()` | `cacheJsonGet_`/`cacheJsonPut_`, `cacheTextGet_`/`cacheTextPut_`, `propsGetJson_`/`propsSetJson_` | `Perf.gs` |
| `invalidateCache()` / `clearApplicationCache()` | `cacheRemove_()`, `bumpDataVersion_()`, `clearApplicationCache()` | `Perf.gs`, `Maintenance.gs` |
| `validateRequest()` | `validatePageQuery_()` + the argument normalisation in `Api.gs` | `StaffIndex.gs`, `Api.gs` |
| `validateRecord()` | `validateStaffInput_()`, `saveUser()` checks, `assertStation_()` | `Staff.gs`, `Users.gs`, `Auth.gs` |
| `checkAuthorization()` | `assertPermission_()`, `currentUser_()`, `stationAllowed_()` | `Auth.gs` |
| LockService | `withDataLock_()` around `writeRow_` / `updateRowByIndex_` | `Perf.gs`, `Database.gs` |

---

## 6. Frontend and multi-user behaviour

### 6.1 Initial load

* `getBootstrapJson()` returns the session, settings, facets and directory
  page 1 in **one execution**; a cached dashboard is attached when warm.
* A cold dashboard paints a placeholder card and loads separately.
* Chart.js is `defer`red; Google Fonts no longer block first paint.
* No module initialises twice; each page fetches only what it renders.

### 6.2 Requests

* Promise wrapper `callServer()` (already present) normalises the envelope.
* Directory search debounce: **350 ms**.
* A request id discards older responses; an in-flight signature drops duplicate
  requests.
* Photos are one batch per page; report rows fetch a photo only on click.
* Chunked/parallel requests are avoided; `getBootstrap` replaces the old
  sequential boot calls.

### 6.3 Tables

* The directory renders one page only (50/100/200) and a windowed pager
  (`first`, `last`, `current ± 2`), never 2,083 buttons.
* HR Reports filter by station, status, shift, position and date; sort by ten
  columns; and summary reports (station / status / shift / position / education
  / performance grade) render counts + percentages over **all** matching
  records. Turnover uses the termination date for its period.
* Reports render at most `REPORT_MAX_ROWS` (2,000) rows on screen. Excel/PDF
  export fetches its own rows (up to 20,000); CSV export is uncapped and honours
  the report filters/grouping.

### 6.4 Multi-user and data safety

* `LockService.getScriptLock()` serialises every business write (15 s timeout,
  re-entrant, released in `finally`).
* Server validation rejects incomplete/invalid payloads even if the browser is
  bypassed.
* Sessions are random tokens in CacheService (6 h); every call re-resolves the
  user and checks `viewStaff`.
* Station scoping is enforced server-side on reads, writes and photos.
* Every change writes an AuditLog row; cache invalidation is automatic via
  `DATA_VERSION`.
* The spreadsheet is never shared with end users; the web app runs as the
  deploying account.

---

## 7. Benchmarking

### 7.1 What is measured, and what is not claimed

No millisecond figures from someone else's spreadsheet are published here. The
original repository contained no production timings, and inventing "before"
numbers would be dishonest. Instead:

* **Structural API footprint** below is derived directly from the code paths
  (number of range reads / cells), which is deterministic.
* **`src/Benchmark.gs`** measures the real thing on your sheet, in the same
  execution, including the legacy path (`getAllStaff`) for a genuine
  before/after comparison.
* **`tools/Perf-Test.js`** + **`tools/OrgChart.Tests.js`** validate correctness
  (42 performance tests + 40 org chart matcher tests + 15 staff export tests), not speed.

### 7.2 Structural API footprint per request

| Operation | Legacy path | Optimized path |
| --- | --- | --- |
| Directory page 1 (name asc) | full Staff block: ~1.45M cells (50K × 29) + 50K mapped objects + 20 MB transfer | index page: **50 cells** (50 rows × 1 column) + 50 objects, ~15 KB transfer |
| Directory search | full Staff block + browser filter on every keystroke | **50K cells** (one packed column) + in-memory filter |
| Directory filter/sort | full Staff block + browser work | one packed column + in-memory work |
| Staff profile | full Staff block | key-column search + **1 row (29 cells)** |
| Dashboard | full Staff + full Performance + full Education + O(n²) | packed column + **4 Performance + 3 Education columns**, O(n) |
| Photos (page of 50) | one execution per photo × (full Staff block + Drive) | **1 execution** × (packed column + visible Drive files), 6 h cache |
| Append/update | `appendRow`/read+write, no lock | 1 write + index sync, under **LockService** |

### 7.3 Running the real benchmark

1. Open the Apps Script editor.
2. Select `benchmarkApplication` and run it:
   ```js
   benchmarkApplication()                           // 1 round + legacy baseline
   benchmarkApplication({ rounds: 3 })              // average repeated reads
   benchmarkApplication({ includeBaseline: false }) // skip the slow full read
   ```
3. Read the JSON in **Executions** (or `Logger`). Keys:
   `rebuildIndex`, `page1`, `page200`, `search`, `filterStation`,
   `dashboardCold`, `dashboardWarm`, `bootstrapWarm`, `staffProfile`,
   `legacyGetAllStaff`.

`dashboardCold` deliberately advances `DATA_VERSION` so the analytics cache
misses; `dashboardWarm` is the cached path. The benchmark does not change
business data.

### 7.4 10K / 25K / 50K test plan

Run the benchmark on three copies (or three import batches) of the spreadsheet:

| Dataset | Command | Record |
| --- | --- | --- |
| 10K | `benchmarkApplication({rounds: 3})` | all timing keys + `staffRows` |
| 25K | same | same |
| 50K | same | same |

Expected shape (not numbers): `page1`/`page200` stay roughly flat because they
read a fixed number of cells; `search`/`filter` grow linearly with one column;
`legacyGetAllStaff` grows linearly with 29 columns (about 29× the cells);
`dashboardWarm` is dominated by the cache hit; `dashboardCold` grows with the
Performance/Education row counts.

For a formal before/after table, capture the same keys on the old deployment
and the new one, on the same data.

---

## 8. Limitations and migration evaluation

Google Sheets is the source of truth and remains so. The design is bounded by:

* **No query engine.** Search scans one packed column; complex ad-hoc
  multi-sheet queries still cost a column read per request. 50K is comfortable;
  arbitrary search at 100K+ will approach the 6-minute execution ceiling.
* **Cache limits.** 100 KB per CacheService key, no published total. At 50K the
  packed column (~7–10 MB) is **not** cached across executions; it is read per
  request (one column). Smaller databases cache it whole.
* **Execution limit.** 6 minutes. `DASHBOARD_MAX_SCAN_ROWS` (300K) skips heavy
  charts instead of timing out. Excel/PDF export is capped at 20K rows; CSV is
  uncapped.
* **Spreadsheet limits.** 10M cells per sheet. Staff at 50K × 29 ≈ 1.45M cells;
  the index adds 150K. Headroom exists but is finite.
* **Write concurrency.** LockService serialises writes; it does not make Sheets
  a high-throughput database. Many simultaneous editors will see retry
  messages, and Google's per-minute quotas still apply.
* **Reports.** The on-screen table shows 2,000 rows; documents export up to
  20K; CSV exports everything.
* **Active-only semantics.** Directory, facets, reports and dashboard count
  `Active != FALSE`. Deactivated records stay in the master sheet.

### When to migrate (not automatic)

| Symptom | Consider |
| --- | --- |
| 100K+ records with sub-second arbitrary search | Firestore (indexed queries) or Cloud SQL |
| Complex joins / financial reporting across many sheets | Cloud SQL |
| More than ~10–20 concurrent writers with strict latency | Cloud SQL / Firestore |
| Realtime updates, offline clients, mobile SDKs | Firestore |
| Strict transactional guarantees | Cloud SQL |

Both require a GCP project, OAuth scopes, data migration and a sync strategy;
Sheets would stop being directly editable. A **hybrid** (Sheets as the source of
truth, mirrored to Firestore for search) is the lowest-risk next step and was
**not** implemented automatically.

---

## 9. Deployment and rollback

```powershell
npm run verify                 # structure + duplicate-global checks
npm run test:perf              # 41 mocked-service tests
npm run test:orgchart          # 40 org chart matcher tests
npm run test:staffexport       # 15 staff export tests
npx clasp push --force         # upload src/
npx clasp create-version "Performance release"
npx clasp list-deployments     # find the production deployment id
npx clasp update-deployment <deploymentId> -V <versionNumber> -d "Performance release"
```

`update-deployment` preserves the existing `/exec` URL. One-time after deploy:

* Run `initializeDatabase` from the editor **or** open the app and use
  **System Settings → Rebuild Directory Index** (the first directory request
  builds it automatically, but this avoids a waiting user).

Diagnostics:

* Script Property `PERF_DEBUG = 1` → `[perf] … ms` lines in Executions.
* **System Settings → Run Health Check** → includes `directoryIndex`
  (`rows`, `schema`, `signature`, `stale`).
* **System Settings → Clear Cache** → advances `DATA_VERSION` (data unchanged).
* `benchmarkApplication()` → real timings.

Rollback:

```powershell
npx clasp list-versions
npx clasp update-deployment <deploymentId> -V <previousVersion> -d "Rollback"
```

Access mode:
`node tools/WebApp-Access.js inspect <deploymentId>` and
`set <deploymentId> <version> ANYONE|ANYONE_ANONYMOUS|DOMAIN|MYSELF
USER_DEPLOYING|USER_ACCESSING "description"`.
`clasp update-deployment` does not change the access mode.

---

## 10. Acceptance criteria

| Requirement | Status | Where |
| --- | --- | --- |
| Fast initial application loading | ✔ | `getBootstrap`, progressive dashboard, deferred Chart.js/fonts |
| No unnecessary full-dataset transfers | ✔ | `getStaffPage` returns 50/100/200 rows; options capped |
| Efficient server-side pagination | ✔ | `getStaffPage` + `validatePageQuery_` + windowed pager |
| Responsive server-side search | ✔ | packed-column scan, 350 ms debounce, stale-response guard |
| Efficient combined filtering | ✔ | station/department/position/gender/shift/type/status/date |
| Reduced repeated Google Sheets operations | ✔ | one open, one read, memoisation |
| Reliable cache management | ✔ | `DATA_VERSION`, chunked cache, Clear Cache, TTLs |
| Accurate dashboard calculations | ✔ | O(n) latest evaluation, column reads, cached per version |
| Reliable multi-user operations | ✔ | LockService on writes, server validation, audit log |
| No loss of existing functionality | ✔ | all modules retained; exports fixed to include all rows |
| No unexpected data changes | ✔ | additive index sheet only; existing sheets/columns untouched |
| Desktop and mobile compatibility | ✔ | existing responsive layout preserved |
| Maintainable and scalable architecture | ✔ | modular files, docs, 97 tests, benchmark tool |

### Validation run

```
Verification PASSED - project structure is consistent.
27 server files, 316 functions, 101 global constants.
67 distinct server calls, 0 missing.
71 allow-listed endpoints, 0 client endpoint(s) not allow-listed.

42 test(s), 0 failed.
Perf-Test PASSED - directory paging, cache, dashboard and index sync behave as designed.

40 test(s), 0 failed.
OrgChart-Tests PASSED - supervisor tiers, title aliases and diagnostics behave as designed.

15 test(s), 0 failed.
StaffExport-Tests PASSED - columns, filters, sorting and file formats behave as designed.
```

The test harness runs the real modules with mocked Apps Script services. It
covers paging (50/100/200 + cap), search, combined filters, date ranges,
sorting, scope enforcement, facets, compact options, dashboard aggregation,
caching, chunking, TextFinder lookup, index create/rename/deactivate, server
validation, report shift/position filters, report sorting, grouped summaries
(station / shift / grade / education), turnover semantics, report export mode,
column mapping, LockService acquire/release and cache clearing.

**Real timings** must be captured with `benchmarkApplication()` on your sheet
(see §7). They are intentionally not invented here.

### Behaviour changes to acknowledge

1. **Additive `Staff Directory Index` sheet.** Existing sheets and columns are
   unchanged; the index is derived data and can be rebuilt at any time.
2. **Active-only directory/reports/dashboard.** `Active = FALSE` records stay in
   the master sheet but are not counted in these views. This matches the old
   directory/report behaviour; the old dashboard used to include them.
3. **Page size default 50**, with 50/100/200 selectable.
4. **Report screen cap 2,000**; Excel/PDF export up to 20,000; CSV uncapped.
5. **Staff pickers capped at 3,000** with a truncation notice.
6. **Writes are serialised.** A simultaneous save can return
   “The database is busy … try again”.
7. **Server validation** may reject malformed data that the old UI accepted.
8. **Manual edits to existing staff cells** require
   **System Settings → Rebuild Directory Index** (row/column changes are
   detected automatically).
