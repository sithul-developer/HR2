# HR Staff Profile Management (Google Apps Script)

An HR staff-profile system delivered as a **Google Apps Script web app**:
the UI is served by `HtmlService`, all business logic runs server-side inside
Apps Script, and the database is a **Google Spreadsheet** (one sheet per entity)
with **Google Drive** used for profile photos and applicant CVs.

Existing features: staff master profiles with photo upload, education,
career history, training, an **organizational chart** built from the Supervisor
field (interactive tree, station / department filters, search, print and CSV
export), **dynamic KPI evaluation sheets** (any number of
templates, each with its own sections, metrics, target points and rating bands,
auto-matched to a staff member's department / position / employment type) with
**automatic earning %** (`result ÷ Target Pts × 100`, `≥ target`, `≤ target` or
manual) and **Excel / PDF export** on a BVM Petroleum letterhead, plus the legacy
weighted scores with automatic grading, dashboard charts (Chart.js), HR reports
with saved remarks, **station / shift / position / status / date filters,
sorting, grouped summaries and CSV / Excel / PDF export**, a **staff master
list export (Excel / CSV / PDF)** with every employee field, vacancy/applicant
recruitment pipeline with CV attachments, **company logo and browser tab icon
(favicon) uploads**, alert window settings, role-based
access control, an audit log and a **collapsible grouped sidebar** (persisted
icon rail on desktop, off-canvas drawer with backdrop on mobile).

> **Performance/scalability delivery report:** see [PERFORMANCE.md](PERFORMANCE.md)
> for the bottleneck analysis, architecture, required-function mapping,
> benchmarking method and Google Sheets limits at 10K–50K records.

---

## 1. How it runs

```
Browser (Index.html + Styles.html + JavaScript.html)
        |  google.script.run.<serverFunction>(...)
        v
Apps Script runtime (V8)  ->  Code.gs / Config.gs / Auth.gs / Staff.gs / ...
        |  SpreadsheetApp            |  DriveApp
        v                            v
HR database spreadsheet        'HR Staff Photos', 'HR Staff CVs' folders
```

There is no build step and no backend server to host: `clasp` uploads the files
in `src/` into an Apps Script project and Google executes them.

Every server function returns the same envelope:

```js
{ ok: true,  data: { ... } }   // success
{ ok: false, error: 'message' } // failure
```

The browser wrapper `callServer(fn, ...args)` in `JavaScript.html` unwraps that
envelope, so all new server functions must follow the same shape.

**Scaling in one line:** after sign-in, `getBootstrap()` returns the session,
settings, facet lists, the first directory page and the dashboard in **one**
execution; the directory then asks for one page at a time. No endpoint sends the
whole master sheet to the browser. Section 12 explains the design in detail.

---

## 2. Repository structure

```
HR/
|-- .clasp.json              # scriptId + rootDir -> "src"
|-- .claspignore             # only appsscript.json / *.gs / *.html are pushed
|-- .gitignore
|-- .editorconfig
|-- package.json             # clasp dev dependency + run scripts
|-- README.md
|-- PERFORMANCE.md           # performance/scalability delivery report
|-- tools/
|   |-- Verify-Project.ps1            # dependency-free structure/consistency checks
|   |-- Perf-Test.js                  # mocked-service tests for paging/cache/dashboard
|   |-- OrgChart.Tests.js             # supervisor matching / title alias / diagnostics tests
|   |-- StaffExport.Tests.js          # staff master export columns / filters / format tests
|   |-- WebApp-Access.js              # inspect / set a deployment's web app access mode
|   |-- auto-deploy.js                # one-shot / watch / scheduled deployment pipeline
|   |-- deploy.config.json            # deployment ID + auto-deploy settings
|   |-- Deploy-Now.cmd                # double-click: deploy changed src/ once
|   |-- Deploy-Watch.cmd              # double-click: watch src/ and redeploy
|   |-- Copy-Files-To-AppsScript.ps1  # guided clipboard install (Option A)
|   |-- Install-Node-NoAdmin.ps1      # Node.js into %LOCALAPPDATA% - no admin/UAC
|   `-- Start-ClaspDeploy.ps1         # install/login/push/deploy (Option B)
|-- backup/
|   `-- code.gs.original      # pre-refactor single file, reference only
`-- src/                     # <- everything here is pushed to Apps Script
    |-- appsscript.json      # manifest: V8, scopes, web app access, timezone
    |-- Code.gs              # doGet() + include() (entry point)
    |-- Config.gs            # sheet names, headers, roles, defaults, limits
    |-- Perf.gs              # execution memo + versioned/chunked CacheService + write lock
    |-- Database.gs          # spreadsheet/sheet helpers, initializeDatabase()
    |-- Benchmark.gs         # editor-only real on-sheet performance benchmark
    |-- StaffIndex.gs        # packed directory index, server-side paging, facets, bootstrap
    |-- Auth.gs              # user lookup, permissions, audit log
    |-- Utils.gs             # date normalisation + length of service
    |-- Setup.gs             # setup(), getOrCreateHrSpreadsheet_(), onOpen()
    |-- Staff.gs             # staff master profile list/read/create/update
    |-- OrgChart.gs          # organizational chart from the Supervisor field
    |-- Education.gs         # education & qualifications
    |-- Career.gs            # service & career history
    |-- Training.gs          # training & development
    |-- Performance.gs       # evaluations, KPI sheet, total + rating
    |-- Kpi.gs               # dynamic KPI templates: storage, scoping, points, ratings, auto earning %
    |-- Logo.gs              # BVM Petroleum droplet mark: inline SVG + PNG data URI for UI and PDF
    |-- Branding.gs          # company logo upload: add / update / reset (Drive file + Config key)
    |-- Favicon.gs           # browser tab icon upload: add / update / reset (Drive file + Config key)
    |-- Export.gs            # Excel (.xlsx) and PDF documents for evaluations and report tables
    |-- Settings.gs          # weights, thresholds, alert windows
    |-- Reports.gs           # reports: filters, sort, grouped summaries, CSV/Excel/PDF
    |-- Recruitment.gs       # vacancies, applicants, CV files
    |-- Users.gs             # UserRoles management
    |-- Media.gs             # profile photo upload / read
    |-- Maintenance.gs       # database health check
    |-- Index.html           # app shell, page templates, modals
    |-- Styles.html          # <style> block
    `-- JavaScript.html      # <script> block: all client logic
```

`Index.html` pulls the other two templates with `<?!= include('Styles'); ?>`
and `<?!= include('JavaScript'); ?>`, therefore the **file names must match the
include() calls exactly** (`Styles.html`, `JavaScript.html`, `Index.html`).

---

## 3. Prerequisites

* A Google account with access to Apps Script, Sheets and Drive.
* **Node.js 20+ with npm** - only needed for `clasp` (command-line deploys).
  clasp 3.x refuses to start on older runtimes; a current LTS is recommended.
  Download: <https://nodejs.org/en/download>, or run
  `tools\Install-Node-NoAdmin.ps1`, which unpacks the official zip into
  `%LOCALAPPDATA%\node` and appends it to the *user* `PATH` **without a UAC
  prompt** - use it when the MSI / winget install is blocked or cancelled.
* The `npm` / `npx` shims are `.ps1` files, and the default PowerShell policy
  blocks them (`... cannot be loaded because running scripts is disabled`).
  Call `npm.cmd` / `npx.cmd` instead - both helper scripts already do - or run
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.
* Windows PowerShell 5.1+ - only for the optional `npm run verify` check.

The app itself has no local runtime: browsers talk to Google directly.

---

## 4. Quick start

> **Two helper scripts do the boring parts:**
> `tools\Copy-Files-To-AppsScript.ps1` walks through Option A (copies each file
> to the clipboard and tells you the exact name to create) and
> `tools\Start-ClaspDeploy.ps1` runs Option B end to end
> (`-InstallNode` installs Node LTS via winget, `-ScriptId <id>` fills in
> `.clasp.json`, `-CheckOnly` only reports, `-Deploy` also creates a deployment).
> Add `-List` / `-CheckOnly` to preview either one without changing anything.
>
> No Node.js yet and you would rather not answer a UAC prompt? Run
> `tools\Install-Node-NoAdmin.ps1` first - it needs no administrator rights.

### Option A - no local tooling (about 5 minutes)

Everything in `src/` maps 1:1 onto Apps Script files, so the app can be
installed entirely in the browser:

1. Open <https://script.google.com/home> and click **New project**, name it
   `HR Staff Profile Management`.
2. **Project Settings** -> copy the **Script ID** (also shown in the URL).
3. Recreate the files from `src/` in the editor: for every `*.gs` use
   **+ > Script** and for every `*.html` use **+ > HTML**, keeping the exact
   file names (`Index`, `Styles`, `JavaScript`). Paste the local contents.
4. **Project Settings** -> tick *Show "appsscript.json" manifest file*, then
   replace it with the contents of `src/appsscript.json`.
5. Select the `setup` function and click **Run**; approve the OAuth consent
   screen. The execution log prints the spreadsheet ID / URL and the sheets.
6. **Deploy > New deployment > Web app**: *Execute as* = **Me**, *Who has
   access* = **Anyone** (or *Anyone with a Google account*). Copy the `/exec`
   URL.
7. Open the URL, sign in as the account that ran `setup()` (it is registered
   as `SYSTEM_ADMIN`), then use **User Management** to add the rest of HR.

### Option B - clasp (recommended once you keep editing)

Prerequisites: Node.js 20+ and the Apps Script API switched on at
<https://script.google.com/home/usersettings>.

```powershell
# One-time setup
tools\Install-Node-NoAdmin.ps1   # only when Node.js is missing (no admin/UAC)
npm.cmd install                  # installs @google/clasp locally
npm.cmd run login                # opens the browser once, stores %USERPROFILE%\.clasprc.json

# Every deploy
npm.cmd run push                 # uploads the 32 files in src\
npm.cmd run open                 # opens the editor: Run setup(), then Deploy
npm.cmd run deployments          # lists deployment IDs (web app = .../<id>/exec)
npm.cmd run open:web             # opens the deployed web app
```

> Use `npm.cmd` / `npx.cmd` in PowerShell - the `.ps1` shims are blocked by the
> default execution policy (`... running scripts is disabled`).

### Publishing the source to GitHub

This machine has no `git.exe` and no GitHub CLI, so `tools/push-github.js`
publishes the workspace through the **GitHub REST API** (blobs -> tree ->
commit -> ref) with Node's built-in `https` module - nothing to install:

```powershell
node tools/push-github.js --check     # read-only: repo state + pending changes
node tools/push-github.js --list      # exactly which files are published
$env:GITHUB_TOKEN = '<fine-grained PAT: Contents = Read and write>'
node tools/push-github.js             # create / update the branch
```

The `SKIP_DIRS` / `SKIP_FILES` / `SKIP_EXT` lists mirror `.gitignore`, so
`node_modules/`, `*.log`, `.clasprc.json`, `package-lock.json` and
`.deploy-state.json` never leave the machine (keep them in step when
`.gitignore` changes). The token is read from `GITHUB_TOKEN` / `GH_TOKEN` and is
never written to disk; `GITHUB_REPO` overrides the default
`https://github.com/sithul-developer/HR2.git`.

Day-to-day loop: edit anything under `src/` -> `npm run push` (or
`npm run watch`) -> refresh the web app. `npm run pull` downloads the remote
copy and **overwrites local files**, so only use it when the online editor
holds changes you do not have locally.

> `clasp create` and `clasp clone` refuse to run while `.clasp.json` exists,
> and `clasp create` also pulls a brand-new project's default `Code.gs`,
> which would replace yours. That is why this repository ships a ready
> `.clasp.json` and the flow above only ever *pushes*.

> **Current deployment** - Script ID
> `1HQUnzqWgo8G_nmnM9p5jRKSttXkXxl4tKP-VqVCGP6FJY3rMzZRwNadO`, version 22
> (company logo: add / update / reset from *System Settings*, shown in the
> sidebar, browser tab, KPI banner and PDF/Excel letterheads; a missing Drive
> file self-heals back to the built-in BVM Petroleum mark),
> web app URL
> <https://script.google.com/macros/s/AKfycbxIA6c68sIF_b_fpiuzaUc-IWn4q2Joq9hdDHVvk2tp8opGfkO7N4XCT5vm3Z5Zvsbu4Q/exec>
> (`npm run deployments` reprints the ID together with its version).

To ship a change **without changing the web app URL**, bump the version and
update the existing deployment instead of creating a new one:

```powershell
npx.cmd clasp push --force
npx.cmd clasp create-version "what changed"
npx.cmd clasp update-deployment <deploymentId> -V <version> -d "what changed"
```

`clasp create-deployment` mints a *second* deployment with a new URL, which is
why the original `/exec` link keeps serving the old version until you either
update that deployment or switch over.

### npm scripts

| Script | Command | Purpose |
| --- | --- | --- |
| `npm run login` / `logout` | `clasp login` / `logout` | Google credential management |
| `npm run status` | `clasp status` | Files clasp would push |
| `npm run push` | `clasp push` | Upload `src/` to Apps Script |
| `npm run push:force` | `clasp push --force` | Upload and overwrite the remote manifest without asking |
| `npm run watch` | `clasp push --watch` | Push on every save |
| `npm run pull` | `clasp pull` | Download the remote project (overwrites local files) |
| `npm run open` | `clasp open` | Open the Apps Script editor |
| `npm run open:web` | `clasp open-web-app` | Open a deployed web app |
| `npm run logs` | `clasp tail-logs` | Stream `console.log` output |
| `npm run snapshot` | `clasp create-version` | Freeze an immutable version |
| `npm run deploy` | `clasp create-deployment -d "..."` | New deployment running `@HEAD` |
| `npm run deployments` | `clasp list-deployments` | Deployment IDs + versions |
| `npm run verify` | `tools\Verify-Project.ps1` | Offline structural checks |
| `npm run test` | all Node suites | Performance layer + Org Chart matcher + staff export tests |
| `npm run test:perf` | `tools\Perf-Test.js` | Mocked-service tests for paging / cache / dashboard / index |
| `npm run test:orgchart` | `tools\OrgChart.Tests.js` | Supervisor matching, title aliases, station-filter head-office retention and data-quality diagnostics |
| `npm run test:staffexport` | `tools\StaffExport.Tests.js` | Staff master export columns, filters, sorting, CSV / Excel / PDF payloads and the Reports-page list |
| `npm run deploy:auto` | `tools\auto-deploy.js --once` | Verify + push + version + update deployment (no-op if unchanged) |
| `npm run deploy:auto:tests` | `tools\auto-deploy.js --once --tests` | Same, after the 42 + 40 + 15 Node tests |
| `npm run deploy:auto:force` | `tools\auto-deploy.js --once --force` | Redeploy even when `src/` is unchanged |
| `npm run deploy:watch` | `tools\auto-deploy.js` | Watch `src/` and auto-deploy on save |

Deployment tips:

* `npm run deploy` creates a **@HEAD** deployment whose `/exec` URL always
  serves the most recently pushed code - convenient while building.
* For a frozen release run `npm run snapshot`, then
  `npx clasp create-deployment -V <version> -d "v1.0"`.
* Re-deploying an existing deployment:
  `npx clasp create-deployment -i <deploymentId>`.
* `/exec` = deployed version, `/dev` = latest saved code (only visible to
  editors of the script).

### Automatic deployment

`tools/auto-deploy.js` runs the complete release pipeline **only when `src/`
actually changed**:

```
verify (optional) -> tests (optional) -> clasp push -> create-version -> update-deployment
```

```powershell
npm run deploy:auto          # deploy now (no-op when nothing changed)
npm run deploy:auto:tests    # verify + 97 tests + deploy
npm run deploy:auto:force    # redeploy even when the hash is unchanged
npm run deploy:watch         # watch src/ and deploy ~2.5 s after each save
```

How it works:

* A SHA-256 of every file under `src/` is stored in `.deploy-state.json`, so a
  scheduled or repeated run does nothing when the code is unchanged.
* The existing deployment is **updated in place**, so the `/exec` URL never
  changes; the deployment's access mode is preserved.
* Each changed batch gets a new immutable version; the description records the
  auto-deploy timestamp. If you save very frequently, prefer `deploy:auto` or
  the scheduled task over watch mode to keep the version history compact.
* `.deploy.log` keeps a timestamped history.
* Watch mode coalesces saves with a 2.5 s debounce, queues one follow-up deploy
  if files change during a push, and stops with `Ctrl+C`.
* Windows shortcuts: double-click `tools\Deploy-Now.cmd` (one-shot) or
  `tools\Deploy-Watch.cmd` (watch).

Configuration - `tools/deploy.config.json`:

```json
{
  "deploymentId": "AKfycb...",
  "descriptionPrefix": "Auto deploy",
  "pollMs": 1500,
  "debounceMs": 2500,
  "deployOnStart": true,
  "verify": true,
  "tests": false
}
```

The deployment ID is public (it is part of the `/exec` URL); no credentials are
stored. clasp reads `~/.clasprc.json`, so run `npx clasp login` once first.

**Scheduled auto-deploy (no terminal kept open):**

```powershell
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node `
  -Argument "tools\auto-deploy.js --once" -WorkingDirectory "D:\Desktop\HR"
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) `
  -RepetitionInterval (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName "HR auto deploy" `
  -Action $action -Trigger $trigger `
  -Description "Deploy the HR web app when src/ changes"
```

Every five minutes the task checks the source hash and deploys only when needed.
Rollback remains
`npx clasp update-deployment <deploymentId> -V <previousVersion> -d "Rollback"`.

### First-run details

`setup()` (in `Setup.gs`) does three things:

1. Resolves the database spreadsheet and stores its ID in the
   `SPREADSHEET_ID` **Script Property**. A container-bound script reuses its
   own spreadsheet; otherwise a new `HR Staff Database` file is created in
   the owner's Drive.
2. Calls `initializeDatabase()` (`Database.gs`), which creates every missing
   sheet (including `KPI Templates`), writes the header rows from `Config.gs`,
   seeds the `Config` sheet, seeds or migrates the default KPI template and
   registers the running user as `SYSTEM_ADMIN` when `UserRoles` is empty.
3. Logs the spreadsheet / web app URLs and the list of sheets.

To point the app at an existing spreadsheet run
`setup('1AbC...spreadsheetId')` instead, or set the `SPREADSHEET_ID` script
property by hand (Project Settings > Script Properties). The account that runs
the script must own or have edit access to that file, and the web app executes
as the deploying user, so the spreadsheet belongs to that account.

---

## 5. Access control

Roles live in the `UserRoles` sheet (`Email`, `Display Name`, `Role`,
`Station Scope`, `Active`) and are resolved by `Auth.gs` from
`Session.getActiveUser().getEmail()`. Unknown accounts get `UNAUTHORIZED`,
deactivated rows are refused - both are handled by the UI with a clear warning
instead of a hard error.

| Permission | SYSTEM_ADMIN | HR_ADMIN | DEPT_MANAGER | EVALUATOR | READ_ONLY |
| --- | --- | --- | --- | --- | --- |
| `viewStaff` | Y | Y | Y | Y | Y |
| `viewSensitive` | Y | Y | Y | - | - |
| `createStaff` | Y | Y | - | - | - |
| `updateStaff` | Y | Y | Y | - | - |
| `deleteStaff` | Y | Y | - | - | - |
| `saveEvaluation` | Y | Y | Y | Y | - |
| `approveEvaluation` | Y | Y | - | - | - |
| `exportCsv` | Y | Y | Y | - | - |
| `viewReports` | Y | Y | Y | - | Y |
| `manageSettings` | Y | Y | - | - | - |
| `manageUsers` | Y | - | - | - | - |

Every server function calls `assertPermission_('perm')` before touching data,
and `logAudit_(...)` records the actor, action and entity in `AuditLog`.
`exportCsv` guards the Excel/PDF documents (`exportKpiEvaluation`,
`exportTableDocument`), but an evaluator holding `saveEvaluation` may also export
the KPI sheet they are filling in.

#### Sign-in and station scope

**Login page.** The app has its own email + password login page (`#loginScreen`).
Passwords are never stored: `UserRoles` keeps `Password Hash` (SHA-256 of
`salt:password`, stretched over `PASSWORD_HASH_ROUNDS` = 220 rounds) and
`Password Salt`. `passwordProblem_()` enforces 8+ characters with a letter and a
number; `setPasswordOnRow_()` writes the salt/hash pair. A successful `login()`
stores a random token in the script cache for 6 hours and returns it - the
browser keeps it in `localStorage` and sends it with every call.

**Gateway.** The browser never calls a server function directly: `callServer()`
goes through `api(name, args, token)` in `Api.gs`, which resolves the token, pins
the account for that execution (`SESSION_USER_`), refuses anything outside
`PUBLIC_API_`, and answers `SESSION_EXPIRED` when the token is gone (the client
then shows the login page again). `setup`, the `..._` helpers and
`resetAdminPassword` are therefore editor-only, whatever the browser sends.

**First run / migration.** While `UserRoles` has no rows the login page asks for
the administrator email + password and creates the `SYSTEM_ADMIN`. While it has
rows but no password yet, an existing active `SYSTEM_ADMIN` can claim its account
("Set the first password"). Once any password exists that endpoint refuses, so it
can never be used to take over an account; the admin then sets the other
passwords in **User Management → Add/Edit User → Password**. Locked out? Run
`resetAdminPassword('admin@company.com', 'NewPass123')` from the Apps Script
editor.

The sidebar chip shows the role and station and carries **Password**
(self-service change) and **Sign out**. The last active `SYSTEM_ADMIN` can never
be demoted or deactivated (`saveUser`).

**Station scope.** `UserRoles.Station Scope` is the data boundary. A scoped role
(`DEPT_MANAGER`, `EVALUATOR`, `READ_ONLY`) only sees its own station; an empty
scope means "all stations" (with a visible warning, so nothing is silently
hidden). `SYSTEM_ADMIN` and `HR_ADMIN` are global, always see every station, and
their scope is cleared on save.

| Surface | Scoped behaviour |
| --- | --- |
| Staff list, profile, education, career, training, photos | filtered by station; reads *and* writes of another station's staff are rejected by `assertStaffInScope_` |
| Evaluations (list, save, delete) | same guard, resolved through the staff record |
| Dashboard counters and charts | computed from the visible staff only |
| Reports + CSV export, staff master export | the scope station is forced; the filter bar can narrow it, never widen it |
| Vacancies, applicants and CVs | filtered/guarded through the vacancy's station (`vacancyInScope_`, `applicantInScope_`) |
| User Management | `SYSTEM_ADMIN` only; the station picker lists the real stations from the staff file |

The guards live in `Auth.gs`: `currentStationScope_()`, `stationAllowed_()`,
`assertStation_()` and `assertStaffInScope_()`.

---

## 6. Data model

One spreadsheet, one sheet per entity. Header rows are authoritative and are
(re)written by `initializeDatabase()`; never reorder columns by hand.

| Sheet | Contents | Key columns |
| --- | --- | --- |
| `Staff Master Profile` | One row per employee | `Staff ID`, `Employee Code`, `Full Name`, `Station Name`, `Position`, `Department`, `Supervisor`, `Employment Status`, `Active` |
| `Staff Directory Index` | Materialised, name-sorted directory of the **active** staff records (maintained automatically, rebuilt on demand) | `Staff ID`, `Packed`, `Updated At` |
| `Education & Qualifications` | Degrees, certificates, skills | `Education Record ID`, `Staff ID`, `Education Level`, `Graduation Year`, `Certification Expiry Date` |
| `Service & Career History` | Promotions, transfers, goals | `Career Record ID`, `Staff ID`, `Effective Date`, `Change Type`, `New Position` |
| `Training & Development` | Courses and certifications | `Training Record ID`, `Staff ID`, `Training Course`, `Completion Date`, `Certification Expiry` |
| `Performance Evaluation` | KPI sheet results + legacy weighted scores | `Evaluation ID`, `Staff ID`, `Evaluation Period`, `Total Score`, `Performance Grade`, `KPI Detail`, `KPI Earned Points`, `KPI Rating`, `KPI Template ID` |
| `KPI Templates` | One row per KPI sheet (dynamic, scoped) | `Template ID`, `Name`, `Department`, `Position`, `Employment Type`, `Sections`, `Ratings`, `Is Default`, `Active`, `Version` |
| `Vacancies & Recruitment` | Open positions | `Vacancy ID`, `Position Title`, `Headcount`, `Open Date`, `Status` |
| `Applicants` | Recruitment pipeline | `Applicant ID`, `Vacancy ID`, `Stage`, `CV URL`, `Interview Date` |
| `Report Remarks` | Saved HR comments per report | `Remark ID`, `Report Type`, `Scope Key`, `Remark` |
| `HR Dashboard` | Cached dashboard metrics | `Metric`, `Value`, `Note` |
| `Config` | JSON settings (see below) | `Key`, `Value`, `Updated At`, `Updated By` |
| `AuditLog` | Append-only change trail | `Log ID`, `Timestamp`, `User Email`, `Action`, `Entity`, `Entity ID` |
| `UserRoles` | Authorized users | `Email`, `Display Name`, `Role`, `Station Scope`, `Active` |

`Config` keys:

* `WEIGHTS` - six evaluation weights (`workQuality`, `productivity`,
  `teamwork`, `communication`, `attendance`, `leadership`).
* `THRESHOLDS` - grade cut-offs (`A` >= 90, `B` >= 80, `C` >= 70, `D` >= 60,
  `E` below 60 with the default seed).
* `ALERT_DAYS` - reminder windows for `contract`, `probation`, `evaluation`
  and `cert` expiries.
* `ORG_SUPERVISOR_MAP` - manual organizational-chart links
  (`{ "supervisor label": "STF-XXXXXXXX" }`), written by the **Link** button in
  the Org Chart data-quality panel.
* `ORG_HQ_STATIONS` - station / location names that belong to head office
  (default `["QH","HQ","Head Office","Head Quarters"]`). HQ records are matched
  for every station-scoped viewer and are charted above the stations they
  manage.
* `ORG_ALL_STATION_POSITIONS` - job titles that oversee every station (default
  `["Retail Oil Business Operations Manager"]`). Such a supervisor value resolves
  to the head-office holder before any station-local match, and that holder stays
  above the station when the chart is filtered by station.

Both org-chart lists are edited in **System Settings -> Organizational Chart**
and stored as JSON arrays; a comma or line separated string is accepted too.

`KPI_TEMPLATE` is no longer read at runtime: the single JSON template from the
first KPI release is migrated into the `KPI Templates` sheet by the first
`setup()` / `initializeDatabase()` run.

### Staff directory export (Excel / CSV / PDF)

The **Staff Directory** filter bar has a labeled grid — Search, Gender, Station,
**Position**, Shift, Status and Type — plus an action bar with page size, sort,
**Clear** and the export format picker. The Position list comes from the staff
facet list, and every filter applies to paging **and** to the export.

**Export** (permission `exportCsv`) offers **Excel (.xlsx)**, **CSV** or
**PDF**. `exportStaffList` reads the Staff sheet on the server, applies the
signed-in user's station scope and the directory filters, and writes these 18
columns in this order:

`Staff ID`, `Employee Code`, `Full Name`, `Gender`, `Date of Birth`,
`Phone Number`, `Station Name`, `Position`, `Shift`, `Hire Date`,
`Employment Status`, `Supervisor`, `Work Location`, `Emergency Phone`,
`Exit Date`, `Created At`, `Updated At`, `Active`.

* Unlike the on-screen page, the export is **not limited to one page** and
  includes inactive records too (so leavers with a termination date are
  exported); `Active` prints **Yes / No**.
* Dates are `yyyy-MM-dd`; `Created At` / `Updated At` keep the time
  (`yyyy-MM-dd HH:mm`). Excel stores dates as real date cells and the PDF
  right-aligns them.
* CSV is UTF-8 with a BOM (so Excel opens Khmer names correctly) and is
  **uncapped**; Excel/PDF are capped at `REPORT_EXPORT_MAX_ROWS` (20,000) like
  the report exports and warn when rows were left out.
* The file travels as base64 inside a JSON **string** envelope (the same
  transport as the report exports), and every export is recorded in `AuditLog`
  (`EXPORT` / `Staff`).

The same list is the **default HR Reports entry**: **Report → Staff List (all
fields)** (`getStaffMasterReport`) renders the 18 columns on screen (capped at
`REPORT_MAX_ROWS`, 2,000 rows, with a “Limited” note), and the report toolbar's
**Export CSV / Export Excel / Export PDF** buttons produce the same file through
`exportStaffList` with the report filters (station, status, shift, position,
hire-date range, sort). The previous photo/action report is still available as
**Staff Directory (photos)**.

The report bar itself is a labeled filter grid (Report, From, To, Station,
Shift, Position, Status, Sort) with a separate action bar: **Run / Clear** on the
left, and **Print**, a compact **Export (CSV | Excel | PDF)** group and the
recruitment-only **+ Vacancy** on the right. Pressing Enter in any filter runs the
report, and the toolbar collapses to 3 / 2 / 1 columns on narrow screens.

### Organizational chart

**Org Chart** (sidebar, permission `viewStaff`) draws the reporting tree from the
existing `Supervisor` column - no extra sheet or column is required.

* `getOrgChart(filters)` reads the active staff records in the signed-in user's
  station scope and resolves each supervisor by **Staff ID**, **employee code**,
  **exact name**, **position title**, a **unique name prefix** (`Dara` ->
  `Dara Sok`), then a **similar position title** (one extra / missing word,
  `Retail Oil Business Operations Manager` -> `Retail Business Operations
  Manager`). A value that stays unknown or ambiguous - or whose manager is
  outside the viewer's station scope - makes that person a top-level node and is
  returned in `stats.unmatched`.
* HR often stores a job title instead of a person in the `Supervisor` column
  (`Station Manager`, `Acting Station Manager`, `Retail business development
  manager`). Those values are matched against the staff **Position** field: the
  only holder of that title in the employee's station wins, otherwise a title
  that is unique across the whole scope. `Acting` / `Interim` works in **both
  directions** (a value without the prefix finds an `Acting Station Manager`
  record and vice versa, exact spelling first); trailing numbers
  (`Team Leader 1`), `- qualifier` / `, qualifier` suffixes and word order are
  ignored, and when several people in the same station hold the title the
  employee's **Shift**, then **Department**, narrows it down. Titles are also
  compared **plural / abbreviation insensitive** (`Operations` == `Operation`
  == `Ops`, `Manager` == `Mgr`, `&` / `and` and `of` ignored), so
  `Retail Oil Business Operation Manager` and `Retail Oil Business Ops Manager`
  both find the `Retail Oil Business Operations Manager` record. Rank words
  (`Assistant`, `Deputy`, `Head`, `Senior`, `Relief`, ...) and two-word
  substitutions block the similar-title tier, and any remaining tie stays
  unmatched instead of guessing.
* Unmatched values are explained, not just counted: `stats.unmatchedDetails`
  carries `reason` (`ambiguous`, `outOfScope`, `allStationVacant` or `unknown`),
  the in-scope staff rows that use the value and up to three **likely matches**
  (closest position titles on screen). `allStationVacant` means the value is one
  of the `ORG_ALL_STATION_POSITIONS` titles but no **active** staff record holds
  that position, so the panel tells HR to add (or reactivate) the role holder or
  remove the title from the settings. Names from another station are never sent -
  an out-of-scope value only says so.
* Anything still unmatched can be linked by hand: the data-quality panel shows,
  per value, why it failed, who is affected, the likely matches as one-click
  **Link** buttons, and a full staff picker with **Link** (permission
  `updateStaff`). The link is stored as `ORG_SUPERVISOR_MAP` in the `Config`
  sheet, takes precedence over every automatic rule and can be removed again
  with **Unlink**. This resolves labels such as `Station Attendant Team Leader 1`
  without editing the staff rows.
* **Head office oversees every station.** Staff rows whose `Station Name` is a
  configured HQ location (`QH`, `HQ`, ...) are matched for station-scoped users
  even though that user cannot browse another station: when an HQ person manages
  somebody on screen, the manager (and their own HQ chain) is added to the chart
  with an `HQ · all stations` badge and the `HQ / all stations` counter. Titles
  listed in `ORG_ALL_STATION_POSITIONS` (`Retail Oil Business Operations
  Manager`) behave the same way even when the role holder's `Station Name` is a
  regular station: they are in the matching pool for every viewer (no more
  "outside your scope"), sit **above** any station-local holder with a similar
  title, and carry an `All stations` badge. A manual **Link** may also target an
  HQ or all-station manager. Both lists are edited in
  **System Settings -> Organizational Chart**.
* Filtering by station or department hides records and re-attaches everyone else
  to the nearest visible manager, so a department chart is still a tree. A
  **station** filter keeps the managers who oversee that station - HQ records and
  holders of an `ORG_ALL_STATION_POSITIONS` title - above it, so
  `Retail Oil Business Operations Manager` stays on the chart (and in the CSV)
  instead of disappearing with the other head-office rows. The `People in chart`,
  `Managers`, `Top level` and `Levels` counters describe what is on screen.
* Supervisor loops (`A` reports to `B`, `B` reports to `A`) are cut and flagged
  with `⚠ cycle` instead of producing an infinite tree; a record that lists
  **itself** as supervisor shows `⚠ self`. The panel's **Supervisor loops**
  section names every affected record, its position / station, the value stored
  in its `Supervisor` cell, the peer it loops with (from `stats.cycleDetails`)
  and offers **Fix** (`updateStaff`) or **Open** to correct that field directly.
  Valid edges *into* a loop are kept, so only the people on the loop move to the
  top level.
* The page supports expand / collapse, zoom and **Fit**, search highlighting
  (matching branches are expanded automatically), a details panel with direct
  reports and branch size, print, and CSV export (`exportOrgChartCsv`,
  permission `exportCsv`).
* The staff form's **Supervisor** input suggests existing staff names through a
  `<datalist>`; free text is still accepted for managers outside the system.

### KPI evaluation sheet (dynamic, multi-template)

`New Evaluation` renders a complete KPI sheet: sections, metrics, indicators,
measurements, targets and target points. Each metric carries a `result` (free
text) and an `earning` percentage (0-200 %); the sheet computes
`earnedPoint = targetPoint × earning / 100`, subtotals it per section (Finance
33, Process 50, People 17 = 100 target points in the seeded template) and
derives the overall rating from `earnedPoint`. Indicator, measurement and
target travel with the computed metric (and with the saved `KPI Detail`
snapshot), so a saved evaluation and every Excel / PDF export print the same
descriptors as the screen; a snapshot saved before that was the case is
backfilled from its template by metric id when it is exported.

| Earned points | Rating |
| --- | --- |
| 110.01 and above | Outstanding |
| 106 - 110 | Best |
| 95 - 105.99 | Good |
| 80 - 94.99 | Improvement Required |
| below 80 | Below |

#### Automatic earning %

A metric can calculate its own percentage instead of asking the evaluator for
it. In **System Settings -> KPI Templates** every metric row has an
**Auto earning** cell with three controls:

| Control | Meaning |
| --- | --- |
| Formula | `÷ Target Pts` (default for new metrics) = `result ÷ Target Pts × 100`; `≥ target` = at least the numeric target earns 100 %; `≤ target` = at most the numeric target earns 100 %; `manual` = typed by the evaluator |
| Target value | The number a `≥`/`≤` metric is compared with (blank = manual). Disabled while the formula is `÷ Target Pts`, which uses the metric's own points instead |
| Unit | Optional label shown on the sheet (`%`, `L`, `mistakes / quarter`, ...) |

The formula, applied live in the form and again on the server:

```
points  (÷ Target Pts) : earning = result / targetPoint × 100
higher  (≥ target)     : earning = result / target × 100
lower   (≤ target)     : earning = result <= target ? 100 : target / result × 100
```

* `÷ Target Pts` needs no numeric target: the metric's **Target Pts** is the
  divisor, so a result of `18` on a 20-point metric earns `90 %` - and therefore
  18 of those 20 points. The sheet banner and the row hint spell the formula out
  (*Earning % = Result ÷ Target Pts × 100*), and the template editor refuses a
  `points` metric whose Target Pts is not above 0.
* The number is read out of the free-text result, so `52 %`, `1,200 L` and
  `<= 2 mistakes` all work; text without a number leaves the cell empty.
* Results are clamped to 0-200 % and rounded to two decimals.
* The Earning % box stays editable. Typing in it switches that row to **manual**
  (the badge flips from `auto` to `manual`); clicking the badge restores the
  calculation. On save, `auto` is sent per metric and `computeKpi_()` recomputes
  the percentage from the result, so a crafted request cannot fake the score.
* Metrics without a numeric target keep the old behaviour (typed percentage), and
  evaluations saved before this change keep their stored figures.

The shipped template scores all thirteen metrics with `÷ Target Pts` - each
metric's own points are the denominator and the section totals add up to 100
(*Sales Volume (L)* 13 pts, *Customer Service and Safety* 15 pts, ...). A
`≥ target` / `≤ target` metric is still available per row: type a numeric target
and pick the comparison, e.g. "≥ 55 % of plan" or "≤ 2 mistakes per quarter".

#### Excel / PDF documents

The evaluation sheet can be downloaded as a real **.xlsx** workbook or a
printable **PDF** (A4) from two places:

* **New / Edit Evaluation** - **Export Excel** / **Export PDF** in the modal
  export what is currently on screen, even before it is saved.
* **Performance** table - the `XLSX` / `PDF` buttons on each row export the saved
  evaluation.

Both formats are built by `Export.gs` from one document model, so the workbook
and the PDF always agree:

* the BVM Petroleum letterhead: every PDF opens with the mark at the left margin
  and the company (14 pt) / document title (12 pt) / Khmer heading (11 pt, Khmer
  OS Siemreap) centred beside it; the workbook puts the logo in the *same row* as
  the company line - picture in column A, name centred across B:H - with the same
  font sizes and a `Khmer OS Siemreap` font entry for the Khmer row,
* company, sheet title (English + Khmer) and template name,
* the employee block as a bordered grid with tinted, bold labels: employee facts
  on the left (name, ID, position, department, station, KPI sheet, location) and
  evaluation facts on the right (type, date, period, evaluator, reporting line,
  status) - cell styles `INFO_LABEL` / `INFO_VALUE` in the workbook, `table.info`
  in the PDF. In the PDF the labels print grey (`#5E726C`, bold) on their tinted
  cell, values print near-black, and the `Status` value takes the app's colour
  (amber while draft / submitted, brand green once final),
* target points, earned points, total score and the overall rating,
* every section with one column per descriptor - metric, indicator,
  measurement, target, target points - followed by result, earning % and
  points, plus section subtotals,
* notes (achievements, strengths, areas for improvement, development plan,
  overall comments) and signature lines.

Documents carry **no system metadata**. The old `Generated 2026-11-25 by
someone@company.com · template …` footer is gone from both formats, and the
signature block prints `Prepared by` without repeating the `(evaluator)` account
name - so a sheet can be printed, forwarded or filed without exposing who
exported it. (The evaluation's own *Evaluator* field stays in the employee block;
it is data the evaluator typed, not an account stamp.) Both formats are set in
**Roboto**, with Noto Sans Khmer / Khmer OS Battambang behind it so Khmer text
still renders, and fall back to Segoe UI / Arial where Roboto is not installed.

Report tables are exported as **data, not text**. `exportTableDocument` writes a
plain number as a real Excel number (`1,250` → `1250`), an ISO date as a real
date (`2024-02-29` → a date cell), and keeps everything else - employee codes
with leading zeros, phone numbers, `12/3`, an impossible `2025-02-30` - as text,
so nothing is mangled on the way out. The header row is frozen and turned into an
AutoFilter that stops at the last data row (the footer is not offered as a filter
value), rows are banded, and every column width is derived from its header and
the 90th percentile of its cells (`exportTableWidths_`), so a single long remark
cannot stretch one column off the page. The PDF of the same table reuses those
widths as a percentage `colgroup`, right-aligns numbers and dates, bands its rows
and prints the row count in the corner.

The workbook also carries `docProps/core.xml` and `docProps/app.xml`, so the
downloaded file shows its title, author and company in Excel, Drive and every
file-preview panel instead of "workbook.xlsx".

The workbook is a minimal SpreadsheetML package (inline strings, brand colours,
borders, merged headers, an anchored letterhead logo, typed report cells,
fixed / content-aware column widths, print setup, frozen header, AutoFilter,
document properties) zipped with
`Utilities.zip`, so the export needs **no extra OAuth scope, no Drive API and no
temporary file**. The PDF is rendered from inline-CSS A4 HTML through
`HtmlService ... getAs(PDF)`. Both are returned to the browser as base64 inside a
JSON **string** envelope - the same transport trick the KPI reads use, so a large
file cannot come back as "Bad response".

The section table reads like a data table in both formats. `Metric`, `Indicator`,
`Measurement` and `Target` share one identical width (`EXPORT_WIDTHS` in the
workbook, a 17 % `colgroup` in the PDF), and the four figure columns are **equal**
- 10 characters in the workbook, 8 % in the PDF, sized for the widest value in the
sheet (`Earning %` prints `100.00`) - so the figures read as one even column of
numbers and never run into the next header. The descriptors are
**left** aligned (cell style `METRIC`, `table.t td`), the figures **right**
(styles `NUMBER_R` / `HEAD_R`, `th.n` / `td.n` in the PDF); the header row follows
the same rule (`HEAD_L` / `HEAD_R`) and is allowed to wrap (`Earning %` on two
lines) while number cells stay on one line - a free-text `Result` (`1 complaint`)
wraps instead of overflowing. The section-total row keeps its label on the left and its points on the right. Report
tables (`exportTableDocument`) keep their text left aligned and right-align only
numbers and dates (cell styles `ROW_NUMBER` / `ROW_DATE` in the workbook, `td.n`
in the PDF). The evaluation id is **not** printed in either document (it still
goes to the audit log), so a sheet can be shared without exposing internal record
keys.

The print setup is part of the document, not something to fix after downloading.
Both files are A4 portrait: the workbook is scaled to the page width
(`fitToWidth`), centered horizontally, printed without gridlines and with a footer
that carries the file name, `Page n of m` and the print date; the PDF uses an
11 mm / 10 mm page box with a slightly deeper bottom margin. A table header is
never stranded at the bottom of a page and a table is never cut in half:

* a **report table** has exactly one header row, so it is repeated on every
  printed page - `_xlnm.Print_Titles` in the workbook, `thead` marked
  `display:table-header-group` in the PDF;
* a **KPI sheet** has one header row per section, which Excel cannot rotate per
  page, so `exportPageBreaks_()` paginates instead: a section that would not fit
  in the space left starts a new page, header first. In the PDF a section may
  flow over a page boundary, because there the header repeats on the next page;
* no row is ever split: every workbook row is written with an estimated height
  (`exportRowHeight_()`, 16.5 pt per wrapped line, never under 20 pt), and the
  PDF keeps rows, notes, the summary and the signature block unsplit
  (`page-break-inside:avoid`).

The **Reports** page adds **Export Excel** and **Export PDF** next to *Export
CSV*: they export whatever table is currently rendered (any report type,
including Vacancy & Recruitment), skipping the photo and action columns. Cells
are read with their block structure intact (the vacancy pipeline's
"3 Apps / 1 Short / 0 Int / 0 Hired" exports as `3 Apps 1 Short 0 Int 0 Hired`,
not `3Apps1Short0Int0Hired`), an action column is skipped by its CSS class as
well as by its header text, and every export is recorded in the audit log with
its row and column count.

#### Brand mark

`Logo.gs` is the single source of the BVM Petroleum droplet: gold `#F2A73B`
outer shell, gold inner drop, teal `#009C94` wordmark.

* The live app draws it as **inline SVG** injected through force-printing
  scriptlets: `logoLockupSvg_()` on the boot screen and in the sidebar brand
  block, `logoMarkDataUri_()` for the favicon and `logoMarkSvg_()` in
  `<template id="tplLogoMark">`, which the KPI sheet banner clones.
* PDF documents get the same artwork as a **base64 PNG**
  (`logoDropPngUri_()`), because Google's HTML to PDF converter silently drops
  inline SVG - `logoLetterheadHtml_()` in `Export.gs` prints it with the
  wordmark and a gold rule at the top of the evaluation and report PDFs.
  `exportLogo_()` decodes that same data URI into `xl/media/image1.png` and
  `exportDrawingXml_()` anchors it in the first row of the workbook, so the
  spreadsheet starts with the same logo as the printout.
* One droplet, one colour pair, one lockup: changing `LOGO_GOLD` / `LOGO_TEAL`
  or `logoDropPaths_()` updates every screen and every exported PDF.

#### Company logo (add / update / reset)

HR can replace the built-in mark without touching code: **System Settings ->
Company Logo** (`Branding.gs`).

* **Add / Update** - pick a PNG, JPEG or WEBP (max 8 MB). The browser paints it
  on a canvas (trimmed to 1200 px, re-encoded as PNG so transparency survives),
  records the pixel size and posts a data URL to `saveBrandLogo()`. The server
  checks the type, the magic bytes and the 2 MB limit, stores the bytes as a
  file in the **`HR Brand`** Drive folder and writes only the metadata (file id,
  mime, size, author, timestamp) into the `Config` sheet under `BRAND_LOGO`, then
  logs an audit row. The previous file goes to the Drive trash.
* **Reset** - the "Use Built-in Logo" button was removed from the settings card
  (exported documents always print the built-in mark, so only the upload remains
  there). `resetBrandLogo()` still exists server-side: run it from the Apps Script
  editor to trash the file and clear the `Config` key, and the app falls back to
  the built-in BVM Petroleum mark.
* **Where it shows up** - `getBrandLogo()` returns the image as a data URI, so
  the sidebar lockup and the KPI sheet banner repaint immediately
  (`applyBrandLogo()` keeps it in `sessionStorage` for the rest of the session).
  `logoLetterheadHtml_()` calls `brandLogoForDocuments_()`, which prints the
  uploaded logo on every exported document
  (`BRAND_LOGO_DOCUMENTS_USE_UPLOAD = true` in `Config.gs`) - so the sidebar, tab
  icon, KPI banner and the Excel / PDF letterhead all show the same mark. The
  upload keeps its own aspect ratio (clamped to 240 px wide) and hides the
  built-in "bvmpetroleum" wordmark, because an uploaded logo already carries the
  company name; set that flag to `false` to print the built-in artwork instead.
* **Why no SVG** - Google's HTML to PDF converter drops vector images, so an SVG
  letterhead would print empty; the formats are limited to PNG / JPEG / WEBP
  for the same reason. The settings card explains this to the user.
* If the Drive file is deleted by hand, `getBrandLogo()` heals the `Config` row
  and every surface quietly falls back to the built-in mark.

#### Browser tab icon (favicon)

The tab icon can be changed on its own: **System Settings -> Browser Tab Icon**
(`Favicon.gs`), so HR does not have to replace the company logo - and with it
the PDF letterhead - just to change what the browser shows.

* **Add / Update** - pick a PNG, SVG, ICO, JPEG or WEBP (max 1 MB). The browser
  centres a raster upload on a transparent 64 px square and re-encodes it as
  PNG so a wide logo is not squashed in the tab; `.ico` and `.svg` are posted
  untouched (the browser paints them natively and a canvas cannot reproduce
  every ICO variant). Windows / Chrome often report an empty MIME for those two
  extensions, so `prepareFaviconFile()` writes the data URL type explicitly. The
  server checks the type, the magic bytes and the 256 KB limit, stores the bytes
  in the `HR Brand` Drive folder, writes only the metadata into the `Config`
  sheet under `FAVICON` and logs an audit row. The previous file goes to the
  Drive trash.
* **Reset** - "Use Built-in Icon" (`resetFavicon()`) trashes the file, clears the
  `Config` key and repaints the tab with the BVM Petroleum droplet, without a
  page reload.
* **Where it shows up** - `faviconLinkTag_()` prints the saved icon as a data
  URI into the `<head>` of `Index.html`, so the tab is right **before** any
  script runs and no extra request is made. `loadFavicon()` then re-reads it once
  after sign-in to heal a stale hint or a Drive file deleted by hand.
* **Never the company logo** - an uploaded lockup is wide, so at 16 px it turns
  into an unreadable smear; the tab therefore uses *uploaded favicon -> built-in
  droplet* only. The settings card renders the icon at the real 16 px / 32 px
  tab sizes and warns when an upload is wider than 1.6:1.
* **Repaint** - `refreshFavicon()` removes every `<link rel~="icon">` and appends
  one fresh link, because Chromium keeps showing the old icon when an existing
  link only changes its `href`. `applyFavicon()` / `loadFavicon()` keep
  `state.favicon` and the link in step on upload, reset and boot.
* The `data-custom` / `data-builtin` attributes on that link tell the client
  whether the printed icon is the upload and carry the droplet data URI used by
  "Use Built-in Icon".
* A missing Drive file heals the `Config` row the same way the company logo
  does: `getFavicon()` reports "no upload" and the tab falls back silently.

#### Launcher page (iframe embedding)

In production the web app is not opened directly: a static page (GitHub Pages)
embeds `script.google.com/macros/s/<deployment>/exec` in a full-screen
`<iframe>`. **A browser tab takes its icon from the top document**, so an icon
set inside the iframe is ignored - that is why the tab kept showing the wide
lockup PNG from the launcher page no matter what HR uploaded.

`refreshFavicon()` therefore posts the current icon to the parent:
`window.top.postMessage({type: 'hr-favicon', href, mimeType}, '*')`, fired on
boot (before sign-in), after an upload and after a reset. The launcher listens
and repaints its own `<link rel="icon">`. A ready-to-paste listener lives in
[`docs/launcher-favicon-bridge.html`](docs/launcher-favicon-bridge.html); it also
caches the last icon in `localStorage` so a reload shows the right tab icon
immediately instead of the fallback. `docs/` is not pushed to Apps Script.

Templates are stored one per row in the `KPI Templates` sheet (`Sections` and
`Ratings` hold JSON), so the number of sections and metrics is free-form -
nothing about the sheet shape is hard-coded any more.

* **Editing** - **System Settings -> KPI Templates**: pick a template on the
  left, edit it on the right. Add / remove / reorder sections and metrics, edit
  the rating bands, then **Save Template**. The running total shows the target
  points (100 is the expected par score because rating bands are matched
  against earned points). **New**, **Duplicate**, **Set Default** and
  **Delete** manage the library; the last remaining template cannot be deleted,
  and every save validates sections, metric ids and rating bands server-side.
  An "Advanced" panel still exposes the raw JSON for import / export.
* **Which template a staff member gets** - a template can be scoped with
  `Department`, `Position` and/or `Employment Type` (blank = any). It only
  applies when every filled field matches the staff record, so a cashier never
  inherits the station manager sheet. The most specific match wins (department
  4 points, position 2, employment type 1); ties go to the default template.
  The evaluation form shows the chosen template plus the match reason and lets
  the evaluator switch templates - the same resolution runs again on save.
* **What is stored** - `KPI Template ID`, `KPI Target Points`,
  `KPI Earned Points`, `KPI Rating` and a full snapshot in `KPI Detail`
  (`templateName`, `matchedBy`, `ratings`, and every section/metric with
  `result`, `earning`, `targetPoint`, `earnedPoint`). `Total Score` = earned
  points and `Performance Grade` = rating label, so the dashboard, profile
  cards and reports keep working unchanged, and old evaluations stay readable
  after a template is edited or deleted.

Editing a template never rewrites existing evaluations and never needs a
redeploy. Evaluations created before the KPI sheet are still editable: saving
them keeps using the legacy weighted path unless a KPI payload is sent.

Generated files live in Drive: photos in `HR Staff Photos` (JPEG/PNG/WebP,
4 MB max) and CVs in `HR Staff CVs` (PDF/DOC/DOCX, 5 MB max); the sheets store
the Drive URLs.

Row addressing: `readAllRows_()` adds a non-persisted `__row` index to every
record so `updateRowByIndex_()` can write back without scanning for a key
column.

---

## 7. Module map

Server modules (`src/*.gs`) share one global scope, exactly like the original
single-file script:

| File | Responsibility |
| --- | --- |
| `Code.gs` | `doGet`, `include` | Web app entry point + template inclusion |
| `Config.gs` | no functions - constants only: `SHEETS`, `HEADERS`, `ROLES`, vacancy/applicant enums, `DEFAULT_WEIGHTS`, `DEFAULT_THRESHOLDS`, `DEFAULT_ALERT_DAYS`, `DEFAULT_KPI_TEMPLATE`, `DEFAULT_KPI_RATINGS`, upload limits, cache/page-size tuning |
| `Perf.gs` | `perfDropReadCaches_`, `perfForgetSheet_`, `dataVersion_`, `bumpDataVersion_`, `perfHash_`, `dataCacheKey_`, `cacheJsonGet_`, `cacheJsonPut_`, `cacheTextGet_`, `cacheTextPut_`, `cacheRemove_`, `propsGetJson_`, `propsSetJson_`, `perfLog_`, `withDataLock_` | Execution-scoped memo store (`PERF_EXEC_`), `DATA_VERSION` stamping, 90 KB chunked CacheService payloads, 8 KB Script-Property JSON, `LockService` write serialisation, optional `PERF_DEBUG=1` timing |
| `Database.gs` | `getSpreadsheet`, `getSheet`, `sheetHeader_`, `getColumnMapping`, `readSheetBlock_`, `getColumnValues_`, `readAllRows_`, `readRowAsObject_`, `findRowNumberByKey_`, `findRowByPrimaryKey_`, `isVolatileSheet_`, `writeRow_`, `updateRowByIndex_`, `perfAfterWrite_`, `formatHeaderRow_`, `initializeDatabase`, `seedConfig_`, `ensureUserColumns_` | Memoised spreadsheet/sheet/header access, one `getValues()` per sheet, TextFinder row lookups, lock-protected writes, cache invalidation, automatic directory-index sync |
| `StaffIndex.gs` | `packStaffRow_`, `staffPackParts_`, `staffPackToRow_`, `staffSheetSignature_`, `staffIndexEnsure_`, `rebuildStaffIndex_`, `staffIndexInsert_`, `staffIndexApplyStaffWrite_`, `staffIndexPacks_`, `validatePageQuery_`, `getStaffPage`, `getStaffPageJson`, `getStaffFacets`, `getStaffOptions`, `getBootstrap`, `getBootstrapJson`, `staffIndexStatus_`, `rebuildStaffIndex` | The packed `Staff Directory Index`, validated server-side paging (50/100/200) / search / sort / date range, station-scoped facets, compact picker lists, and the one-call shell bootstrap |
| `Benchmark.gs` | `benchmarkApplication` | Editor-only real on-sheet benchmark (paged reads vs. legacy full read, cold/warm dashboard, bootstrap, profile) logged to Executions |
| `Auth.gs` | `getEffectiveUserEmail_`, `authResetUserCache_`, `getUserRecord_`, `getUserRows_`, `getCurrentUserPermissions`, `permissionsForRole_`, `assertPermission_`, `logAudit_` | Identity, role/permission matrix, audit trail. UserRoles is read once per execution and cached as a `Map` |
| `Utils.gs` | `dateStr_`, `computeLOS_` | Date normalisation (`yyyy-MM-dd`) and length of service |
| `Setup.gs` | `getOrCreateHrSpreadsheet_`, `setup`, `getWebAppUrl_`, `onOpen` | First-run bootstrap, spreadsheet binding, optional `HR` menu |
| `Dashboard.gs` | `getDashboardData`, `getAlertDays_`, `dashboardAddDays_`, `dashboardYearsSince_`, `dashboardInWindow_`, `dashboardPerfByStaff_`, `dashboardEduStats_`, `dashboardAnalyticsCompute_` | Single-pass dashboard counters/charts from the packed index, four Performance columns and three Education columns, cached per data version |
| `Staff.gs` | `getAllStaff`, `mapStaffRow_`, `getStaffById`, `validateStaffInput_`, `createStaff`, `updateStaff` | Staff master profile list/read/create/update. `validateStaffInput_` enforces required fields, lengths, enums, dates and email server-side |
| `OrgChart.gs` | `getOrgChart`, `getOrgChartJson`, `exportOrgChartCsv`, `saveOrgChartLink`, `clearOrgChartLink`, `orgChartData_`, `orgRecord_`, `orgIndexRecords_`, `orgResolveManagerIds_`, `orgFindSupervisor_`, `orgFindPositionManager_`, `orgPickPositionTitle_`, `orgPickHqTitle_`, `orgPickPositionCandidate_`, `orgPickAmong_`, `orgNarrowByShiftDepartment_`, `orgFindSimilarPosition_`, `orgSimilarPositionCandidates_`, `orgTitlesSimilar_`, `orgAddHqManagers_`, `orgLinkTarget_`, `orgHqStations_`, `orgAllStationPositions_`, `orgIsHqStation_`, `orgPositionOverseesAll_`, `orgListConfig_`, `orgCleanList_`, `orgExplainUnmatched_`, `orgSupervisorExists_`, `orgSuggestStaff_`, `orgUnmatchedDetails_`, `orgSubstantiveLabel_`, `ORG_TITLE_GUARD_TOKENS_`, `orgNorm_`, `orgNormLabel_`, `orgLabelKeys_`, `orgLabelTokens_`, `orgCleanSupervisor_`, `orgSame_`, `orgUnique_`, `orgNameCompare_`, `orgSupervisorMap_` | Organizational chart derived from the `Supervisor` column: supervisor resolution (ID / code / exact name / position title / unique prefix / similar title), position-title aliases (Acting/Interim in both directions, trailing numbers, qualifiers, word order), one extra-or-missing-word tolerance with a rank-word guard, same-station + shift/department disambiguation, manual label-to-staff links in `Config`, filtered-level collapsing, cycle breaking, visible-node statistics, unmatched-supervisor reporting with reason (`ambiguous` / `outOfScope` / `unknown`), affected rows and likely-match suggestions, head-office (`QH`) managers charted above every station they oversee (also for station-scoped users) with configured all-station titles resolving to HQ holders first, and CSV export. `getOrgChartJson` is the JSON-text twin used by the client |
| `Education.gs` | `getEducationRecords`, `saveEducationRecord`, `deleteEducationRecord` | Education and qualification records |
| `Career.gs` | `getCareerHistory`, `saveCareerHistory`, `deleteCareerRecord` | Promotions, transfers, career goals |
| `Training.gs` | `getTrainingRecords`, `saveTrainingRecord`, `deleteTrainingRecord` | Training courses and certifications |
| `Performance.gs` | `getPerformanceEvaluations`, `parseKpiDetail_`, `savePerformanceEvaluation`, `deleteEvaluation` | Evaluations: KPI sheet totals, legacy weighted total, grade lookup |
| `Kpi.gs` | `getKpiTemplates`, `getKpiTemplate`, `getKpiTemplateForStaff`, `getKpiTemplatesJson`, `getKpiTemplateJson`, `getKpiTemplateForStaffJson`, `saveKpiTemplate`, `duplicateKpiTemplate`, `deleteKpiTemplate`, `setDefaultKpiTemplate`, `seedKpiTemplates_`, `resolveKpiTemplateFor_`, `scopeMatchScore_`, `normalizeKpiTemplate_`, `sanitizeKpiTemplate_`, `computeKpi_`, `ratingForKpiPoints_`, `kpiParseNumber_`, `kpiEarningFromResult_`, `roundKpi_` | Dynamic KPI template library, scope resolution, automatic earning % (`targetPoint` / `targetValue` + `direction`: `points`, `higher`, `lower`, `manual`), point calculation and rating bands. The `...Json` twins return JSON **text** so a dropped object payload cannot break the evaluation form |
| `Logo.gs` | `LOGO_GOLD`, `LOGO_TEAL`, `LOGO_FONT`, `logoDropPaths_`, `logoMarkSvg_`, `logoLockupSvg_`, `logoMarkDataUri_`, `logoDropPngUri_` | BVM Petroleum brand mark: the droplet as inline SVG for the web app (favicon, boot screen, sidebar, KPI banner) and as a base64 PNG for the PDF letterhead, because the PDF renderer drops inline SVG |
| `Branding.gs` | `getBrandLogo`, `saveBrandLogo`, `resetBrandLogo`, `brandLogoForDocuments_`, `brandLogoRecord_`, `brandLogoPayload_`, `brandLogoDataUri_`, `brandLogoSignatureOk_`, `getOrCreateBrandFolder_` | Company logo add / update / reset: bytes live in the `HR Brand` Drive folder, metadata in the `Config` sheet (`BRAND_LOGO`, cached for 5 min), permission `manageSettings`, audited. Feeds the sidebar / KPI banner and, through `brandLogoForDocuments_`, the export letterhead (`BRAND_LOGO_DOCUMENTS_USE_UPLOAD`) |
| `Favicon.gs` | `getFavicon`, `saveFavicon`, `resetFavicon`, `faviconLinkTag_`, `faviconRecord_`, `faviconDataUri_`, `faviconDataUriCached_`, `faviconPayload_`, `faviconEmpty_`, `faviconMime_`, `faviconLabel_`, `faviconSignatureOk_`, `faviconDimension_`, `faviconExtension_`, `faviconTrash_`, `faviconCacheClear_` | Browser tab icon add / update / reset, independent of the company logo: PNG / SVG / ICO / JPEG / WEBP bytes live in the `HR Brand` Drive folder, metadata in the `Config` sheet (`FAVICON`, cached for 5 min), permission `manageSettings`, audited. `faviconLinkTag_()` prints the saved icon into the `<head>` of `Index.html` (with `data-custom` / `data-builtin` hints the client uses to keep the tab and the "Use Built-in Icon" button in step); the tab never falls back to the (wide) company logo |
| `Export.gs` | `exportKpiEvaluation`, `kpiExportModel_`, `kpiExportPlan_`, `logoLetterheadHtml_`, `kpiLetterheadHtml_`, `buildKpiExportHtml_`, `kpiXlsxBlob_`, `exportXlsx_`, `exportSheetXml_`, `exportRowCell_`, `exportNumeric_`, `exportDateSerial_`, `exportPageBreaks_`, `exportPrintTitleRow_`, `exportStylesXml_`, `exportLogo_`, `exportLogoRowIndex_`, `exportDrawingXml_`, `exportDrawingRelsXml_`, `exportSheetRelsXml_`, `exportCoreXml_`, `exportAppXml_`, `exportPdf_`, `exportTableDocument`, `exportTableWidths_`, `buildTableExportHtml_`, `exportStaffList`, `getStaffMasterReport`, `staffExportFilters_`, `staffExportRows_`, `staffExportMatches_`, `staffExportCell_`, `staffExportStamp_`, `staffExportCsvFile_`, `staffExportSubtitle_` | Excel (.xlsx), CSV and PDF documents: one document model feeds a hand-built SpreadsheetML package and an A4 HTML/PDF render (branded letterhead with an anchored logo picture, Roboto, A4 print setup, repeated headers, no split rows, bordered info grid, typed report cells, left/right KPI columns, frozen header + AutoFilter, banded rows, document properties), returned as base64 in a JSON string envelope. `exportStaffList` adds the 18-column staff master export (station scope + Directory filters, inactive records, Yes/No Active, BOM CSV); `getStaffMasterReport` is its on-screen Reports twin |
| `Settings.gs` | `getAppSettings_`, `configMap_`, `getConfigValue_`, `upsertConfigValue_`, `getApplicationSettings`, `saveApplicationSettings` | Weights, thresholds and alert windows; the Config sheet is parsed once per execution |
| `Reports.gs` | `reportRows_`, `getReports`, `exportStaffCsv`, `getReportRemark`, `saveReportRemark`, `csvEscape_`, `scopeKey_` | Report data from the packed index with station/status/shift/position/date filters, 10 sort columns and grouped summaries (station, status, shift, position, education, grade). `getReports(filters)` caps the screen at `REPORT_MAX_ROWS`; `getReports(filters, {all: true})` feeds Excel/PDF up to `REPORT_EXPORT_MAX_ROWS`; CSV is uncapped |
| `Recruitment.gs` | `listVacancies`, `saveVacancy`, `deleteVacancy`, `listApplicants`, `saveApplicant`, `deleteApplicant`, `uploadApplicantCv`, `getApplicantCvUrl`, `deleteApplicantCv`, `getOrCreateCvFolder_` | Vacancies, applicant pipeline, CV files |
| `Users.gs` | `listUsers`, `saveUser` | `UserRoles` maintenance |
| `Media.gs` | `uploadProfilePhoto`, `getProfilePhotoData`, `getProfilePhotos`, `getReportPhotosBatch`, `getOrCreatePhotoFolder_` | Profile photos in the `HR Staff Photos` Drive folder; Drive reads cached six hours, one batch call per screenful of cards |
| `Maintenance.gs` | `runDatabaseHealthCheck`, `clearApplicationCache` | Database/index integrity check and cache-version reset (Settings → Clear Cache) |

Conventions: names ending in `_` are private helpers (never called from the
browser); every public function is a thin `try/catch` wrapper that returns the
`{ ok, data }` / `{ ok, error }` envelope. Staff records are **deactivated**
(`Active = FALSE`) rather than deleted - there is no `deleteStaff` endpoint even
though the `deleteStaff` permission exists for future use.

Client side (`src/*.html`):

| File | Responsibility |
| --- | --- |
| `Index.html` | App shell, navigation, every page template and modal |
| `Styles.html` | Single `<style>` block (layout, components, print styles) |
| `JavaScript.html` | All client logic: router, `callServer()`, forms, Chart.js charts, CSV/print export |

Adding a server function therefore means: implement it in the matching module,
return `{ ok: true, data }` / `{ ok: false, error }`, call
`assertPermission_()` first, expose it in `JavaScript.html` through
`callServer('<functionName>', ...)`, and add that exact name to `PUBLIC_API_`
in `Api.gs`. The gateway rejects anything outside that allow-list with
`Unknown endpoint`. `npm run verify` fails when a client target does not exist
or is not allow-listed.

---

## 8. Verifying the project offline

```powershell
npm run verify
# or without npm
powershell -NoProfile -ExecutionPolicy Bypass -File tools\Verify-Project.ps1
```

`tools/Verify-Project.ps1` needs nothing but PowerShell 5.1 and exits with
code `1` on failure, so it can gate a commit or CI step. It checks:

1. `src/appsscript.json` parses, uses `runtimeVersion: "V8"`, declares
   `timeZone`, `oauthScopes` and a `webapp` block.
2. `.clasp.json` points `rootDir` at `src` and reports a placeholder
   `scriptId` as a warning (not an error).
3. No function or top-level `const`/`let`/`var` is declared twice across all
   `.gs` files (the Apps Script runtime rejects duplicated global names).
4. Braces balance per file and no `<?` template syntax leaks into `.gs`.
5. Every `include('Name')` in the HTML templates resolves to `src/Name.html`,
   and `Index.html` still includes `Styles` + `JavaScript`.
6. Every `callServer('functionName', ...)` in `JavaScript.html` matches a
   function that exists in a `.gs` file.
7. Every client endpoint - including the dynamic `fn` dispatch used by profile
   tabs and deletes - is in `Api.gs`'s `PUBLIC_API_` allow-list, and every
   allow-listed name exists in a `.gs` file.

### Performance tests (no Google account required)

`tools/Perf-Test.js` concatenates the real server modules into one Node VM
script (the same single global scope Apps Script uses) and mocks
`SpreadsheetApp`, `CacheService` (100 KB per value), `PropertiesService`,
`TextFinder`, `Session` and `Utilities`. It exercises the packed directory
index, server-side paging/search/sort/facets, the TextFinder row lookup,
chunked caching, the dashboard aggregation and index maintenance on write.

```powershell
npm run test:perf
# or
node tools\Perf-Test.js
```

### Org Chart matcher tests (no Google account required)

`tools/OrgChart.Tests.js` loads the real `src/OrgChart.gs` into a Node VM and
drives `orgResolveManagerIds_` / `orgChartData_` with fake staff rows. It covers
the lookup tiers, Acting / Interim aliases in both directions, the one-word
title tolerance and its rank-word guard, station / shift / department
narrowing, the ambiguous / out-of-scope / unknown diagnostics, the affected-row
list, the likely-match suggestions, and the head-office rules (QH managers above
a station-scoped chart, all-station titles resolving to HQ holders first).

```powershell
npm run test:orgchart
# or
node tools\OrgChart.Tests.js
```

### Staff export tests (no Google account required)

`tools/StaffExport.Tests.js` loads `Config.gs`, `Utils.gs`, `StaffIndex.gs`,
`Reports.gs` and `Export.gs` into a Node VM and drives `exportStaffList` with
fake staff rows. It covers the 18 requested columns and their order, date /
timestamp / Active formatting, station scope, the Directory filters and
hire-date range, sorting, CSV (BOM, quoting, file name), the Excel plan (frozen
header, AutoFilter, column widths), the PDF letterhead HTML, the format
fallback, the Reports-page list (`getStaffMasterReport`, its `viewReports`
permission and `REPORT_MAX_ROWS` cap), permission denial and the empty-result
error.

```powershell
npm run test:staffexport
# or
node tools\StaffExport.Tests.js
```

`npm run test` runs all three suites; `npm run deploy:auto:tests` runs them
before pushing.

Last run on this repository:

```
27 server files, 316 functions, 101 global constants.
67 distinct server calls, 0 missing.
71 allow-listed endpoints, 0 client endpoint(s) not allow-listed.
Verification PASSED - project structure is consistent.

42 test(s), 0 failed.
Perf-Test PASSED - directory paging, cache, dashboard and index sync behave as designed.

40 test(s), 0 failed.
OrgChart-Tests PASSED - supervisor tiers, title aliases and diagnostics behave as designed.

15 test(s), 0 failed.
StaffExport-Tests PASSED - columns, filters, sorting and file formats behave as designed.
```

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Project file already exists.` from `clasp create` / `clasp clone` | `.clasp.json` is present | Paste the Script ID into it and `npm run push`, or clone into an empty folder first |
| `User has not enabled the Apps Script API` | API toggle off | Enable it at <https://script.google.com/home/usersettings>, then `npx clasp login` again |
| `Script function not found: doGet` | `Code.gs` not pushed, or `doGet` renamed | `npm run status` to list pushed files, then `npm run push` |
| Blank page, spinner never stops | Template error or a client exception | Open the browser console; check **Executions** in the editor / `npm run logs` |
| `Identifier 'SHEETS' has already been declared` | Old monolithic `Code.gs` still in the project | Delete the old server file in the editor, push again |
| `include is not defined` / `include is not a function` | `include()` in `Code.gs` missing, or the HTML file was created as a script file | Keep `include` in `Code.gs`; HTML files must be **HTML** type (`.html`) |
| Everyone sees "Your account is not authorized" | Email missing from `UserRoles`, or web app access is *Only myself* | Add the email in **User Management**; set deployment access to *Anyone* |
| `You do not have permission to call SpreadsheetApp.openById` | Script not authorized yet, or a new scope was added | Run `setup()` from the editor and approve the consent screen, then re-deploy |
| Photos / CVs fail to upload | File type or size limit, or Drive consent missing | JPEG/PNG/WebP <= 4 MB, PDF/DOC/DOCX <= 5 MB; re-authorize Drive |
| `Manifest file has been updated. Do you want to push and overwrite?` | First push or edited manifest | Answer **Y**, or use `npm run push:force` |
| `Could not load the KPI template: Bad response` | The sandboxed `google.script.run` object channel dropped the nested KPI payload, so the success handler received `null` | Fixed in v17: the KPI reads go through the `...Json` twins (JSON text), and the form falls back to the default template if scope resolution still fails. Any future failure names the function and the type it received |
| Earning % stays empty while typing a result | The metric has no numeric target (or no Target Pts for the `÷ Target Pts` formula), or it was switched to `manual` | Set **Target value** + **Formula** for that metric in *System Settings -> KPI Templates*, or give it Target Pts above 0 and pick `÷ Target Pts`; click the `manual` badge on the row to go back to `auto` |
| `Could not export Excel: ...` | The export runs as the deploying account; a very large evaluation can exceed the response size | Export the PDF instead, or narrow the report before exporting; the message names the failing stage |
| Excel opens with a repair prompt | A hand-edited template carries characters Excel rejects | Re-save the template from the editor (values are validated and sanitised on save), then export again |
| `clasp push` pushes no files | `.claspignore` matched everything | Delete `.claspignore`, or keep the `!**/*.gs` / `!**/*.html` negations after `**/**` |
| `clasp` refuses to start (`Unsupported Node version`) | Node older than 20 | Install Node.js 20 or 22 LTS |
| `npm.ps1 cannot be loaded because running scripts is disabled` | Execution policy blocks the `.ps1` shims | Use `npm.cmd` / `npx.cmd`, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `'"node"' is not recognized` right after installing Node | `PATH` not refreshed in the already-open terminal | Open a new terminal, or prepend `%LOCALAPPDATA%\node` to `PATH` |
| `unknown option '--status'` from `clasp login` | clasp 3.x dropped `--status` | Check `%USERPROFILE%\.clasprc.json` instead; rerun `clasp login` to re-authenticate |
| `Exceeded maximum execution time` | Very large sheets / whole-sheet reads | Filter or paginate in the module; Apps Script caps runs at 6 minutes. The directory, reports and dashboard are already paged/aggregated |
| Dashboard numbers stale | Cached for 5 minutes per filter | Wait for the TTL or save any staff record (a write bumps `DATA_VERSION` and invalidates it) |
| Directory shows an old name after editing the sheet by hand | Existing cells were changed outside the app, which cannot be detected by the cheap row/column signature | **System Settings -> Rebuild Directory Index**, or run `rebuildStaffIndex()` from the editor |
| Directory rebuilds on the first request after a manual row/column change | The signature check detected the change | Expected; the rebuild is a one-off and the next requests are fast |
| `Some analytics were skipped` on the dashboard | A source sheet has more than `DASHBOARD_MAX_SCAN_ROWS` (300,000) rows | Archive old evaluations, or raise the constant (watch the 6-minute execution limit) |
| A staff dropdown says `Showing the first N of M staff` | `getStaffOptions` caps the picker list (`STAFF_OPTIONS_MAX`) | Pick a station first, or type in the search box |
| `/exec` redirects to `accounts.google.com` even though the deployment says `ANYONE` | Apps Script's `ANYONE` means "anyone **with a Google account**"; `clasp update-deployment` only changes the version, not the access mode | Keep `ANYONE` (users sign in with Google, then the app password), or set truly anonymous access: `node tools\WebApp-Access.js set <deploymentId> <version> ANYONE_ANONYMOUS USER_DEPLOYING "desc"` |
| A redeploy kept the old access setting | clasp's deployment update sends only `versionNumber`/`description` | Inspect with `node tools\WebApp-Access.js inspect <deploymentId>`; set the entry point explicitly with the same helper |
| `The database is busy … try again` | `LockService` serialises writes and another save was in progress | Retry once; the message is intentional, not a failure |
| The report shows only the first 2,000 rows | `REPORT_MAX_ROWS` protects the browser | Export CSV (uncapped) or Excel/PDF (up to 20,000); the note on the report says so |
| Excel/PDF export is limited to 20,000 rows | `REPORT_EXPORT_MAX_ROWS` keeps the document build inside the execution limit | Use Export CSV for the complete set |
| Dashboard shows `Loading dashboard…` for a moment | Progressive loading: the shell paints before the analytics | Wait for the cached/first calculation; subsequent visits are instant |
| Directory shows stale entries after a bulk import | The index signature only catches row/column changes | **System Settings → Clear Cache**, then **Rebuild Directory Index** |
| `Unknown endpoint: getSomething` | The function exists in a `.gs` file but its exact name is missing from `PUBLIC_API_` in `Api.gs`; the gateway rejects it before dispatch | Add the name to `PUBLIC_API_`, run `npm run verify` (it now checks the allow-list), then deploy |

---

## 10. Security notes

* The spreadsheet is never shared with end users: they reach data only through
  the web app, and every endpoint re-checks permissions server-side.
* The deployment runs with **the deploying account's** authority
  (`executeAs: USER_DEPLOYING`), so `Auth.gs` is the only thing standing
  between a signed-in Google user and the database - keep `UserRoles` short
  and review `AuditLog`.
* Sensitive fields are gated by the `viewSensitive` permission instead of being
  hidden only in the UI.
* No credentials live in the code: the spreadsheets/folders are located through
  the `SPREADSHEET_ID` script property plus the runtime identity.
* `.clasprc.json` (clasp credentials) and `node_modules/` are ignored by
  `.gitignore` - never commit them.
* Revoking the deploying account's access immediately disables the web app,
  which is the emergency stop.

---

## 11. Refactor notes

This repository was produced from a single-file project (`code.gs` + one HTML
file set) with a mechanical, behaviour-preserving split:

* `code.gs` was cut into contiguous line ranges - **no code was rewritten**,
  only re-homed. Each module keeps a short header comment describing it.
* `index.html` / `styles.html` / `javascript.html` were only renamed to
  `Index.html` / `Styles.html` / `JavaScript.html` so the `include()` calls in
  `Index.html` keep working (Apps Script file lookups are case-sensitive).
* The split was validated by comparing the multiset of non-empty lines and the
  set of function names against the original file: 64/64 functions and every
  code line were preserved; only one decorative `/* ----- section ----- */`
  banner comment was dropped because the section became three modules.
* `appsscript.json`, `Setup.gs`, `tools/Verify-Project.ps1`, `package.json` and
  this README are new.
* The untouched pre-refactor file lives in `backup/code.gs.original` (outside
  `src/`, so clasp never uploads it) for diffing or rollback.

---

## 12. Performance architecture (10K-50K records)

Google Sheets is not a database: there is no index, no query planner and no
server-side filter. Every optimisation below comes from three rules:

1. **Touch the spreadsheet as few times as possible per request.**
2. **Never move a whole sheet to the browser.**
3. **Keep small, reused results in cache between requests.**

### What changed

| Path | Before | After |
| --- | --- | --- |
| Opening the spreadsheet | `openById()` inside every `getSheet()` call (a dozen times per request) | Once per execution (`PERF_EXEC_.spreadsheet`) |
| Reading a sheet | Two `getValues()` calls (data + header), rebuilt on every helper call | One `getValues()` including the header, memoised per sheet |
| Reading UserRoles / Config | Re-read 3-6 times per request | Once per execution; `Map` lookup / parsed config map |
| Finding one staff member | Read all 29 columns of every row | TextFinder on the Staff ID column + one row read |
| Formatting dates | `Utilities.formatDate` 6x per row (300K service calls at 50K rows) | Local date getters (`fastDateStr_`) |
| Directory listing | `getAllStaff()` -> 20 MB+ JSON, filtered/sorted on every keystroke | `getStaffPage()` -> one page (50/100/200); server filters/sorts |
| Directory dropdowns | Derived from every downloaded staff record | `getStaffFacets()` / `getStaffOptions()` (few KB, capped) |
| Photos | One `google.script.run` execution per staff member | One batched call per screenful + 6 h Drive cache |
| Dashboard | Full Staff + Performance + Education read, `staff.find()` per education row (O(n²)) | One packed-index read + 4 Performance columns + 3 Education columns (O(n)), cached |
| First screen after sign-in | 4-6 sequential executions | One `getBootstrap()` execution |

### 1. Execution memo (`Perf.gs`)

`PERF_EXEC_` lives for exactly one server execution and memoises the
spreadsheet, sheet objects, header rows, whole-sheet blocks, row lists, key
lookups and column reads. `writeRow_` / `updateRowByIndex_` call
`perfAfterWrite_`, which drops the read caches (except for the volatile
`AuditLog` / `HR Dashboard` sheets, which must not invalidate everything on
every audit row).

### 2. `DATA_VERSION` and the shared cache

Every write to a data sheet increments the `DATA_VERSION` script property. All
shared cache keys embed that version (`HRDATA:<version>:<name>:<hash>`), so a
write makes every older entry unreachable - stale data cannot be served, and
the entries expire on their own TTL.

| Cached value | Key / scope | TTL |
| --- | --- | --- |
| Directory packs (<= 450 KB) | data version + index generation | 10 min |
| Facet lists | data version + station scope | 10 min |
| Dashboard result | data version + filter combination | 5 min |
| Dashboard analytics | `DASHBOARD_ANALYTICS` Script Property, data version | until next write |
| Profile photo | `PHOTO:<drive file id>` | 6 h / 95 KB max |

`CacheService` documents **100 KB per key** and no published total size. The
wrappers therefore split text into 90 KB chunks, refuse payloads above
`DATA_CACHE_MAX_CHARS` (450 KB), and fall back to reading the sheet when a
payload does not fit. Small derived values use Script Properties (8 KB limit
enforced before writing).

### 3. The packed directory index (`StaffIndex.gs`)

`Staff Directory Index` holds one row per **active** staff record:

```
Staff ID | Packed | Updated At
```

`Packed` is a tab-separated string of the fields the directory, pickers and
reports need: ID, employee code, full name, station, department, position,
shift, employment type, status, gender, hire date, photo URL, supervisor,
email, phone, active flag, contract end date, probation end date. Dates are
stored as `yyyy-MM-dd`, so sorting and filtering never construct a `Date`.

The index is kept **sorted by full name**. That makes the most common request
("page 1, sorted by name") a single read of 24 cells. Search, filters and the
other sorts read the one packed column (50K cells) instead of the master sheet
(1.5M cells).

Consistency:

* `writeRow_` / `updateRowByIndex_` call `staffIndexApplyStaffWrite_` with the
  values that were written: creates insert in name order, renames move the row,
  deactivations remove it.
* `getStaffPage` compares a cheap signature (Staff sheet `rows:columns`) with
  the signature stored after the last build. A mismatch - a row added by hand,
  a column inserted, a restore - triggers one rebuild.
* After editing **existing cells** directly in the spreadsheet, run
  **System Settings -> Rebuild Directory Index** (or `rebuildStaffIndex()` in
  the editor). The app cannot detect that kind of change cheaply.
* `initializeDatabase()` builds the index, so an upgraded project gets it on
  the first setup.

### 4. Directory request flow

```
typing / filter change
        |
        v
loadDirectoryPage(1)  --debounce 280 ms, stale responses discarded
        |
        v
getStaffPageJson({q, filters, sort, page, pageSize:50})
        |
        +-- no filter, global user, name order -> read 24 cells from the index
        +-- otherwise -> read the packed column once, filter/sort in memory
        |
        v
{rows: 24, total, page, pages, tookMs, indexRows}
```

At 50K rows the unfiltered page is a very small read; a search scans one
column. The browser never holds more than one page plus the facet lists.

The old `getAllStaff()` endpoint is still on the API allow-list for backwards
compatibility, but the client no longer calls it.

### 5. Dashboard

* Staff counters and charts come from the packed index.
* Performance data is read as four columns (`Staff ID`, `Evaluation Date`,
  `Total Score`, `Performance Grade`) and reduced to one latest record per
  staff member (O(n), one `Map`).
* Education data is read as three columns and counted in the same pass.
* The aggregate is persisted per `DATA_VERSION`; the finished payload is cached
  for five minutes per filter combination.
* If Performance or Education exceeds `DASHBOARD_MAX_SCAN_ROWS` (300K rows),
  the heavy charts are skipped and the payload carries `partial: true` instead
  of risking the 6-minute execution limit.

### 6. Client changes

* `getBootstrap()` warms the shell in one call (session, settings, facets,
  directory page 1, dashboard) - on sign-in and on reload.
* The directory uses server paging, a 280 ms debounce and a request id so a slow
  response cannot overwrite a newer one.
* The pager renders only the first, last and current +/- 2 pages. A 50K-row
  directory has about 1,000 pages at 50 rows; the old loop created a button for
  every one.
* Selects/datalists use compact `getStaffOptions` results (capped at
  `STAFF_OPTIONS_MAX`), never the master file.
* Avatars come from one `getProfilePhotos` batch per page; report rows show
  initials and fetch a photo only when clicked.
* Chart.js is deferred and the Google Font stylesheet no longer blocks the
  first paint.

### 7. Behaviour changes and limits

* The directory, reports and dashboard count **active** staff only
  (`Active != FALSE`). Deactivated records stay in the master sheet and can be
  reactivated. This matches the old directory/report behaviour; the old
  dashboard used to include deactivated records too.
* HR Reports filter by station, status, shift, position and date, sort by ten
  columns (name, code, station, position, shift, status, type, hire date, ...),
  and summary reports (station / status / shift / position / education /
  performance grade) are counted over **all** matching records, not just the
  rows on screen. Turnover applies the date range to the termination date.
* The on-screen staff-list report is capped at `REPORT_MAX_ROWS` (2,000) and
  says so; Excel/PDF export fetches its own rows up to
  `REPORT_EXPORT_MAX_ROWS` (20,000), and **Export CSV** is uncapped (and now
  honours the report filters/grouping).
* Staff pickers are capped at `STAFF_OPTIONS_MAX` (3,000) and report
  `truncated: true`; narrow by station or search.
* `getStaffPage` can return at most 100 rows per page (`STAFF_PAGE_MAX_SIZE`).
* The org chart is still built server-side from the Supervisor column; at 50K
  records use its station/department filters to keep the rendered tree small.

### 8. Tuning and diagnostics

| Setting | Default | Where |
| --- | --- | --- |
| `STAFF_PAGE_DEFAULT_SIZE` / `STAFF_PAGE_MAX_SIZE` | 50 / 200 (UI offers 50/100/200) | `Config.gs` |
| `STAFF_OPTIONS_MAX` | 3,000 | `Config.gs` |
| `REPORT_MAX_ROWS` | 2,000 (on screen) | `Config.gs` |
| `REPORT_EXPORT_MAX_ROWS` | 20,000 (Excel/PDF; CSV uncapped) | `Config.gs` |
| `DASHBOARD_MAX_SCAN_ROWS` | 300,000 | `Config.gs` |
| `DATA_CACHE_MAX_CHARS` / `DATA_CACHE_CHUNK_CHARS` | 450 KB / 90 KB | `Config.gs` |
| `DASHBOARD_CACHE_TTL_SECONDS` | 300 | `Config.gs` |
| `DATA_LOCK_TIMEOUT_MS` | 15,000 | `Config.gs` |
| Server timings | off | set the `PERF_DEBUG` Script Property to `1`, then read **Executions** / `Logger` |

`getStaffPage`, `getStaffFacets`, `getStaffOptions`, `getBootstrap` and
`runDatabaseHealthCheck` report `tookMs` or timing logs. The health check also
reports `directoryIndex` (rows, schema, signature, `stale`).

### 9. Measuring performance (do this on your data)

No millisecond figures are published here because they depend on the
spreadsheet, account and network. `src/Benchmark.gs` measures the real thing in
one execution, including the legacy `getAllStaff` baseline:

```js
benchmarkApplication({ rounds: 3 })
```

It logs `page1`, `page200`, `search`, `filterStation`, `dashboardCold`,
`dashboardWarm`, `bootstrapWarm`, `staffProfile` and `legacyGetAllStaff` to
Executions. Run it on 10K, 25K and 50K copies to get your scaling curve. The
shape to expect:

| Request | Scales with |
| --- | --- |
| Directory page 1 / page N | constant (a fixed number of index cells) |
| Directory search / filter | linear in one packed column (50K cells at 50K rows) |
| Staff profile | constant (key lookup + one row) |
| Dashboard | linear in the needed Performance/Education rows; cache hit on warm |
| `legacyGetAllStaff` | linear in **all 29 columns** (about 29× the cells of search) |

Very large sheets remain bounded by Apps Script's 6-minute execution limit;
the caps above are what keep the app inside it.




