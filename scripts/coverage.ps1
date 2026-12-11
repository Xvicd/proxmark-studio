param(
    [string]$ClientPath = $env:PROXMARK_STUDIO_CLIENT,
    [string]$OutDir = "docs/generated"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $ClientPath) {
    $ClientPath = (Get-Command proxmark3.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
if (-not $ClientPath -or -not (Test-Path $ClientPath)) {
    throw "proxmark3.exe не найден. Передайте -ClientPath или задайте PROXMARK_STUDIO_CLIENT."
}

$clientDir = Split-Path -Parent $ClientPath
$homeDir = $clientDir
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
[Environment]::SetEnvironmentVariable("HOME", $homeDir, "Process")
$env:QT_PLUGIN_PATH = Join-Path $clientDir "libs"
$env:QT_QPA_PLATFORM_PLUGIN_PATH = $env:QT_PLUGIN_PATH
$env:PATH = "$($env:QT_PLUGIN_PATH);$(Join-Path $env:QT_PLUGIN_PATH 'shell');$clientDir;$env:PATH"

$commandsPath = Join-Path $OutDir "commands.txt"
$fulltextPath = Join-Path $OutDir "fulltext.txt"
& $ClientPath -t 2>&1 | Out-File -Encoding utf8 $commandsPath
& $ClientPath --fulltext 2>&1 | Out-File -Encoding utf8 $fulltextPath

$commandRows = Get-Content $commandsPath | Where-Object {
    $_ -match '\|' -and $_ -notmatch '^\s*(command|-{3,})\s*\|'
} | ForEach-Object {
    $parts = $_ -split '\|', 3
    if ($parts.Count -eq 3 -and $parts[1].Trim() -match '^(Y|N)$') {
        [pscustomobject]@{
            Command = $parts[0].Trim()
            Offline = $parts[1].Trim()
            Description = $parts[2].Trim()
        }
    }
} | Sort-Object Command -Unique

$helpRows = Get-Content $fulltextPath | Where-Object { $_ -match '^available offline:' }
$bundledPath = "crates/proxmark-studio-core/assets/pm3-commands-v4.23346.txt"
$bundledCount = 0
if (Test-Path $bundledPath) {
    $bundledCount = (Get-Content $bundledPath | Where-Object {
        $_ -match '\|' -and $_ -notmatch '^\s*(command|-{3,})\s*\|'
    } | ForEach-Object {
        $parts = $_ -split '\|', 3
        if ($parts.Count -eq 3 -and $parts[1].Trim() -match '^(Y|N)$') {
            $parts[0].Trim()
        }
    } | Sort-Object -Unique).Count
}

$matrixPath = Join-Path $OutDir "command-matrix.csv"
$commandRows | Export-Csv -NoTypeInformation -Encoding utf8 $matrixPath

$summary = @"
# Command coverage

Client: $ClientPath
Generated: $(Get-Date -Format o)

| Metric | Value |
|---|---:|
| Commands in `-t` | $($commandRows.Count) |
| Help entries in `--fulltext` | $($helpRows.Count) |
| Bundled v4.23346 commands | $bundledCount |

Raw outputs:

- $commandsPath
- $fulltextPath

Matrix: $matrixPath
"@

$summary | Out-File -Encoding utf8 (Join-Path $OutDir "COMMAND-COVERAGE.md")
Write-Host $summary
