#Requires -Version 5.1
<#
.SYNOPSIS
  Headless verification of a built AstroNexus Windows portable artifact directory.

.DESCRIPTION
  Verifies SHA256SUMS, extracts the ZIP with 7-Zip into a temporary directory, checks the
  package manifest and required files, runs the bundled Node/DSH CLI and the worker profile
  composition, and calls bin\start-portable.ps1 -Check with a temporary test config. It never
  launches the GUI entry point, never starts the normal supervisor, and never contacts a cloud.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ZipPath,
    [string]$ExpectedChannel = '',
    [switch]$ExpectedRelease,
    [string]$SevenZip = ''
)

$ErrorActionPreference = 'Stop'

$zip = (Resolve-Path -LiteralPath $ZipPath).ProviderPath
$zipDirectory = Split-Path -Parent $zip
$zipName = Split-Path -Leaf $zip
$tempBase = Join-Path ([System.IO.Path]::GetTempPath()) ('astronexus-portable-verify-' + [Guid]::NewGuid().ToString('N'))
$extractDir = Join-Path $tempBase 'extract'
$logDir = Join-Path $tempBase 'logs'
$extractDir = [System.IO.Path]::GetFullPath($extractDir)
$logDir = [System.IO.Path]::GetFullPath($logDir)

function Write-VerifyLog {
    param([string]$Message)
    Write-Host ('[verify] ' + $Message)
}

function Get-Sha256 {
    param([string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Find-SevenZip {
    $candidates = New-Object System.Collections.ArrayList
    if ($SevenZip) { [void]$candidates.Add($SevenZip) }
    if ($env:ProgramFiles) { [void]$candidates.Add((Join-Path $env:ProgramFiles '7-Zip\7z.exe')) }
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    if ($programFilesX86) { [void]$candidates.Add((Join-Path $programFilesX86 '7-Zip\7z.exe')) }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    return $null
}

function Assert-RequiredFile {
    param([string]$Path, [string]$Label)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw ('required package file is missing: ' + $Label)
    }
}

try {
    New-Item -ItemType Directory -Force -Path $tempBase, $extractDir, $logDir | Out-Null
    New-Item -ItemType Directory -Force -Path $extractDir | Out-Null

    $sumsPath = Join-Path $zipDirectory 'SHA256SUMS'
    if (-not (Test-Path -LiteralPath $sumsPath -PathType Leaf)) {
        throw ('SHA256SUMS is missing beside the artifact: ' + $sumsPath)
    }
    $sumsLines = Get-Content -LiteralPath $sumsPath
    $zipListed = $false
    $sumCount = 0
    foreach ($raw in $sumsLines) {
        $line = $raw.Trim()
        if ($line.Length -eq 0) { continue }
        if ($line -notmatch '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
            throw ('invalid SHA256SUMS line: ' + $line)
        }
        $expected = $matches[1].ToLowerInvariant()
        $name = $matches[2].Trim()
        if ([System.IO.Path]::IsPathRooted($name)) {
            throw ('SHA256SUMS contains an absolute path: ' + $name)
        }
        $target = Join-Path $zipDirectory $name
        if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
            throw ('SHA256SUMS entry is missing: ' + $name)
        }
        $actual = Get-Sha256 -Path $target
        if ($actual -ne $expected) {
            throw ('SHA256 mismatch for ' + $name)
        }
        if ($name -ieq $zipName) { $zipListed = $true }
        $sumCount++
    }
    if ($sumCount -eq 0) { throw 'SHA256SUMS has no entries' }
    if (-not $zipListed) { throw ('SHA256SUMS does not list ' + $zipName) }
    Write-VerifyLog ('SHA256SUMS verified for ' + $sumCount + ' file(s)')

    $sevenZip = Find-SevenZip
    if (-not $sevenZip) { throw '7z.exe was not found; install 7-Zip or pass -SevenZip' }
    $extractLog = Join-Path $logDir '7z-extract.log'
    $extractErr = Join-Path $logDir '7z-extract.err.log'
    Write-VerifyLog ('extracting ' + $zipName + ' with 7z')
    & $sevenZip x -y -bso0 -bsp0 ('-o' + $extractDir) $zip 1> $extractLog 2> $extractErr
    if ($LASTEXITCODE -ne 0) {
        $detail = ''
        if (Test-Path -LiteralPath $extractErr) { $detail = ((Get-Content -LiteralPath $extractErr -Raw -ErrorAction SilentlyContinue) | Out-String).Trim() }
        throw ('7z extraction failed (exit ' + $LASTEXITCODE + '): ' + $detail)
    }

    $packageRoot = Join-Path $extractDir 'AstroNexusDevicePortable'
    if (-not (Test-Path -LiteralPath $packageRoot -PathType Container)) {
        throw 'the ZIP does not contain the top-level AstroNexusDevicePortable folder'
    }

    $manifestPath = Join-Path $packageRoot 'manifest.json'
    Assert-RequiredFile -Path $manifestPath -Label 'manifest.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace([string]$manifest.packageVersion)) { throw 'manifest.packageVersion is empty' }
    if ([string]::IsNullOrWhiteSpace([string]$manifest.channel)) { throw 'manifest.channel is empty' }
    if ([bool]$manifest.signed) { throw 'manifest.signed is not false; unsigned builds must not claim a signature' }
    if ($ExpectedChannel -and ([string]$manifest.channel -ne $ExpectedChannel)) {
        throw ('manifest.channel is ' + [string]$manifest.channel + ', expected ' + $ExpectedChannel)
    }
    if ($ExpectedRelease -and -not [bool]$manifest.release) {
        throw 'manifest.release is false, expected a tag release'
    }

    $required = @(
        'bin\AstroNexusDevice.exe',
        'bin\start-portable.ps1',
        'node\node.exe',
        'runtime\node_modules\@deepseek-ai\dsh\lib\bin.js',
        'app\runner.mjs',
        'app\profile-worker\package.json',
        'app\profile-worker\cordis.patch.yml',
        'app\device-permission\package.json',
        'app\device-permission\index.js',
        'app\worker-bundle\package.json',
        'app\worker-bundle\cordis.patch.yml',
        'app\worker-bundle\lib\index.js',
        'app\profile-migrate.mjs',
        'data\config\device.env',
        'data\config\device.env.example',
        'data\dsh-home\profiles\worker\package.json',
        'data\dsh-home\profiles\worker\cordis.patch.yml',
        'data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-plugin-device-permission\package.json',
        'data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-plugin-device-permission\index.js',
        'data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-worker-bundle\package.json',
        'scripts\diagnose.ps1',
        'scripts\stop.ps1',
        'scripts\enable-login-start.ps1',
        'scripts\disable-login-start.ps1'
    )
    foreach ($relative in $required) {
        Assert-RequiredFile -Path (Join-Path $packageRoot $relative) -Label $relative
    }
    Write-VerifyLog ('package ' + [string]$manifest.packageVersion + ' channel=' + [string]$manifest.channel + ' official=' + [string]$manifest.official + ' signed=' + [string]$manifest.signed)

    $nodeExe = Join-Path $packageRoot 'node\node.exe'
    $dshBin = Join-Path $packageRoot 'runtime\node_modules\@deepseek-ai\dsh\lib\bin.js'
    $dshHome = Join-Path $packageRoot 'data\dsh-home'
    $previousDshHome = $env:DSH_HOME
    try {
        $env:DSH_HOME = $dshHome
        $nodeVersion = (& $nodeExe --version | Out-String).Trim()
        if ($LASTEXITCODE -ne 0) { throw 'node --version failed' }
        $dshVersion = (& $nodeExe $dshBin --version | Out-String).Trim()
        if ($LASTEXITCODE -ne 0) { throw 'dsh --version failed' }
        if ($nodeVersion -ne ('v' + [string]$manifest.components.node)) {
            throw ('node version is ' + $nodeVersion + ', expected v' + [string]$manifest.components.node)
        }
        if ($dshVersion -ne [string]$manifest.components.dsh) {
            throw ('dsh version is ' + $dshVersion + ', expected ' + [string]$manifest.components.dsh)
        }
        Write-VerifyLog ('node ' + $nodeVersion + ', dsh ' + $dshVersion)

        $dumpOut = Join-Path $logDir 'dump-config.out.yml'
        $dumpErr = Join-Path $logDir 'dump-config.err.log'
        & $nodeExe $dshBin --profile worker --dump-config 1> $dumpOut 2> $dumpErr
        if ($LASTEXITCODE -ne 0) {
            $detail = ''
            if (Test-Path -LiteralPath $dumpErr) { $detail = ((Get-Content -LiteralPath $dumpErr -Raw -ErrorAction SilentlyContinue) | Out-String).Trim() }
            throw ('worker --dump-config failed (exit ' + $LASTEXITCODE + '): ' + $detail)
        }
        $dumpText = Get-Content -LiteralPath $dumpOut -Raw
        if ($dumpText -notmatch 'astronexus-device-permission') { throw 'worker config does not contain astronexus-device-permission' }
        if ($dumpText -notmatch 'headless-runner') { throw 'worker config does not contain headless-runner' }
        if ($dumpText -notmatch 'execution worker') { throw 'worker config does not contain the worker bundle persona' }
        Write-VerifyLog 'worker profile composes with headless-runner, astronexus-device-permission and the worker bundle persona'
    } finally {
        if ($null -eq $previousDshHome) {
            [System.Environment]::SetEnvironmentVariable('DSH_HOME', $null, 'Process')
        } else {
            $env:DSH_HOME = $previousDshHome
        }
    }

    $testConfig = @(
        'ASTRO_EXECUTOR_URL=https://example.invalid/_astronexus/executor'
        'ASTRO_TOKEN=verification-test-token-not-real'
        'ASTRO_AGENT_ID=verification-test-agent'
        'ASTRO_RUNNER_VERSION=0.1.0'
        'ASTRO_HEALTH_INTERVAL_MS=30000'
    ) -join [Environment]::NewLine
    $configPath = Join-Path $packageRoot 'data\config\device.env'
    [System.IO.File]::WriteAllText($configPath, $testConfig + [Environment]::NewLine, (New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false))

    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $checkOut = Join-Path $logDir 'check.out.log'
    $checkErr = Join-Path $logDir 'check.err.log'
    & $powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $packageRoot 'bin\start-portable.ps1') -Check 1> $checkOut 2> $checkErr
    $checkCode = $LASTEXITCODE
    if ($checkCode -ne 0) {
        $outText = if (Test-Path -LiteralPath $checkOut) { (Get-Content -LiteralPath $checkOut -Raw -ErrorAction SilentlyContinue) } else { '' }
        $errText = if (Test-Path -LiteralPath $checkErr) { (Get-Content -LiteralPath $checkErr -Raw -ErrorAction SilentlyContinue) } else { '' }
        throw ('start-portable.ps1 -Check failed (exit ' + $checkCode + '): ' + $outText + ' ' + $errText)
    }
    $checkText = Get-Content -LiteralPath $checkOut -Raw -ErrorAction SilentlyContinue
    if ($checkText) { Write-Host $checkText.TrimEnd() }
    $checkLogPath = Join-Path $packageRoot 'data\logs\launcher.log'
    if (-not (Test-Path -LiteralPath $checkLogPath -PathType Leaf)) { throw 'launcher.log was not written by -Check' }
    $checkLog = Get-Content -LiteralPath $checkLogPath -Raw
    if ($checkLog -notmatch 'check: configuration ready') { throw 'start-portable.ps1 -Check did not report configuration ready' }
    Write-VerifyLog 'start-portable.ps1 -Check passed with a temporary test config'

    Write-VerifyLog 'headless verification passed'
    exit 0
} catch {
    Write-Host ('VERIFY FAILED: ' + $_.Exception.Message)
    exit 1
} finally {
    if (Test-Path -LiteralPath $tempBase) {
        try { Remove-Item -LiteralPath $tempBase -Recurse -Force -ErrorAction Stop } catch { }
    }
}
