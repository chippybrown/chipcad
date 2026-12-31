# Build the portable Windows zip that GitHub Releases and the in-app updater use.
# Includes LICENSE, LICENSE-MIT, LICENSE-APACHE, NOTICE, and THIRD_PARTY_NOTICES.
#
# Usage (from the repo root, after cargo build --release --locked):
#   powershell -File scripts/package-windows-zip.ps1
#   powershell -File scripts/package-windows-zip.ps1 -Version 0.1.42

param(
    [string]$Version = "",
    [string]$OutDir = "dist"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
    $toml = Get-Content -Raw "Cargo.toml"
    if ($toml -notmatch '(?m)^version\s*=\s*"([^"]+)"') {
        throw "Could not read version from Cargo.toml"
    }
    $Version = $Matches[1]
}

$exe = Join-Path $root "target\release\chipcad.exe"
if (-not (Test-Path $exe)) {
    throw "Missing $exe. Run cargo build --release --locked first."
}

$required = @(
    "LICENSE",
    "LICENSE-MIT",
    "LICENSE-APACHE",
    "NOTICE",
    "THIRD_PARTY_NOTICES",
    "README.md",
    "assets\fonts\OFL.txt"
)
foreach ($rel in $required) {
    if (-not (Test-Path (Join-Path $root $rel))) {
        throw "Missing required packaging file: $rel"
    }
}

$stageRoot = Join-Path $root $OutDir
$stage = Join-Path $stageRoot "ChipCAD"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage "assets\fonts") | Out-Null

Copy-Item $exe (Join-Path $stage "chipcad.exe")
Copy-Item (Join-Path $root "web\favicon.ico") (Join-Path $stage "chipcad.ico")
Copy-Item -Recurse (Join-Path $root "web") (Join-Path $stage "web")
Copy-Item (Join-Path $root "installer\Start-ChipCAD.bat") $stage
Copy-Item (Join-Path $root "installer\Create-Desktop-Shortcut.bat") $stage
Copy-Item (Join-Path $root "installer\ChipCAD-Background.vbs") $stage
Copy-Item (Join-Path $root "README.md") $stage
Copy-Item (Join-Path $root "LICENSE") $stage
Copy-Item (Join-Path $root "LICENSE-MIT") $stage
Copy-Item (Join-Path $root "LICENSE-APACHE") $stage
Copy-Item (Join-Path $root "NOTICE") $stage
Copy-Item (Join-Path $root "THIRD_PARTY_NOTICES") $stage
Copy-Item (Join-Path $root "assets\fonts\OFL.txt") (Join-Path $stage "assets\fonts\OFL.txt")

$zipName = "ChipCAD-v$Version-windows-x64.zip"
$zipPath = Join-Path $stageRoot $zipName
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

Compress-Archive -Path $stage -DestinationPath $zipPath -CompressionLevel Optimal

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    $names = $zip.Entries | ForEach-Object { $_.FullName -replace '\\', '/' }
    foreach ($need in @(
        "ChipCAD/LICENSE",
        "ChipCAD/LICENSE-MIT",
        "ChipCAD/LICENSE-APACHE",
        "ChipCAD/NOTICE",
        "ChipCAD/THIRD_PARTY_NOTICES",
        "ChipCAD/chipcad.exe",
        "ChipCAD/web/vendor/three.module.min.js"
    )) {
        if ($names -notcontains $need) {
            throw "Release zip is missing $need"
        }
    }
} finally {
    $zip.Dispose()
}

Write-Host "Wrote $zipPath"
Get-Item $zipPath | Format-List Name, Length
