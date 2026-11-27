# M7 Package 4 - local unsigned Orbitographer Beta NSIS verification.
# Curated public checkout only. Never installs, runs, signs, publishes or pushes.
param([switch]$SkipInstall, [switch]$SkipChecks, [switch]$AuditExisting)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location -LiteralPath $repo
$workDir = Join-Path $repo ".local\m7-beta"
New-Item -ItemType Directory -Path $workDir -Force | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$log = Join-Path $workDir ("build-" + $stamp + ".log")
$priorTarget = $env:CARGO_TARGET_DIR
$priorSevenzip = $env:SEVENZIP
Start-Transcript -Path $log -Force | Out-Null

function Run {
    param([string]$Label, [string]$Exe, [string[]]$Arguments)
    Write-Host ("=== " + $Label + " ===") -ForegroundColor Cyan
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw ($Label + " failed (" + $LASTEXITCODE + ")") }
    Write-Host ("PASS: " + $Label) -ForegroundColor Green
}
function Hash {
    param([string]$File)
    return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Snapshot {
    $result = [ordered]@{}
    foreach ($identifier in @("dev.orbitographer.app", "dev.orbitographer.alpha")) {
        $file = Join-Path $env:APPDATA ($identifier + "\orbitographer.sqlite3")
        $entry = [ordered]@{ exists = (Test-Path -LiteralPath $file); bytes = 0; last_write_utc = ""; sha256 = "" }
        if ($entry.exists) {
            $item = Get-Item -LiteralPath $file
            $entry.bytes = $item.Length
            $entry.last_write_utc = $item.LastWriteTimeUtc.ToString("o")
            try { $entry.sha256 = Hash $file } catch { $entry.sha256 = "unreadable" }
        }
        $result[$identifier] = $entry
    }
    return $result
}
try {
    Write-Host "M7 PRIVATE RELEASE-READINESS CHECK: UNSIGNED BETA NSIS, NOT FOR DISTRIBUTION" -ForegroundColor Yellow
    if (-not (Test-Path -LiteralPath ".\scripts\m7\check-public-assets.mjs")) {
        throw "This is not the curated public-source checkout."
    }
    $package = Get-Content -Raw -LiteralPath ".\package.json" | ConvertFrom-Json
    $base = Get-Content -Raw -LiteralPath ".\src-tauri\tauri.conf.json" | ConvertFrom-Json
    $beta = Get-Content -Raw -LiteralPath ".\src-tauri\tauri.beta.conf.json" | ConvertFrom-Json
    if ($base.identifier -ne "dev.orbitographer.beta" -or
        $base.productName -ne "Orbitographer Beta" -or
        $base.mainBinaryName -ne "orbitographer-beta") {
        throw "The staged base Tauri config must already be the isolated Beta identity."
    }
    if ($beta.identifier -ne $base.identifier -or
        $beta.productName -ne $base.productName -or
        $beta.mainBinaryName -ne $base.mainBinaryName -or
        -not $beta.bundle.active -or
        $beta.bundle.windows.nsis.installMode -ne "currentUser") {
        throw "Beta NSIS overlay does not match the required per-user identity."
    }
    foreach ($filename in @("src-tauri\tauri.alpha.conf.json", "scripts\check-installer-payload.mjs")) {
        if (Test-Path -LiteralPath $filename) { throw ("Development-only packaging file found in curated checkout: " + $filename) }
    }
    $devBefore = Snapshot
    # PowerShell stores multiline native stdout as a String[]; -notmatch on
    # an array returns all nonmatching lines (truthy), so the old check rejected
    # every valid 'rustc -Vv' output. Normalize each tool output to ONE string.
    $node = ((& node.exe -v | Out-String).Trim()).TrimStart('v')
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect Node.js version." }
    $npm = (& npm.cmd -v | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect npm version." }
    $rust = (& rustc.exe -Vv | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect Rust toolchain." }
    $wantNode = (Get-Content -Raw -LiteralPath ".\.node-version").Trim()
    $wantNpm = [string]$package.engines.npm
    $wantRust = ([regex]::Match((Get-Content -Raw -LiteralPath ".\rust-toolchain.toml"), 'channel\s*=\s*"([^"]+)"')).Groups[1].Value
    $rustVersion = ([regex]::Match($rust, '(?m)^rustc\s+([0-9]+\.[0-9]+\.[0-9]+)\b')).Groups[1].Value
    $rustHost = ([regex]::Match($rust, '(?m)^host:\s+(\S+)')).Groups[1].Value
    Write-Host ("Detected toolchains: Node " + $node + ", npm " + $npm +
        ", rustc " + $rustVersion + ", host " + $rustHost)
    if ($node -ne $wantNode -or $npm -ne $wantNpm -or
        $rustVersion -ne $wantRust -or $rustHost -ne "x86_64-pc-windows-msvc") {
        throw ("Toolchain mismatch: expected Node " + $wantNode + ", npm " +
            $wantNpm + ", rustc " + $wantRust + ", host x86_64-pc-windows-msvc; " +
            "observed Node " + $node + ", npm " + $npm +
            ", rustc " + $rustVersion + ", host " + $rustHost)
    }
    $seven = @($env:SEVENZIP, "C:\Program Files\7-Zip\7z.exe", "C:\Program Files (x86)\7-Zip\7z.exe") |
        Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
    if (-not $seven) { throw "7-Zip is required for a payload audit; configure SEVENZIP or install 7-Zip." }
    $env:SEVENZIP = $seven
    # The standalone curated checkout has a staged index but deliberately has
    # NO commit and NO private Git parent history. Pin its source using the
    # local index tree SHA rather than asking for an unborn HEAD.
    $gitTree = (& git.exe write-tree).Trim()
    if ($LASTEXITCODE -ne 0 -or $gitTree -notmatch "^[a-f0-9]{40}$") {
        throw "Curated Git index is missing or cannot be hashed."
    }
    $publicPaths = @(& git.exe ls-files)
    if ($publicPaths.Count -lt 415) { throw "Unexpectedly incomplete public-source Git index." }
    $unexpected = @(& git.exe ls-files | Select-String -Pattern '(^assets/|^docs/reference/|\.csv$|\.zip$)')
    if ($unexpected.Count -gt 0) { throw "Original source archive/research path tracked in public checkout." }

    Run "Curated-source assets" "node.exe" @("scripts/m7/check-public-assets.mjs","--phase","source")
    if (-not $SkipInstall) {
        Run "Locked npm install" "npm.cmd" @("ci","--no-audit","--no-fund")
    } elseif (-not (Test-Path -LiteralPath ".\node_modules")) {
        throw "SkipInstall requested without node_modules."
    }
    Run "Dependency licence audit" "node.exe" @("scripts/m6/dependency-licenses.mjs","audit")
    $notices = Join-Path $workDir "THIRD-PARTY-NOTICES.txt"
    Run "Generate embedded third-party notices" "node.exe" @("scripts/m6/dependency-licenses.mjs","notices","--out",$notices)
    if (-not (Test-Path -LiteralPath $notices)) { throw "Third-party notice generator produced no file." }
    if (-not $SkipChecks) {
        Run "Full Windows check:all" "npm.cmd" @("run","check:all")
    }
    # Use a dedicated Cargo target for the Beta installer.
    $target = Join-Path $workDir "cargo-target"
    $env:CARGO_TARGET_DIR = $target
    $expectedName = ("Orbitographer Beta_" + $package.version + "_x64-setup.exe")
    $installer = Join-Path $target ("release\bundle\nsis\" + $expectedName)
    if ($AuditExisting) {
        if (-not (Test-Path -LiteralPath $installer)) {
            throw "AuditExisting requires the existing installer at exactly: $installer"
        }
        Write-Host ("Auditing existing unsigned Beta NSIS without rebuilding: " + $installer) -ForegroundColor Cyan
        # Preserve the original produced installer. All source, notice, asset,
        # executable, NSIS and signature checks still run below.
    } else {
        if (Test-Path -LiteralPath $installer) {
            throw "A Beta installer already exists in the reserved build target; preserve it before rebuilding. Use -AuditExisting for read-only verification."
        }
        Run "Tauri Release + per-user Beta NSIS" "npm.cmd" @("run","tauri","--","build","--config","src-tauri/tauri.beta.conf.json","--bundles","nsis")
    }
    if (-not (Test-Path -LiteralPath $installer)) { throw "Expected Beta installer was not produced: $installer" }
    Run "Approved frontend dist output" "node.exe" @("scripts/m7/check-public-assets.mjs","--phase","dist")
    $reportFile = Join-Path $workDir ("beta-payload-" + $stamp + ".json")
    $extraction = Join-Path $workDir ("extracted-" + $stamp)
    Run "Audit actual NSIS payload, embedded assets and install script" "node.exe" @(
        "scripts/m7/audit-beta-installer.mjs",
        "--installer",$installer,"--target-dir",$target,
        "--work",$extraction,"--notices",$notices,"--report",$reportFile
    )
    $exe = Join-Path $target "release\orbitographer-beta.exe"
    $signatureInstaller = (Get-AuthenticodeSignature -LiteralPath $installer).Status.ToString()
    $signatureExe = (Get-AuthenticodeSignature -LiteralPath $exe).Status.ToString()
    if ($signatureInstaller -ne "NotSigned" -or $signatureExe -ne "NotSigned") {
        throw "Expected unsigned test artifacts; inspect unexpected Authenticode status."
    }
    $devAfter = Snapshot
    if (($devBefore | ConvertTo-Json -Depth 5 -Compress) -ne ($devAfter | ConvertTo-Json -Depth 5 -Compress)) {
        throw "Development or legacy app catalogue metadata changed during build; investigate."
    }
    $payload = Get-Content -Raw -LiteralPath $reportFile | ConvertFrom-Json
    $manifest = [ordered]@{
        schema = 1; status = "LOCAL_BETA_INSTALLER_AUDITED_NOT_RELEASED"; audit_existing = [bool]$AuditExisting
        date_local = (Get-Date -Format "yyyy-MM-dd HH:mm:ss")
        source = [ordered]@{ local_index_tree_sha = $gitTree; tracked_files = $publicPaths.Count; no_commit_history_transferred = $true }
        identity = [ordered]@{ identifier = "dev.orbitographer.beta"; product = "Orbitographer Beta"; executable = "orbitographer-beta.exe" }
        toolchain = [ordered]@{ node = $node; npm = $npm; rustc = (($rust -split [char]10)[0]) }
        installer = [ordered]@{ file = $expectedName; bytes = (Get-Item -LiteralPath $installer).Length; sha256 = Hash $installer; authenticode = $signatureInstaller }
        executable = [ordered]@{ sha256 = Hash $exe; authenticode = $signatureExe }
        notices = [ordered]@{ sha256 = Hash $notices; in_payload = $true }
        payload = [ordered]@{ report = (Split-Path -Leaf $reportFile); embedded = $payload.embedded }
        development_and_alpha_unchanged = $true
        disclaimer = "Review-only test. No public source-licence or installer-release authorization."
    }
    $manifestFile = Join-Path $workDir ("beta-build-" + $stamp + ".json")
    $manifest | ConvertTo-Json -Depth 9 | Set-Content -LiteralPath $manifestFile -Encoding UTF8
    Write-Host ""
    Write-Host "PASS: local UNSIGNED Beta NSIS built; embedded resources audited." -ForegroundColor Green
    Write-Host "Installer: $installer"
    Write-Host ("SHA-256: " + $manifest.installer.sha256)
    Write-Host "Manifest: $manifestFile"
    Write-Host "Not installed, signed, pushed, released or made public."
}
finally {
    if ($null -eq $priorTarget) { Remove-Item Env:\CARGO_TARGET_DIR -ErrorAction SilentlyContinue }
    else { $env:CARGO_TARGET_DIR = $priorTarget }
    if ($null -eq $priorSevenzip) { Remove-Item Env:\SEVENZIP -ErrorAction SilentlyContinue }
    else { $env:SEVENZIP = $priorSevenzip }
    Write-Host ("Beta packaging transcript: " + $log)
    Stop-Transcript | Out-Null
}
