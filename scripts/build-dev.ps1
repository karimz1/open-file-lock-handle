# Build the desktop app and optionally package it for Windows.
# Usage (works under the default Windows execution policy):
#   powershell -ExecutionPolicy Bypass -File scripts\build-dev.ps1 [-Installer] [-Portable] [-Version 1.0.0-rc.1] [-SkipNpmCi] [-Run]
# Also runs in pwsh.
[CmdletBinding()]
param(
    [switch] $Run,
    [switch] $SkipNpmCi,
    [switch] $Installer,
    [switch] $Portable,
    [string] $Version
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

function Test-RequiredCommand {
    param([Parameter(Mandatory)] [string] $Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "missing required tool: $Name. Install Node.js, npm, and the Rust toolchain from docs/development.md, then retry."
    }
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory)] [scriptblock] $Command,
        [Parameter(Mandatory)] [string] $Message
    )
    & $Command
    if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "$Message (exit $LASTEXITCODE)"
    }
}

Test-RequiredCommand node
Test-RequiredCommand npm
Test-RequiredCommand cargo
Invoke-Checked { node --version | Out-Null } "Node.js is not active. If you use nvm, select an installed version with nvm use <version>"

$commit = $env:OFLH_BUILD_COMMIT
if (-not $commit -and (Get-Command git -ErrorAction SilentlyContinue)) {
    git -C $Root rev-parse --is-inside-work-tree 1>$null 2>$null
    if ($LASTEXITCODE -eq 0) {
        $commit = (git -C $Root rev-parse --short HEAD).Trim()
        $status = git -C $Root status --porcelain
        if ($status) {
            $commit = "$commit-dirty"
        }
    }
}
if ($commit) {
    $env:OFLH_BUILD_COMMIT = $commit
    Write-Host "building OFLH desktop at commit $commit"
} else {
    Write-Host "building OFLH desktop (commit hash unavailable)"
}

$ui = Join-Path $Root 'crates/oflh-desktop/ui'
$target = Join-Path $Root 'target'
$lockPath = Join-Path $target 'build-dev.lock'
New-Item -ItemType Directory -Force -Path $target | Out-Null
$originalTargetDir = $env:CARGO_TARGET_DIR
if ($originalTargetDir) {
    $target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($originalTargetDir)
}
$release = Join-Path $target 'release'
$exe = Join-Path $release 'oflh-desktop.exe'
$config = $null
$configArgs = @()
$originalVersion = $env:OFLH_VERSION
$buildVersion = if ($Version) { $Version -creplace '^v', '' } else { $originalVersion }

# The frontend dependencies are shared even when builds use different Cargo target directories.
try {
    $buildLock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::Write, [IO.FileShare]::None)
} catch [IO.IOException] {
    if (($_.Exception.HResult -band 0xffff) -in 32, 33) {
        throw "Another build-dev.ps1 build is running in this checkout. Wait for it to finish before retrying."
    }
    throw
}
try {
    if (-not $SkipNpmCi) {
        Invoke-Checked { npm --prefix $ui ci } "npm ci failed"
    } elseif (-not (Test-Path (Join-Path $ui 'node_modules'))) {
        throw "node_modules is missing; run without -SkipNpmCi"
    }

    if ($originalTargetDir) {
        $env:CARGO_TARGET_DIR = $target
    }
    if ($Installer -or $buildVersion) {
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        $config = Join-Path $target ("build-dev-" + [guid]::NewGuid() + ".tauri.json")
        $overrides = @{}
        if ($buildVersion) {
            $env:OFLH_VERSION = $buildVersion
            $overrides.version = $buildVersion
        }
        if ($Installer -and -not $env:TAURI_SIGNING_PRIVATE_KEY) {
            $overrides.bundle = @{ createUpdaterArtifacts = $false }
        }
        [IO.File]::WriteAllText($config, ($overrides | ConvertTo-Json -Compress))
        $configArgs = @('--config', $config)
    }

    Invoke-Checked {
        npm --prefix $ui run tauri -- build --no-bundle @configArgs -- --locked
    } "desktop build failed"
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
        throw "expected $exe after a successful build"
    }
    if ($buildVersion) {
        # Drain stdout so Windows PowerShell waits for the GUI executable to exit.
        $versionOutput = @(& $exe --version | Out-String -Stream)
        $reportedVersion = if ($versionOutput.Count) { $versionOutput[0] } else { '' }
        if ($LASTEXITCODE -ne 0 -or $reportedVersion -cne "oflh-desktop $buildVersion") {
            throw "expected oflh-desktop $buildVersion; found $reportedVersion"
        }
    }
    Write-Host "built $exe"

    if ($Installer) {
        Invoke-Checked {
            npm --prefix $ui run tauri -- bundle --bundles nsis --no-binary-patching @configArgs
        } "NSIS packaging failed"
    }
    if ($Portable) {
        $portableDir = Join-Path $release 'bundle/portable'
        New-Item -ItemType Directory -Force -Path $portableDir | Out-Null
        $archive = Join-Path $portableDir 'oflh-desktop-portable.zip'
        $stagedArchive = Join-Path $portableDir ("portable-" + [guid]::NewGuid() + ".zip")
        try {
            Invoke-Checked {
                cargo xtask package-portable --binary $exe --output $stagedArchive
            } "portable packaging failed"
            Move-Item -LiteralPath $stagedArchive -Destination $archive -Force
        } finally {
            if (Test-Path -LiteralPath $stagedArchive) {
                Remove-Item -LiteralPath $stagedArchive
            }
        }
        Write-Host "built $archive"
    }
} finally {
    $buildLock.Dispose()
    $env:CARGO_TARGET_DIR = $originalTargetDir
    $env:OFLH_VERSION = $originalVersion
    if ($config -and (Test-Path -LiteralPath $config)) {
        Remove-Item -LiteralPath $config
    }
}
if ($Run) {
    & $exe
    if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "oflh-desktop exited with $LASTEXITCODE"
    }
}
