<#
.SYNOPSIS
  Installs Node.js into %LOCALAPPDATA%\node without administrator rights.

.DESCRIPTION
  Downloads the official Windows zip from nodejs.org, extracts it to
  %LOCALAPPDATA%\node and appends that folder to the *user* PATH.
  Use this when the winget/MSI route is blocked by a UAC prompt.

.PARAMETER Version  Node.js version to fetch (default 26.13.1 - latest LTS)
.PARAMETER Force    Re-download even if node.exe is already present

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\Install-Node-NoAdmin.ps1
#>
[CmdletBinding()]
param(
  [string]$Version = '26.13.1',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
# PowerShell 5.1 draws a progress bar for every chunk and that makes
# Invoke-WebRequest up to 10x slower - keep it off.
$ProgressPreference = 'SilentlyContinue'
$target = Join-Path $env:LOCALAPPDATA 'node'
$nodeExe = Join-Path $target 'node.exe'
$npmCmd = Join-Path $target 'npm.cmd'

function Say {
  param([string]$text, [string]$color = 'Gray')
  Write-Host $text -ForegroundColor $color
}

Say ''
Say '== Node.js user-scope installer (no admin needed) ==' 'Cyan'

if ((Test-Path -LiteralPath $nodeExe) -and (-not $Force)) {
  Say ('Node.js already at ' + $target + '  (' + (& $nodeExe -v) + ')') 'Green'
}
else {
  $zipName = 'node-v' + $Version + '-win-x64.zip'
  $zipPath = Join-Path $env:TEMP $zipName
  $url = 'https://nodejs.org/dist/v' + $Version + '/' + $zipName

  $haveZip = $false
  if (Test-Path -LiteralPath $zipPath) {
    $mb = [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 1)
    if ($mb -gt 20) { Say ('reusing downloaded archive (' + $mb + ' MB)') 'Green'; $haveZip = $true }
  }
  if (-not $haveZip) {
    Say ('downloading ' + $url) 'Yellow'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing
    Say ('downloaded ' + [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 1) + ' MB') 'Green'
  }

  $extractRoot = Join-Path $env:TEMP 'node-extract'
  if (Test-Path -LiteralPath $extractRoot) { Remove-Item -LiteralPath $extractRoot -Recurse -Force }
  Say 'extracting (ZipFile fast path) ...' 'Yellow'
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractRoot)

  $inner = Join-Path $extractRoot ('node-v' + $Version + '-win-x64')
  if (-not (Test-Path -LiteralPath $inner)) { throw ('unexpected zip layout: ' + $inner) }
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
  Move-Item -LiteralPath $inner -Destination $target
  Say ('installed to ' + $target) 'Green'
  Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
}

if (-not (Test-Path -LiteralPath $nodeExe)) { Say 'ERROR: node.exe missing after install.' 'Red'; exit 1 }

Say ('node: ' + (& $nodeExe -v)) 'Green'
Say ('npm:  ' + (& $npmCmd -v)) 'Green'

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $userPath) { $userPath = '' }
if ($userPath -notlike ('*' + $target + '*')) {
  $newPath = $userPath.TrimEnd(';')
  if ($newPath.Length -gt 0) { $newPath = $newPath + ';' }
  [Environment]::SetEnvironmentVariable('Path', ($newPath + $target), 'User')
  Say ('added to user PATH: ' + $target) 'Green'
}
else { Say 'user PATH already contains it' 'Green' }

Say ''
Say 'Ready. Open a NEW terminal (PATH refresh) or call node/npm by full path:' 'Cyan'
Say ('  ' + $nodeExe) 'White'
Say ('  ' + $npmCmd) 'White'
Say ''
