# Orbitographer local Windows verification.
# This script executes on your own Windows PC. It does not use GitHub Actions.
# Usage: powershell -ExecutionPolicy Bypass -File .\scripts\verify-windows.ps1 [-SkipInstall] [-Release]
param(
    [switch]$SkipInstall,
    [switch]$Release
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$logDir = Join-Path $env:TEMP "orbitographer-local-qa"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$logPath = Join-Path $logDir ("verify-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".txt")
Start-Transcript -Path $logPath -Force | Out-Null

function Invoke-Checked {
    param(
        [string]$Label,
        [string]$Command,
        [string[]]$Arguments
    )

    Write-Host ""
    Write-Host ("=== " + $Label + " ===") -ForegroundColor Cyan
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw ($Label + " failed with exit code " + $LASTEXITCODE)
    }
    Write-Host ("PASS: " + $Label) -ForegroundColor Green
}

try {
    Write-Host "Orbitographer - Windows-local verification" -ForegroundColor Cyan
    Invoke-Checked "Git commit identification" "git.exe" @("rev-parse", "HEAD")

    if (-not (Test-Path "node_modules")) {
        Write-Host "node_modules missing: dependencies must be installed."
        $SkipInstall = $false
    }
    if (-not $SkipInstall) {
        Invoke-Checked "Install/update npm dependencies" "npm.cmd" @("install", "--no-audit", "--no-fund")
    }

    Invoke-Checked "Node domain tests" "npm.cmd" @("test")
    Invoke-Checked "TypeScript + Vite production build" "npm.cmd" @("run", "build")
    Invoke-Checked "Rust unit/integration tests" "cargo.exe" @("test", "--manifest-path", "src-tauri/Cargo.toml")
    Invoke-Checked "Rust compilation check" "cargo.exe" @("check", "--manifest-path", "src-tauri/Cargo.toml")

    if ($Release) {
        Invoke-Checked "Windows release executable" "cargo.exe" @("build", "--release", "--manifest-path", "src-tauri/Cargo.toml")
        Write-Host "Release executable: src-tauri\target\release\orbitographer.exe"
    }

    Write-Host ""
    Write-Host "All requested local checks passed. Manual graphical/game QA is separate." -ForegroundColor Green
}
finally {
    Write-Host ("Verification transcript: " + $logPath)
    Stop-Transcript | Out-Null
}
