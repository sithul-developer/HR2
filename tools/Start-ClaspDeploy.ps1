<#
.SYNOPSIS
  clasp pipeline for this repo: verify Node, install deps, log in, push, deploy.

.DESCRIPTION
  Requires Node.js 20+ (clasp 3) and a browser for the Google sign-in.
  Runs the whole chain and stops at the first problem with an exit code.

.PARAMETER ScriptId    Write this Apps Script project id into .clasp.json first
.PARAMETER InstallNode Install the Node LTS runtime with winget when it is missing
.PARAMETER CheckOnly   Report the environment and change nothing
.PARAMETER NoPush      Do everything except "clasp push"
.PARAMETER Deploy      After pushing, create a version + web app deployment

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\Start-ClaspDeploy.ps1 -InstallNode

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\Start-ClaspDeploy.ps1 -ScriptId 1AbC... -Deploy
#>
[CmdletBinding()]
param(
  [string]$ScriptId,
  [switch]$InstallNode,
  [switch]$CheckOnly,
  [switch]$NoPush,
  [switch]$Deploy
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$claspFile = Join-Path $repo '.clasp.json'

function Say {
  param([string]$text, [string]$color = 'Gray')
  Write-Host $text -ForegroundColor $color
}

Say ''
Say '== HR Apps Script project - clasp runner ==' 'Cyan'

# ---- 1. project id -----------------------------------------------------
$json = Get-Content -LiteralPath $claspFile -Raw | ConvertFrom-Json
if ($ScriptId) {
  if ($ScriptId -notmatch '^[A-Za-z0-9_\-]{20,}$') {
    Say "ERROR: '$ScriptId' does not look like an Apps Script project id." 'Red'
    exit 1
  }
  $json.scriptId = $ScriptId
  Set-Content -LiteralPath $claspFile -Value ($json | ConvertTo-Json) -Encoding utf8
  Say 'scriptId written into .clasp.json' 'Green'
}
$idOk = $true
if (-not $json.scriptId -or $json.scriptId -like 'PASTE*') { $idOk = $false }

# ---- 2. check-only mode ------------------------------------------------
if ($CheckOnly) {
  $probe = Get-Command node -ErrorAction SilentlyContinue
  if ($probe) { Say ('Node.js: ' + (& node -v)) 'Green' }
  else { Say 'Node.js: MISSING  (use -InstallNode to install it)' 'Yellow' }
  if ($idOk) { Say 'scriptId: set' 'Green' }
  else { Say 'scriptId: PLACEHOLDER - pass -ScriptId <id> or edit .clasp.json' 'Yellow' }
  if (Test-Path -LiteralPath (Join-Path $repo 'node_modules')) { Say 'node_modules: present' 'Green' }
  else { Say 'node_modules: missing (npm install has not run yet)' 'Yellow' }
  Say 'check-only mode - nothing was changed.' 'Cyan'
  exit 0
}

# ---- 3. Node.js --------------------------------------------------------
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Say 'Node.js: MISSING' 'Yellow'
  if ($InstallNode) {
    Say 'installing Node LTS with winget (a UAC prompt may appear)...' 'Yellow'
    & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    Say ''
    Say 'Node installed. CLOSE and REOPEN VS Code (or the terminal) so PATH' 'Cyan'
    Say 'refreshes, then run this script again.' 'Cyan'
    exit 0
  }
  Say 'Fix: rerun with -InstallNode, or install from https://nodejs.org/en/download' 'Cyan'
  exit 3
}

$verRaw = (& node -v)
$npmRaw = (& npm -v)
$major = 0
[void][int]::TryParse(($verRaw.TrimStart('v') -split '\.')[0], [ref]$major)
Say ("Node.js: {0}   npm: {1}" -f $verRaw, $npmRaw) 'Green'
if ($major -lt 20) {
  Say 'ERROR: clasp 3 needs Node 20 or newer.' 'Red'
  exit 3
}

# The npm.ps1 / npx.ps1 shims are blocked by the default execution policy
# ("running scripts is disabled"), so always call the .cmd wrappers.
$nodeDir = Split-Path -Parent $nodeCmd.Source
$npmCmd = Join-Path $nodeDir 'npm.cmd'
$npxCmd = Join-Path $nodeDir 'npx.cmd'
if (-not (Test-Path -LiteralPath $npxCmd)) { $npmCmd = 'npm.cmd'; $npxCmd = 'npx.cmd' }

if (-not $idOk) {
  Say 'ERROR: .clasp.json still holds the placeholder scriptId.' 'Red'
  Say 'Apps Script > your project > Project Settings > Script ID, then rerun:' 'Cyan'
  Say '  ... Start-ClaspDeploy.ps1 -ScriptId <the id>' 'Cyan'
  exit 2
}

# ---- 4. dependencies, login, push -------------------------------------
Push-Location $repo
try {
  if (-not (Test-Path -LiteralPath (Join-Path $repo 'node_modules'))) {
    Say 'npm install (first run, one package)...' 'Yellow'
    & $npmCmd install --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { Say 'ERROR: npm install failed - see the npm output above.' 'Red'; exit 4 }
  }
  else { Say 'node_modules present - npm install skipped' 'Green' }

  # clasp v3 dropped `login --status`; the cached credentials file is authoritative.
  $rcPath = Join-Path $env:USERPROFILE '.clasprc.json'
  if (-not (Test-Path -LiteralPath $rcPath)) {
    Say 'clasp login: a browser window opens - sign in with the Google account' 'Yellow'
    Say 'that owns the Apps Script project, then come back here.' 'Yellow'
    & $npxCmd clasp login
    if ($LASTEXITCODE -ne 0) { Say 'ERROR: clasp login failed.' 'Red'; exit 5 }
  }
  else { Say 'clasp: already logged in' 'Green' }

  if (-not $NoPush) {
    Say 'clasp push --force ...' 'Yellow'
    & $npxCmd clasp push --force
    if ($LASTEXITCODE -ne 0) { Say 'ERROR: clasp push failed - see the clasp output above.' 'Red'; exit 6 }
  }

  if ($Deploy) {
    Say 'creating a version + web app deployment ...' 'Yellow'
    & $npxCmd clasp create-deployment --description ("HR build " + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
    Say ''
    & $npxCmd clasp list-deployments
  }
}
finally { Pop-Location }

# ---- 5. what is left --------------------------------------------------
Say ''
Say 'PUSH DONE - two manual steps in the Apps Script editor:' 'Green'
Say ('  https://script.google.com/home/projects/{0}/edit' -f $json.scriptId) 'Cyan'
Say '  1. function dropdown -> setup -> Run, approve the permission screens' 'White'
Say '  2. Deploy > New deployment > gear > Web app' 'White'
Say '       Execute as: Me          Who has access: Anyone' 'White'
Say '     The /exec URL of that deployment is the running app.' 'White'
Say ''
