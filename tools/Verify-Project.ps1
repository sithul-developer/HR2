<#
.SYNOPSIS
    Dependency-free static checks for the HR Staff Profile Management Apps Script project.

.DESCRIPTION
    Validates appsscript.json / .clasp.json, checks that every server function called from
    the browser exists exactly once, detects duplicate global identifiers, verifies that
    include('Name') targets exist, and reports brace balance per server file.
    No Node.js, npm or clasp installation is required.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\Verify-Project.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src  = Join-Path $root 'src'

$problems = New-Object System.Collections.Generic.List[string]
$notes    = New-Object System.Collections.Generic.List[string]

function Read-Text([string]$path) {
    return [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
}

Write-Output '=== 1. Manifest + clasp configuration ==='

$manifestPath = Join-Path $src 'appsscript.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
    $problems.Add('src\appsscript.json is missing (clasp push would fail).')
} else {
    try {
        $manifest = Read-Text $manifestPath | ConvertFrom-Json
        if ($manifest.runtimeVersion -ne 'V8') { $problems.Add('appsscript.json: runtimeVersion must be "V8".') }
        if (-not $manifest.timeZone) { $problems.Add('appsscript.json: timeZone is missing.') }
        if (-not $manifest.webapp) { $notes.Add('appsscript.json: no webapp block - deployments cannot be created from the manifest.') }
        if (-not $manifest.oauthScopes) { $problems.Add('appsscript.json: oauthScopes is missing.') }
        Write-Output ("  appsscript.json OK  (runtime={0}, timeZone={1}, scopes={2})" -f `
            $manifest.runtimeVersion, $manifest.timeZone, ($(if ($manifest.oauthScopes) { $manifest.oauthScopes.Count } else { 0 })))
    } catch {
        $problems.Add('appsscript.json is not valid JSON: ' + $_.Exception.Message)
    }
}

$claspPath = Join-Path $root '.clasp.json'
if (-not (Test-Path -LiteralPath $claspPath)) {
    $notes.Add('.clasp.json is missing: run "npm run create" (new project) or "npx clasp clone <SCRIPT_ID> --rootDir src".')
} else {
    try {
        $clasp = Read-Text $claspPath | ConvertFrom-Json
        if (-not $clasp.rootDir) { $problems.Add('.clasp.json: rootDir is missing (expected "src").') }
        elseif ($clasp.rootDir.TrimEnd('/', '\') -ne 'src') { $notes.Add(('.clasp.json: rootDir is "{0}" (expected "src").' -f $clasp.rootDir)) }
        if (-not $clasp.scriptId -or $clasp.scriptId -match 'PASTE|YOUR_SCRIPT') {
            $notes.Add('.clasp.json: scriptId is still a placeholder - replace it with the ID from Apps Script > Project Settings.')
        }
        Write-Output '  .clasp.json OK'
    } catch {
        $problems.Add('.clasp.json is not valid JSON: ' + $_.Exception.Message)
    }
}

Write-Output ''
Write-Output '=== 2. Server files (.gs) ==='

$gsFiles = @(Get-ChildItem -LiteralPath $src -Filter *.gs | Sort-Object Name)
if ($gsFiles.Count -eq 0) { $problems.Add('No .gs files found in src\.') }

$functionOwners  = @{}
$globalOwners    = @{}
$serverFunctions = New-Object System.Collections.Generic.HashSet[string]

foreach ($file in $gsFiles) {
    $text = Read-Text $file.FullName

    foreach ($m in [regex]::Matches($text, '(?m)^function\s+([A-Za-z_$][\w$]*)')) {
        $name = $m.Groups[1].Value
        [void]$serverFunctions.Add($name)
        if ($functionOwners.ContainsKey($name)) {
            $problems.Add(('Duplicate function "{0}" declared in {1} and {2}.' -f $name, $functionOwners[$name], $file.Name))
        } else {
            $functionOwners[$name] = $file.Name
        }
    }

    foreach ($m in [regex]::Matches($text, '(?m)^(?:const|let|var)\s+([A-Za-z_$][\w$]*)')) {
        $name = $m.Groups[1].Value
        if ($globalOwners.ContainsKey($name)) {
            $problems.Add(('Duplicate global identifier "{0}" declared in {1} and {2}.' -f $name, $globalOwners[$name], $file.Name))
        } else {
            $globalOwners[$name] = $file.Name
        }
    }

    $open  = ([regex]::Matches($text, '\{')).Count
    $close = ([regex]::Matches($text, '\}')).Count
    if ($open -ne $close) {
        $problems.Add(('{0}: unbalanced braces ({1} open vs {2} close).' -f $file.Name, $open, $close))
    }
    if ($text -match '<\?') {
        $problems.Add(('{0}: contains Apps Script template syntax which is only valid in .html files.' -f $file.Name))
    }
}

Write-Output ("  {0} server files, {1} functions, {2} global constants." -f $gsFiles.Count, $serverFunctions.Count, $globalOwners.Count)

Write-Output ''
Write-Output '=== 3. HTML templates + include() targets ==='

$htmlFiles = @(Get-ChildItem -LiteralPath $src -Filter *.html | Sort-Object Name)
if ($htmlFiles.Count -eq 0) { $problems.Add('No .html files found in src\.') }

foreach ($file in $htmlFiles) {
    $text = Read-Text $file.FullName
    foreach ($m in [regex]::Matches($text, "include\(\s*'([^']+)'\s*\)")) {
        $target = Join-Path $src ($m.Groups[1].Value + '.html')
        if (-not (Test-Path -LiteralPath $target)) {
            $problems.Add(('{0}: include(''{1}'') has no matching src\{1}.html.' -f $file.Name, $m.Groups[1].Value))
        }
    }
}

$indexPath = Join-Path $src 'Index.html'
if (-not (Test-Path -LiteralPath $indexPath)) {
    $problems.Add('src\Index.html is missing - doGet() calls createTemplateFromFile(''Index'').')
} else {
    $indexText = Read-Text $indexPath
    foreach ($required in @('Styles', 'JavaScript')) {
        if ($indexText -notmatch ("include\(\s*'" + $required + "'\s*\)")) {
            $notes.Add(('Index.html does not include {0}.html.' -f $required))
        }
    }
    Write-Output '  Index.html renders Styles.html + JavaScript.html'
}

Write-Output ''
Write-Output '=== 4. Client to server API coverage ==='

$clientPath = Join-Path $src 'JavaScript.html'
if (Test-Path -LiteralPath $clientPath) {
    $clientText = Read-Text $clientPath
    $called = [regex]::Matches($clientText, "callServer\(\s*'([A-Za-z_$][\w$]*)'") |
        ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
    $missing = @($called | Where-Object { -not $serverFunctions.Contains($_) })
    foreach ($name in $missing) {
        $problems.Add(('JavaScript.html calls {0}() but no .gs file defines it.' -f $name))
    }

    # 4b. Gateway allow-list. Api.gs refuses every name outside PUBLIC_API_,
    # so "the function exists" is not enough - it must also be allow-listed.
    $apiPath = Join-Path $src 'Api.gs'
    if (-not (Test-Path -LiteralPath $apiPath)) {
        $problems.Add('src\Api.gs is missing - the browser gateway cannot run.')
    } else {
        $apiText = Read-Text $apiPath
        $allowMatch = [regex]::Match($apiText, 'const\s+PUBLIC_API_\s*=\s*Object\.freeze\(\[(?<list>[\s\S]*?)\]\);')
        if (-not $allowMatch.Success) {
            $problems.Add('Api.gs: PUBLIC_API_ allow-list was not found.')
        } else {
            $allowed = @([regex]::Matches($allowMatch.Groups['list'].Value, "'([A-Za-z_$][\w$]*)'") |
                ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)

            # renderProfileTab()/confirmDelete() dispatch through a local `fn`;
            # those endpoint names are the quoted strings on `const fn = ...`.
            $dynamic = @()
            foreach ($m in [regex]::Matches($clientText, '(?m)^\s*(?:const|let|var)\s+fn\s*=\s*([^;]+);')) {
                foreach ($q in [regex]::Matches($m.Groups[1].Value, "'([A-Za-z_$][\w$]*)'")) {
                    $candidate = $q.Groups[1].Value
                    if ($candidate -match '^(get|save|delete|list|export|upload|update|create|clear|set|duplicate|rebuild|run|initialize|change)[A-Z]') {
                        if ($serverFunctions.Contains($candidate)) { $dynamic += $candidate }
                        else { $problems.Add(('JavaScript.html dispatches {0}() but no .gs file defines it.' -f $candidate)) }
                    }
                }
            }
            $dispatched = @(@($called) + @($dynamic) | Sort-Object -Unique)
            $missingDispatched = @($dispatched | Where-Object { -not $serverFunctions.Contains($_) })
            Write-Output ("  {0} distinct server calls, {1} missing." -f $dispatched.Count, $missingDispatched.Count)
            $preSession = @('getLoginInfo', 'login', 'setupPassword', 'logout', 'getBrandLogo', 'getCurrentUserPermissions')
            $notAllowed = @($dispatched | Where-Object { $allowed -notcontains $_ -and $preSession -notcontains $_ })
            foreach ($name in $notAllowed) {
                $problems.Add(('JavaScript.html can call {0}() but it is not in Api.gs PUBLIC_API_.' -f $name))
            }
            $undefinedAllowed = @($allowed | Where-Object { -not $serverFunctions.Contains($_) })
            foreach ($name in $undefinedAllowed) {
                $problems.Add(('Api.gs PUBLIC_API_ lists {0}() but no .gs file defines it.' -f $name))
            }
            Write-Output ("  {0} allow-listed endpoints, {1} client endpoint(s) not allow-listed." -f $allowed.Count, $notAllowed.Count)
        }
    }
} else {
    $problems.Add('src\JavaScript.html is missing.')
}

Write-Output ''
Write-Output '=== 5. Leftover / stray files ==='

foreach ($stale in @('code.gs', 'index.html', 'styles.html', 'javascript.html')) {
    $p = Join-Path $src $stale
    if ((Test-Path -LiteralPath $p) -and -not ($gsFiles.Name -contains $stale) -and -not ($htmlFiles.Name -contains $stale)) {
        $notes.Add(('src\{0} still exists - remove it to avoid duplicate declarations in Apps Script.' -f $stale))
    }
}

Write-Output ''
if ($notes.Count) {
    Write-Output '--- Notes ---'
    foreach ($n in $notes) { Write-Output ('  ! ' + $n) }
    Write-Output ''
}

if ($problems.Count) {
    Write-Output '--- FAILED ---'
    foreach ($p in $problems) { Write-Output ('  x ' + $p) }
    Write-Output ''
    Write-Output ("Verification FAILED with {0} problem(s)." -f $problems.Count)
    exit 1
}

Write-Output 'Verification PASSED - project structure is consistent.'
exit 0
