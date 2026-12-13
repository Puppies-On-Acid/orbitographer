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
$priorPrivacyRoots = $env:ORBITOGRAPHER_RELEASE_BUILD_ROOTS
$encodedFlagsSet = $false
$buildRoots = @($repo, $env:USERPROFILE, $env:HOME, $env:CARGO_HOME, $env:RUSTUP_HOME,
    $env:TEMP, $env:TMP, $env:VCToolsInstallDir, $env:WindowsSdkDir, $env:VCINSTALLDIR)

function Write-BuildLine {
    param([string]$Text)
    foreach ($location in ($buildRoots | Where-Object { $_ } | Sort-Object Length -Descending)) {
        $Text = $Text -ireplace [regex]::Escape($location), "<build-root>"
        $Text = $Text -ireplace [regex]::Escape($location.Replace("\", "/")), "<build-root>"
    }
    $Text = $Text -ireplace '(?i)(?<![a-z])[a-z]:[\\/](?!/)[^\s"''<>|]+', '<absolute-path>'
    Add-Content -LiteralPath $log -Value $Text -Encoding UTF8
    Write-Host $Text
}
function Run {
    param([string]$Label, [string]$Exe, [string[]]$Arguments)
    Write-BuildLine ("=== " + $Label + " ===")
    $previousErrorPreference = $ErrorActionPreference
    try {
        # Windows PowerShell treats native stderr as ErrorRecords in pipelines.
        $ErrorActionPreference = "Continue"
        & $Exe @Arguments 2>&1 | ForEach-Object { Write-BuildLine ([string]$_) }
        $result = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorPreference
    }
    if ($result -ne 0) { throw ($Label + " failed (" + $result + ")") }
    Write-BuildLine ("PASS: " + $Label)
}

function Get-ReleaseFlags {
    param($PathMappings)
    # Encoded flags preserve the argument boundaries for paths containing spaces.
    # Cargo gives them precedence over its other flag sources. Refuse unexpected
    # overrides instead of silently ignoring them, and carry through the checked-in flags.
    $overrides = @(Get-ChildItem Env: | Where-Object {
        $_.Name -match '^(RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS|CARGO_BUILD_RUSTFLAGS|CARGO_TARGET_.+_RUSTFLAGS)$'
    })
    if ($overrides.Count) { throw "Remove custom Cargo Rust flag overrides for the qualified Beta build." }
    $homeDir = [Environment]::GetFolderPath("UserProfile")
    $cargoHome = if ($env:CARGO_HOME) { [IO.Path]::GetFullPath($env:CARGO_HOME) } else { Join-Path $homeDir ".cargo" }
    $configs = @((Join-Path $cargoHome "config"), (Join-Path $cargoHome "config.toml"))
    for ($parent = (Get-Item -LiteralPath $repo).Parent; $parent; $parent = $parent.Parent) {
        $configs += @((Join-Path $parent.FullName ".cargo\config"), (Join-Path $parent.FullName ".cargo\config.toml"))
    }
    $configs += Join-Path $repo ".cargo\config"
    foreach ($file in $configs) {
        if ((Test-Path -LiteralPath $file) -and (Get-Content -Raw -LiteralPath $file) -match '(?m)\brustflags\b\s*=') {
            throw "External Cargo configuration sets Rust flags. Use the checked-in Windows flags for release packaging."
        }
    }
    $checkedIn = Get-Content -Raw -LiteralPath (Join-Path $repo ".cargo\config.toml")
    $targetSection = [regex]::Match($checkedIn, '(?m)^\[target\.x86_64-pc-windows-msvc\]\s*\r?\n([^\[]*?(?:^\s*rustflags\s*=\s*)(\[[^\r\n]+\]))')
    if (-not $targetSection.Success) { throw "Cannot read checked-in Windows MSVC compiler flags." }
    $flags = [string[]](ConvertFrom-Json -InputObject $targetSection.Groups[2].Value)
    $flags += @("-C", "link-arg=/PDBALTPATH:%_PDB%")
    foreach ($mapping in $PathMappings) {
        $flags += "--remap-path-prefix=$($mapping.from)=$($mapping.to)"
    }
    return $flags -join [char]31
}
function Hash {
    param([string]$File)
    $stream = [IO.File]::OpenRead($File)
    try {
        $sha256 = [Security.Cryptography.SHA256]::Create()
        try { return [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace("-", "").ToLowerInvariant() }
        finally { $sha256.Dispose() }
    } finally {
        $stream.Dispose()
    }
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
    # Load the Windows signature provider before starting the native build
    # pipelines. Pin it to this PowerShell installation, not a user module.
    Import-Module -Name (Join-Path $PSHOME "Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1")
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
    if ($package.packageManager -notmatch '^npm@([0-9]+\.[0-9]+\.[0-9]+)$') { throw "packageManager must pin an exact npm version." }
    $wantNpm = $Matches[1]
    $wantRust = ([regex]::Match((Get-Content -Raw -LiteralPath ".\rust-toolchain.toml"), 'channel\s*=\s*"([^"]+)"')).Groups[1].Value
    $rustVersion = ([regex]::Match($rust, '(?m)^rustc\s+(\S+)')).Groups[1].Value
    $rustHost = ([regex]::Match($rust, '(?m)^host:\s+(\S+)')).Groups[1].Value
    Write-BuildLine ("Detected toolchains: Node " + $node + ", npm " + $npm +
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
    # Capture one inventory for both compiler arguments and the audit.
    # Its values stay in this process and the audit subprocess.
    # ASCII JSON avoids the native console code page in Windows PowerShell.
    $privateMappingJson = & node.exe --input-type=module -e "import { windowsReleasePathMappings } from './scripts/m7/audit-beta-installer.mjs'; try { const json=JSON.stringify(windowsReleasePathMappings({repo:process.argv[1],targetDir:process.argv[2]})); console.log(json.replace(/[^\x00-\x7f]/g,c=>'\u005cu'+c.charCodeAt(0).toString(16).padStart(4,'0'))); } catch { process.exitCode=1; }" $repo $target
    if ($LASTEXITCODE -ne 0 -or -not $privateMappingJson) { throw "Could not inventory Windows build roots." }
    $pathMappings = ConvertFrom-Json -InputObject $privateMappingJson
    $buildRoots += @($pathMappings | ForEach-Object { $_.from })
    $expectedName = ("Orbitographer Beta_" + $package.version + "_x64-setup.exe")
    $installer = Join-Path $target ("release\bundle\nsis\" + $expectedName)
    if ($AuditExisting) {
        if (-not (Test-Path -LiteralPath $installer)) {
            throw "AuditExisting requires the existing installer at exactly: $installer"
        }
        Write-BuildLine "Auditing existing unsigned Beta NSIS without rebuilding."
        # Preserve the original produced installer. All source, notice, asset,
        # executable, NSIS and signature checks still run below.
    } else {
        if (Test-Path -LiteralPath $installer) {
            throw "A Beta installer already exists in the reserved build target; preserve it before rebuilding. Use -AuditExisting for read-only verification."
        }
        $env:CARGO_ENCODED_RUSTFLAGS = Get-ReleaseFlags $pathMappings
        $encodedFlagsSet = $true
        try {
            Run "Tauri Release + per-user Beta NSIS" "npm.cmd" @("run","tauri","--","build","--config","src-tauri/tauri.beta.conf.json","--bundles","nsis")
        } finally {
            Remove-Item Env:\CARGO_ENCODED_RUSTFLAGS
            $encodedFlagsSet = $false
        }
    }
    if (-not (Test-Path -LiteralPath $installer)) { throw "Expected Beta installer was not produced: $installer" }
    Run "Approved frontend dist output" "node.exe" @("scripts/m7/check-public-assets.mjs","--phase","dist")
    $reportFile = Join-Path $workDir ("beta-payload-" + $stamp + ".json")
    $extraction = Join-Path $workDir ("extracted-" + $stamp)
    $replay = Join-Path $workDir ("audit-replay-" + $stamp)
    $env:ORBITOGRAPHER_RELEASE_BUILD_ROOTS = ConvertTo-Json -InputObject @($pathMappings | ForEach-Object { $_.from }) -Compress
    Run "Audit actual NSIS payload, embedded assets and install script" "node.exe" @(
        "scripts/m7/audit-beta-installer.mjs",
        "--installer",$installer,"--target-dir",$target,
        "--work",$extraction,"--notices",$notices,"--report",$reportFile,"--retain-inputs",$replay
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
        payload = [ordered]@{ report = (Split-Path -Leaf $reportFile); embedded = $payload.embedded;
            privacy = $payload.privacy; replay_inputs = (Split-Path -Leaf $replay) }
        development_and_alpha_unchanged = $true
        disclaimer = "Review-only test. No public source-licence or installer-release authorization."
    }
    $manifestFile = Join-Path $workDir ("beta-build-" + $stamp + ".json")
    $manifest | ConvertTo-Json -Depth 9 | Set-Content -LiteralPath $manifestFile -Encoding UTF8
    Write-BuildLine "PASS: local unsigned Beta installer passed payload and build-privacy verification."
    Write-BuildLine ("Installer SHA-256: " + $manifest.installer.sha256)
    Write-BuildLine ("Manifest: " + (Split-Path -Leaf $manifestFile))
}
catch {
    Write-BuildLine ("FAILED: " + $_.Exception.Message)
    exit 1
}
finally {
    if ($encodedFlagsSet) { Remove-Item Env:\CARGO_ENCODED_RUSTFLAGS -ErrorAction SilentlyContinue }
    if ($null -eq $priorPrivacyRoots) { Remove-Item Env:\ORBITOGRAPHER_RELEASE_BUILD_ROOTS -ErrorAction SilentlyContinue }
    else { $env:ORBITOGRAPHER_RELEASE_BUILD_ROOTS = $priorPrivacyRoots }
    if ($null -eq $priorTarget) { Remove-Item Env:\CARGO_TARGET_DIR -ErrorAction SilentlyContinue }
    else { $env:CARGO_TARGET_DIR = $priorTarget }
    if ($null -eq $priorSevenzip) { Remove-Item Env:\SEVENZIP -ErrorAction SilentlyContinue }
    else { $env:SEVENZIP = $priorSevenzip }
    Write-BuildLine ("Beta packaging log: " + (Split-Path -Leaf $log))
}
