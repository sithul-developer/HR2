<#
.SYNOPSIS
  Creates the Apps Script project by hand - one clipboard paste at a time.

.DESCRIPTION
  Needs no Node.js, npm or clasp. For every file in src\ it copies the content
  to the Windows clipboard and prints exactly which file name and type to
  create in the Apps Script editor. You paste, save, press Enter, repeat.

.PARAMETER SourceDir  Folder with appsscript.json + .gs + .html (default <repo>\src)
.PARAMETER StartAt    Resume at a file, with or without extension (e.g. Reports)
.PARAMETER List       Only print the paste order - nothing is copied or prompted

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\Copy-Files-To-AppsScript.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\Copy-Files-To-AppsScript.ps1 -List
#>
[CmdletBinding()]
param(
  [string]$SourceDir,
  [string]$StartAt,
  [switch]$List
)

$ErrorActionPreference = 'Stop'

if (-not $SourceDir) { $SourceDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'src' }
if (-not (Test-Path -LiteralPath $SourceDir)) {
  Write-Host "ERROR: folder not found: $SourceDir" -ForegroundColor Red
  exit 1
}
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path

# Paste order: dependencies first, then the three HTML templates.
$order = @('appsscript.json','Code.gs','Config.gs','Database.gs','Auth.gs','Utils.gs',
  'Setup.gs','Dashboard.gs','Staff.gs','Education.gs','Career.gs','Training.gs',
  'Performance.gs','Kpi.gs','Settings.gs','Reports.gs','Recruitment.gs','Users.gs',
  'Media.gs','Maintenance.gs','Index.html','Styles.html','JavaScript.html')

$plan = @()
foreach ($name in $order) {
  $path = Join-Path $SourceDir $name
  if (-not (Test-Path -LiteralPath $path)) {
    Write-Host "WARNING: $name is missing - skipped" -ForegroundColor Yellow
    continue
  }
  $kind = 'HTML'
  if ($name -like '*.json') { $kind = 'Manifest' }
  if ($name -like '*.gs')   { $kind = 'Script' }
  $plan += [pscustomobject]@{
    FileName   = $name
    EditorName = [IO.Path]::GetFileNameWithoutExtension($name)
    Kind       = $kind
    Path       = $path
    Lines      = ([IO.File]::ReadAllLines($path)).Count
  }
}

if ($StartAt) {
  $trimmed = @()
  $found = $false
  foreach ($item in $plan) {
    if ($found) { $trimmed += $item }
    elseif ($item.EditorName -ieq $StartAt -or $item.FileName -ieq $StartAt) {
      $found = $true
      $trimmed += $item
    }
  }
  if (-not $found) {
    Write-Host "ERROR: -StartAt '$StartAt' is not in the file list." -ForegroundColor Red
    exit 1
  }
  $plan = $trimmed
}

if ($List) {
  $i = 0
  Write-Host ''
  Write-Host 'Paste order - create these in the Apps Script editor:' -ForegroundColor Cyan
  foreach ($item in $plan) {
    $i++
    $target = 'Project Settings > appsscript.json'
    if ($item.Kind -eq 'Script') { $target = '+ > Script   named  ' + $item.EditorName }
    if ($item.Kind -eq 'HTML')   { $target = '+ > HTML     named  ' + $item.EditorName }
    Write-Host ('  {0,2}. {1,-18} {2,-8} {3,5} lines   {4}' -f $i, $item.FileName, $item.Kind, $item.Lines, $target)
  }
  Write-Host ''
  Write-Host ('Total: {0} files' -f $plan.Count) -ForegroundColor Green
  Write-Host ''
  exit 0
}

Write-Host ''
Write-Host '======================================================================' -ForegroundColor Cyan
Write-Host ' STEP 1   open  https://script.google.com/home  and click  New project' -ForegroundColor White
Write-Host ' STEP 2   rename it (top left) to  HR Staff Profile Management'         -ForegroundColor White
Write-Host ' STEP 3   for each file: paste (Ctrl+A, Ctrl+V), save (Ctrl+S),'       -ForegroundColor White
Write-Host '          then press Enter here for the next one'                        -ForegroundColor White
Write-Host '======================================================================' -ForegroundColor Cyan

$n = 0
$total = $plan.Count
foreach ($item in $plan) {
  $n++
  Write-Host ''
  Write-Host ('--- [{0}/{1}]  {2}   ({3} lines) ---' -f $n, $total, $item.FileName, $item.Lines) -ForegroundColor Cyan
  if ($item.Kind -eq 'Manifest') {
    Write-Host '  Project Settings (gear) > tick "Show appsscript.json manifest file in editor"' -ForegroundColor Yellow
    Write-Host '  back to Editor > click appsscript.json > Ctrl+A > Ctrl+V' -ForegroundColor Yellow
  }
  elseif ($item.Kind -eq 'Script') {
    Write-Host ('  + (next to Files) > Script > name it:  {0}' -f $item.EditorName) -ForegroundColor Yellow
  }
  else {
    Write-Host ('  + (next to Files) > HTML > name it:  {0}' -f $item.EditorName) -ForegroundColor Yellow
    Write-Host '  replace the whole template - keep the <style> / <script> tags' -ForegroundColor Yellow
  }
  Set-Clipboard -Value ([IO.File]::ReadAllText($item.Path))
  Write-Host '  content is on the clipboard' -ForegroundColor Green
  $answer = Read-Host '  press Enter when pasted and saved  [Q = quit]'
  if ($answer -and $answer.Trim() -eq 'q') {
    Write-Host ('Stopped. Resume with: -StartAt {0}' -f $item.FileName) -ForegroundColor Yellow
    exit 0
  }
}

Write-Host ''
Write-Host 'ALL FILES ARE IN THE PROJECT.' -ForegroundColor Green
Write-Host ''
Write-Host 'Next:' -ForegroundColor Cyan
Write-Host '  1. Save (Ctrl+S), pick  setup  in the function dropdown, click Run,'
Write-Host '     approve the permission screens (Advanced > Go to project).'
Write-Host '  2. Deploy > New deployment > gear > Web app'
Write-Host '       Execute as: Me          Who has access: Anyone'
Write-Host '  3. Open the /exec URL - that is your running app.'
Write-Host '     The account that ran setup is the SYSTEM_ADMIN.'
Write-Host ''
