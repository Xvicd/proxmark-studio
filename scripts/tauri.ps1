param(
    [ValidateSet("dev", "build")]
    [string]$Mode = "dev"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# windres from MinGW does not quote paths containing spaces. Build through a
# temporary drive letter when the repository path contains a space.
if ($root -match " ") {
    $existing = @("P", "Q", "R", "S") | Where-Object { Test-Path "${_}:\Cargo.toml" } | Select-Object -First 1
    if ($existing) {
        $root = "${existing}:\"
    } else {
        $drive = @("P", "Q", "R", "S") | Where-Object { -not (Test-Path "${_}:\") } | Select-Object -First 1
        if (-not $drive) {
            throw "Не удалось найти свободную букву диска для subst."
        }
        subst "${drive}:" $root
        $root = "${drive}:\"
    }
}

Set-Location $root

$vsLink = Get-ChildItem "C:\Program Files\Microsoft Visual Studio\2022", "C:\Program Files\Microsoft Visual Studio\18" `
    -Recurse -Filter link.exe -ErrorAction SilentlyContinue | Select-Object -First 1

if (-not $vsLink) {
    $mingw = Join-Path $env:TEMP "mingw\mingw64\bin"
    if (-not (Test-Path (Join-Path $mingw "gcc.exe"))) {
        throw "Не найден MSVC link.exe и временный MinGW. Установите Visual Studio Build Tools (Desktop development with C++) или MinGW-w64."
    }
    $env:PATH = "$mingw;$env:PATH"
    $env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-gnu"
    $env:CARGO_BUILD_TARGET = "x86_64-pc-windows-gnu"
    $target = @("--target", "x86_64-pc-windows-gnu")
    Write-Host "Toolchain: GNU + MinGW ($mingw)" -ForegroundColor DarkGray
} else {
    $target = @()
    Write-Host "Toolchain: MSVC ($($vsLink.FullName))" -ForegroundColor DarkGray
}

if ($Mode -eq "dev") {
    npx tauri dev @target
} else {
    npx tauri build @target
}
