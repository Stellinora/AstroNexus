#Requires -Version 5.1
<#
.SYNOPSIS
  Build an unsigned Windows portable AstroNexus device package (ZIP + windowless launcher).

.DESCRIPTION
  Local/default builds are beta/test artifacts. Official artifacts are reserved for
  GitHub Actions (GITHUB_ACTIONS=true); the workflow passes -Channel official and an
  optional -Release for v* tags. This script does not sign anything.

  The package contains the bundled portable Node.js, the vendored DSH runtime, the current
  device runner, the worker-profile and device-permission seeds, the portable launcher exe,
  package-local data/config/state/log/work directories, README and manifest. The runner is
  launched with node.exe and a JSON ASTRO_DSH_ARGS array; no .cmd shim and no 8.3 short path
  is used. The launcher forces ASTRO_STATE_FILE, DSH_HOME and ASTRO_LOG_FILE inside data/.

  The build work cache lives in -WorkDir (default %TEMP%\astronexus-winbuild) and is reused;
  -ForceRuntime reinstalls DSH/pnpm. The default output is a local beta directory under %TEMP%.
#>
[CmdletBinding()]
param(
    [string]$PackageVersion = '0.1.0',
    [ValidateSet('beta', 'official')]
    [string]$Channel = 'beta',
    [switch]$Release,
    [string]$BuildId = '',
    [string]$SourceRevision = '',
    [string]$NodeVersion = '24.22.3',
    [string]$NodeZipSha256 = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f',
    [string]$DshVersion = '0.3.0-rc.4',
    [string]$DshTarballSha256 = 'b4fb1d441a2249ad0fbfdadbe43962dc9361ec90186921b9c8e93d615ace8382',
    [string]$PnpmVersion = '12.15.0',
    [string]$WorkDir = (Join-Path $env:TEMP 'astronexus-winbuild'),
    [string]$OutDir = (Join-Path $env:TEMP 'astronexus-portable-beta'),
    [string]$SevenZip = '',
    [switch]$ForceRuntime
)

$ErrorActionPreference = 'Stop'

$script:BuildLog = $null
$script:ReadmeTemplate = Join-Path $PSScriptRoot 'README.template.md'
$script:Utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false

function Write-BuildLog {
    param(
        [string]$Message,
        [ValidateSet('INFO', 'WARN', 'ERROR', 'OK')]
        [string]$Level = 'INFO'
    )
    $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fffK'), $Level, $Message
    Write-Host $line
    if ($null -ne $script:BuildLog) {
        try { Add-Content -LiteralPath $script:BuildLog -Value $line -Encoding UTF8 } catch { }
    }
}

function Copy-Tree {
    param([string]$Source, [string]$Destination, [string]$Label)
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
        throw "source directory missing: $Label ($Source)"
    }
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    & robocopy.exe $Source $Destination /E /R:2 /W:2 /NP /NFL /NDL /NJH /NJS /MT:8 | Out-Null
    $code = $LASTEXITCODE
    if ($code -ge 8) { throw "robocopy failed while copying $Label (exit $code)" }
    Write-BuildLog "staged $Label"
}

function Get-Sha256 {
    param([string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Save-Download {
    param([string]$Uri, [string]$Destination)
    $temporary = $Destination + '.download'
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    $ProgressPreference = 'SilentlyContinue'
    Write-BuildLog "downloading $Uri"
    try {
        Invoke-WebRequest -Uri $Uri -OutFile $temporary -UseBasicParsing -ErrorAction Stop
    } catch {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
        throw "download failed: $Uri ($($_.Exception.Message))"
    }
    Move-Item -LiteralPath $temporary -Destination $Destination -Force
}

function Invoke-BuildCommand {
    param(
        [string]$FilePath,
        [string[]]$Arguments,
        [string]$Label
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $FilePath @Arguments 2>&1 | ForEach-Object { Write-BuildLog ([string]$_) }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0) { throw "$Label failed with exit $code" }
    Write-BuildLog "$Label completed" 'OK'
}

function Assert-NoActiveConfigSecrets {
    param([string]$Path)
    $lines = [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)
    foreach ($raw in $lines) {
        $line = $raw.Trim()
        if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
        if ($line -match '^(ASTRO_PAIR_CODE|ASTRO_TOKEN|OPENCODE_API_KEY)=') {
            $equals = $line.IndexOf('=')
            $value = $line.Substring($equals + 1).Trim()
            if (-not [string]::IsNullOrWhiteSpace($value) -and $value -notlike 'REPLACE_WITH_*') {
                throw "the config example contains an active secret-like value for $($line.Substring(0, $equals))"
            }
        }
    }
}

function Select-ChannelBlocks {
    param([string]$Text, [string]$ChannelName)
    if ($ChannelName -eq 'beta') {
        $Text = [regex]::Replace($Text, '(?s)\{\{#OFFICIAL\}\}\r?\n.*?\{\{/OFFICIAL\}\}\r?\n', '')
        $Text = [regex]::Replace($Text, '(?m)^\{\{#BETA\}\}\r?\n', '')
        $Text = [regex]::Replace($Text, '(?m)^\{\{/BETA\}\}\r?\n', '')
    } else {
        $Text = [regex]::Replace($Text, '(?s)\{\{#BETA\}\}\r?\n.*?\{\{/BETA\}\}\r?\n', '')
        $Text = [regex]::Replace($Text, '(?m)^\{\{#OFFICIAL\}\}\r?\n', '')
        $Text = [regex]::Replace($Text, '(?m)^\{\{/OFFICIAL\}\}\r?\n', '')
    }
    return $Text
}

function Get-ReadmeText {
    param([hashtable]$Values, [string]$ChannelName)
    if (-not (Test-Path -LiteralPath $script:ReadmeTemplate -PathType Leaf)) {
        throw "README template is missing: $($script:ReadmeTemplate)"
    }
    $text = [System.IO.File]::ReadAllText($script:ReadmeTemplate, [System.Text.Encoding]::UTF8)
    $text = Select-ChannelBlocks -Text $text -ChannelName $ChannelName
    foreach ($key in $Values.Keys) {
        $text = $text.Replace(('{{' + $key + '}}'), [string]$Values[$key])
    }
    if ($text -match '\{\{[^}]+\}\}') {
        throw 'README template still contains unresolved placeholders'
    }
    return $text
}

function Test-Hex64 {
    param([string]$Value, [string]$Name)
    if ($Value -notmatch '^[0-9a-fA-F]{64}$') { throw "$Name must be a 64-character SHA256 hex string" }
}

try {
    if ($PackageVersion -notmatch '^[0-9A-Za-z][0-9A-Za-z._-]*$') {
        throw "PackageVersion may only contain letters, digits, dot, underscore and hyphen: $PackageVersion"
    }
    if ($Channel -eq 'official' -and $env:GITHUB_ACTIONS -ne 'true') {
        throw 'official package builds are reserved for GitHub Actions (GITHUB_ACTIONS=true); local builds must use -Channel beta'
    }
    if ($Channel -eq 'beta' -and $Release) {
        throw 'local beta/test builds cannot use -Release'
    }
    Test-Hex64 -Value $NodeZipSha256 -Name 'NodeZipSha256'
    Test-Hex64 -Value $DshTarballSha256 -Name 'DshTarballSha256'
    if ([string]::IsNullOrWhiteSpace($WorkDir)) { $WorkDir = Join-Path $env:TEMP 'astronexus-winbuild' }
    if ([string]::IsNullOrWhiteSpace($OutDir)) { $OutDir = Join-Path $env:TEMP 'astronexus-portable-beta' }
    if ([string]::IsNullOrWhiteSpace($BuildId)) { $BuildId = if ($Channel -eq 'beta') { 'local-beta' } else { 'official' } }
    $WorkDir = [System.IO.Path]::GetFullPath($WorkDir)
    $OutDir = [System.IO.Path]::GetFullPath($OutDir)
    New-Item -ItemType Directory -Force -Path $WorkDir, $OutDir | Out-Null
    $script:BuildLog = Join-Path $WorkDir 'build-portable.log'
    [System.IO.File]::WriteAllText($script:BuildLog, '', $script:Utf8NoBom)
    Set-Location -LiteralPath $WorkDir
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
    Write-BuildLog "build start (version $PackageVersion, channel $Channel, node $NodeVersion, dsh $DshVersion, pnpm $PnpmVersion)"

    $isBeta = ($Channel -eq 'beta')
    $isOfficial = -not $isBeta
    $channelSuffix = if ($isBeta) { '-beta' } else { '' }
    $repoRoot = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\..\..')).FullName
    Write-BuildLog "repository root: $repoRoot"

    $sevenZipCandidates = New-Object System.Collections.ArrayList
    if ($SevenZip) { [void]$sevenZipCandidates.Add($SevenZip) }
    if ($env:ProgramFiles) { [void]$sevenZipCandidates.Add((Join-Path $env:ProgramFiles '7-Zip\7z.exe')) }
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    if ($programFilesX86) { [void]$sevenZipCandidates.Add((Join-Path $programFilesX86 '7-Zip\7z.exe')) }
    $sevenZip = $null
    foreach ($candidate in $sevenZipCandidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { $sevenZip = $candidate; break }
    }
    if (-not $sevenZip) { throw '7z.exe not found; install 7-Zip or pass -SevenZip <path>' }
    Write-BuildLog "7-Zip: $sevenZip"

    $nodeZipName = "node-v$NodeVersion-win-x64.zip"
    $nodeDirName = "node-v$NodeVersion-win-x64"
    $nodeZip = Join-Path $WorkDir $nodeZipName
    $nodeDir = Join-Path $WorkDir $nodeDirName
    $runtimeDir = Join-Path $WorkDir 'runtime'
    $vendorDir = Join-Path $repoRoot 'infra\vendor\dsh'
    $tarballName = "deepseek-ai-dsh-$DshVersion.tgz"
    $vendorTarball = Join-Path $vendorDir $tarballName
    $tarballInWork = Join-Path $WorkDir $tarballName
    $runnerSource = Join-Path $repoRoot 'plugin-client\device\runner\runner.mjs'
    $profileSeedSource = Join-Path $repoRoot 'plugin-client\profile-worker'
    $pluginSource = Join-Path $repoRoot 'plugin-client\device-permission'
    $workerBundleSource = Join-Path $repoRoot 'plugin-client\worker-bundle'
    $migrateScriptSource = Join-Path $repoRoot 'infra\docker\profile-migrate.mjs'
    $launcherSource = Join-Path $PSScriptRoot 'launcher\AstroNexusDeviceLauncher.cs'
    $startScriptSource = Join-Path $PSScriptRoot 'start-portable.ps1'
    $configExampleSource = Join-Path $PSScriptRoot 'device.env.example'
    $scriptsSource = Join-Path $PSScriptRoot 'scripts'
    $stageDir = Join-Path $WorkDir 'portable-stage'
    $artifactsDir = Join-Path $WorkDir 'portable-artifacts'
    $packageName = 'AstroNexusDevicePortable'
    $packageRoot = Join-Path $stageDir $packageName

    foreach ($input in @($runnerSource, $startScriptSource, $configExampleSource, $launcherSource, $script:ReadmeTemplate, $profileSeedSource, $pluginSource, $workerBundleSource, $migrateScriptSource, $scriptsSource, $vendorDir)) {
        if (-not (Test-Path -LiteralPath $input)) { throw "missing build input: $input" }
    }
    Assert-NoActiveConfigSecrets -Path $configExampleSource

    # ---- Node.js (pinned zip hash) ---------------------------------------------------------
    if (-not (Test-Path -LiteralPath $nodeZip -PathType Leaf)) {
        Save-Download -Uri "https://nodejs.org/dist/v$NodeVersion/$nodeZipName" -Destination $nodeZip
    }
    $actualNodeZipSha = Get-Sha256 -Path $nodeZip
    if ($actualNodeZipSha -ne $NodeZipSha256.ToLowerInvariant()) {
        Remove-Item -LiteralPath $nodeZip -Force -ErrorAction SilentlyContinue
        throw "Node.js zip hash mismatch: expected $NodeZipSha256, got $actualNodeZipSha"
    }
    Write-BuildLog "Node.js zip verified: $actualNodeZipSha" 'OK'
    if (Test-Path -LiteralPath $nodeDir) {
        $existingNode = Join-Path $nodeDir 'node.exe'
        if (-not (Test-Path -LiteralPath $existingNode -PathType Leaf)) {
            Remove-Item -LiteralPath $nodeDir -Recurse -Force
        } else {
            $existingVersion = (& $existingNode --version | Out-String).Trim()
            if ($existingVersion -ne "v$NodeVersion") { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
        }
    }
    if (-not (Test-Path -LiteralPath $nodeDir -PathType Container)) {
        & $sevenZip x -y "-o$WorkDir" $nodeZip | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "7z failed to extract $nodeZipName (exit $LASTEXITCODE)" }
    }
    $nodeExe = Join-Path $nodeDir 'node.exe'
    $npmCmd = Join-Path $nodeDir 'npm.cmd'
    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { throw 'node.exe not found after extraction' }
    if (-not (Test-Path -LiteralPath $npmCmd -PathType Leaf)) { throw 'npm.cmd not found in the portable Node.js directory' }
    $actualNodeVersion = (& $nodeExe --version | Out-String).Trim()
    if ($actualNodeVersion -ne "v$NodeVersion") { throw "portable Node.js reports $actualNodeVersion, expected v$NodeVersion" }
    $env:PATH = "$nodeDir;$env:PATH"
    $actualNpmVersion = (& $npmCmd --version | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "npm --version failed (exit $LASTEXITCODE)" }
    Write-BuildLog "portable Node.js $actualNodeVersion, npm $actualNpmVersion" 'OK'

    # ---- DSH runtime (vendored tarball; reuse the build cache) -----------------------------
    if (-not (Test-Path -LiteralPath (Join-Path $vendorDir 'SHA256SUMS') -PathType Leaf)) { throw 'missing infra/vendor/dsh/SHA256SUMS' }
    if (-not (Test-Path -LiteralPath $vendorTarball -PathType Leaf)) { throw "missing vendored DSH tarball: $vendorTarball" }
    $vendorSums = Get-Content -LiteralPath (Join-Path $vendorDir 'SHA256SUMS')
    $vendorLine = $vendorSums | Where-Object { $_.Trim().EndsWith($tarballName) } | Select-Object -First 1
    if (-not $vendorLine) { throw "no checksum entry for $tarballName in infra/vendor/dsh/SHA256SUMS" }
    $vendorTarballSha = (($vendorLine -split '\s+')[0]).ToLowerInvariant()
    $actualTarballSha = Get-Sha256 -Path $vendorTarball
    if ($actualTarballSha -ne $vendorTarballSha) {
        throw "vendored DSH tarball hash mismatch against vendor/dsh/SHA256SUMS: expected $vendorTarballSha, got $actualTarballSha"
    }
    if ($actualTarballSha -ne $DshTarballSha256.ToLowerInvariant()) {
        throw "vendored DSH tarball hash mismatch against the pinned input: expected $DshTarballSha256, got $actualTarballSha"
    }
    if ((Test-Path -LiteralPath $tarballInWork) -and ((Get-Sha256 -Path $tarballInWork) -ne $actualTarballSha)) {
        Remove-Item -LiteralPath $tarballInWork -Force
    }
    if (-not (Test-Path -LiteralPath $tarballInWork -PathType Leaf)) {
        Copy-Item -LiteralPath $vendorTarball -Destination $tarballInWork -Force
    }
    Write-BuildLog "vendored DSH tarball verified: $actualTarballSha" 'OK'

    $runtimeDshPackageJson = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\package.json'
    $runtimeDshBin = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
    $runtimePnpmPackageJson = Join-Path $runtimeDir 'node_modules\pnpm\package.json'
    $reuseRuntime = $false
    if ((-not $ForceRuntime) -and (Test-Path -LiteralPath $runtimeDshPackageJson -PathType Leaf) -and (Test-Path -LiteralPath $runtimeDshBin -PathType Leaf) -and (Test-Path -LiteralPath $runtimePnpmPackageJson -PathType Leaf)) {
        try {
            $runtimePackage = Get-Content -LiteralPath $runtimeDshPackageJson -Raw | ConvertFrom-Json
            $runtimePnpmPackage = Get-Content -LiteralPath $runtimePnpmPackageJson -Raw | ConvertFrom-Json
            if (($runtimePackage.version -eq $DshVersion) -and ($runtimePnpmPackage.version -eq $PnpmVersion)) { $reuseRuntime = $true }
        } catch {
            $reuseRuntime = $false
        }
    }
    if ($reuseRuntime) {
        Write-BuildLog "reusing cached DSH runtime in $runtimeDir (use -ForceRuntime to reinstall)" 'WARN'
    } else {
        if (Test-Path -LiteralPath $runtimeDir) { Remove-Item -LiteralPath $runtimeDir -Recurse -Force }
        New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
        $allowScripts = '@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs'
        $npmArguments = @(
            'install', '-g', '--no-fund', '--no-audit',
            "--allow-scripts=$allowScripts",
            '--prefix', $runtimeDir,
            '--registry', 'https://registry.npmjs.org/',
            $tarballInWork,
            "pnpm@$PnpmVersion"
        )
        Write-BuildLog 'installing @deepseek-ai/dsh into the build-local npm prefix; this can take several minutes and needs registry.npmjs.org'
        Invoke-BuildCommand -FilePath $npmCmd -Arguments $npmArguments -Label 'npm install @deepseek-ai/dsh'
    }
    if (-not (Test-Path -LiteralPath $runtimeDshBin -PathType Leaf)) { throw "DSH CLI not found after install: $runtimeDshBin" }
    $installedDshVersion = (& $nodeExe $runtimeDshBin --version | Out-String).Trim()
    if ($installedDshVersion -ne $DshVersion) {
        throw "dsh --version reports '$installedDshVersion', expected $DshVersion (use -ForceRuntime if the cache is stale)"
    }
    if (-not (Test-Path -LiteralPath $runtimePnpmPackageJson -PathType Leaf)) { throw 'pnpm was not installed into the runtime prefix' }
    $installedPnpmVersion = (Get-Content -LiteralPath $runtimePnpmPackageJson -Raw | ConvertFrom-Json).version
    if ($installedPnpmVersion -ne $PnpmVersion) { throw "pnpm version is '$installedPnpmVersion', expected $PnpmVersion" }
    Write-BuildLog "DSH runtime verified: dsh --version = $installedDshVersion, pnpm = $installedPnpmVersion" 'OK'

    $nativeScript = @'
const { createRequire } = require('node:module');
const req = createRequire(process.argv[1]);
for (const name of ['node-pty', 'koffi']) {
  try { req(name); process.stdout.write(name + '=ok\n'); }
  catch (error) { process.stdout.write(name + '=fail ' + String((error && error.message) || error).split('\n')[0] + '\n'); }
}
'@
    $nativeOutput = @()
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $nativeOutput = & $nodeExe -e $nativeScript $runtimeDshPackageJson 2>&1
        $nativeCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($nativeCode -ne 0) { throw "native dependency check could not run (exit $nativeCode): $($nativeOutput -join ' ')" }
    $nativeFailed = $false
    foreach ($line in $nativeOutput) {
        $text = ([string]$line).Trim()
        Write-BuildLog "native: $text"
        if ($text -match '=fail') { $nativeFailed = $true }
    }
    if ($nativeFailed) { throw 'a Windows native dependency (node-pty/koffi) failed to load' }
    if (Test-Path -LiteralPath (Join-Path $runtimeDir 'node_modules\@astronexus')) {
        throw 'DSH runtime unexpectedly contains @astronexus packages'
    }
    Write-BuildLog 'native dependencies load and the runtime contains no cloud bundle' 'OK'

    # ---- stage ----------------------------------------------------------------------------
    if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $stageDir, $packageRoot | Out-Null
    foreach ($dir in @('bin', 'app\profile-worker', 'app\device-permission', 'app\worker-bundle', 'data\config', 'data\state', 'data\logs', 'data\work', 'data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-plugin-device-permission', 'data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-worker-bundle', 'scripts')) {
        New-Item -ItemType Directory -Force -Path (Join-Path $packageRoot $dir) | Out-Null
    }
    Copy-Tree -Source $nodeDir -Destination (Join-Path $packageRoot 'node') -Label 'Node.js runtime'
    Copy-Tree -Source $runtimeDir -Destination (Join-Path $packageRoot 'runtime') -Label 'DSH runtime'
    Copy-Item -LiteralPath $runnerSource -Destination (Join-Path $packageRoot 'app\runner.mjs') -Force
    Copy-Item -LiteralPath $migrateScriptSource -Destination (Join-Path $packageRoot 'app\profile-migrate.mjs') -Force
    Copy-Tree -Source $workerBundleSource -Destination (Join-Path $packageRoot 'app\worker-bundle') -Label 'worker bundle'
    Copy-Tree -Source $workerBundleSource -Destination (Join-Path $packageRoot 'data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-worker-bundle') -Label 'worker bundle seed'
    foreach ($file in @('package.json', 'cordis.patch.yml')) {
        Copy-Item -LiteralPath (Join-Path $profileSeedSource $file) -Destination (Join-Path $packageRoot "app\profile-worker\$file") -Force
        Copy-Item -LiteralPath (Join-Path $profileSeedSource $file) -Destination (Join-Path $packageRoot "data\dsh-home\profiles\worker\$file") -Force
    }
    $profilePackage = Get-Content -LiteralPath (Join-Path $packageRoot 'app\profile-worker\package.json') -Raw | ConvertFrom-Json
    $workerBundles = @($profilePackage.dsh.profile.bundles)
    if ($workerBundles -contains '@astronexus/dsh-bundle') { throw 'worker profile unexpectedly depends on the cloud bundle' }
    if (-not ($workerBundles -contains '@astronexus/dsh-worker-bundle')) { throw 'worker profile is missing the managed worker bundle layer' }
    foreach ($file in @('package.json', 'index.js')) {
        Copy-Item -LiteralPath (Join-Path $pluginSource $file) -Destination (Join-Path $packageRoot "app\device-permission\$file") -Force
        Copy-Item -LiteralPath (Join-Path $pluginSource $file) -Destination (Join-Path $packageRoot "data\dsh-home\profiles\worker\node_modules\@astronexus\dsh-plugin-device-permission\$file") -Force
    }
    Copy-Item -LiteralPath $startScriptSource -Destination (Join-Path $packageRoot 'bin\start-portable.ps1') -Force
    foreach ($file in @('diagnose.ps1', 'stop.ps1', 'enable-login-start.ps1', 'disable-login-start.ps1')) {
        $source = Join-Path $scriptsSource $file
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "missing helper script: $source" }
        Copy-Item -LiteralPath $source -Destination (Join-Path $packageRoot "scripts\$file") -Force
    }
    Copy-Item -LiteralPath $configExampleSource -Destination (Join-Path $packageRoot 'data\config\device.env.example') -Force
    Copy-Item -LiteralPath $configExampleSource -Destination (Join-Path $packageRoot 'data\config\device.env') -Force

    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) {
        $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
    }
    if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) { throw 'csc.exe (.NET Framework 4.x) was not found' }
    $launcherExe = Join-Path $packageRoot 'bin\AstroNexusDevice.exe'
    $cscArgs = @('/nologo', '/optimize+', '/target:winexe', '/platform:x64', '/r:System.dll', ("/out:" + $launcherExe), $launcherSource)
    Invoke-BuildCommand -FilePath $csc -Arguments $cscArgs -Label 'compile AstroNexusDevice.exe'
    if (-not (Test-Path -LiteralPath $launcherExe -PathType Leaf)) { throw 'launcher exe was not produced' }

    $runnerSha = Get-Sha256 -Path (Join-Path $packageRoot 'app\runner.mjs')
    $buildTimeUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $sourceRevisionDisplay = if ([string]::IsNullOrWhiteSpace($SourceRevision)) { 'local (not a commit)' } else { $SourceRevision }
    $provenance = if ($isBeta) { 'local build script (not GitHub Actions)' } else { 'GitHub Actions (windows-latest)' }
    $readmeValues = @{
        PACKAGE_VERSION = $PackageVersion
        CHANNEL = $Channel
        OFFICIAL_FLAG = if ($isOfficial) { 'Yes' } else { 'No' }
        TEST_FLAG = if ($isBeta) { 'Yes' } else { 'No' }
        RELEASE_FLAG = if ($Release) { 'Yes' } else { 'No' }
        BUILD_TIME_UTC = $buildTimeUtc
        BUILD_ID = $BuildId
        BUILD_PROVENANCE = $provenance
        SOURCE_REVISION = $sourceRevisionDisplay
        NODE_VERSION = $NodeVersion
        DSH_VERSION = $DshVersion
        PNPM_VERSION = $PnpmVersion
        RUNNER_SHA256 = $runnerSha
    }
    $insideReadme = Get-ReadmeText -Values $readmeValues -ChannelName $Channel
    $readmePath = Join-Path $packageRoot 'README.md'
    [System.IO.File]::WriteAllText($readmePath, $insideReadme + [Environment]::NewLine, $script:Utf8NoBom)
    $insideReadmeSha = Get-Sha256 -Path $readmePath

    # ---- manifest -------------------------------------------------------------------------
    $hashFilePaths = @(
        'bin/AstroNexusDevice.exe',
        'bin/start-portable.ps1',
        'node/node.exe',
        'runtime/node_modules/@deepseek-ai/dsh/package.json',
        'app/runner.mjs',
        'app/profile-worker/package.json',
        'app/profile-worker/cordis.patch.yml',
        'app/device-permission/package.json',
        'app/device-permission/index.js',
        'app/worker-bundle/package.json',
        'app/worker-bundle/cordis.patch.yml',
        'app/worker-bundle/lib/index.js',
        'app/profile-migrate.mjs',
        'data/config/device.env.example',
        'data/dsh-home/profiles/worker/package.json',
        'data/dsh-home/profiles/worker/cordis.patch.yml',
        'data/dsh-home/profiles/worker/node_modules/@astronexus/dsh-plugin-device-permission/package.json',
        'data/dsh-home/profiles/worker/node_modules/@astronexus/dsh-plugin-device-permission/index.js',
        'data/dsh-home/profiles/worker/node_modules/@astronexus/dsh-worker-bundle/package.json',
        'data/dsh-home/profiles/worker/node_modules/@astronexus/dsh-worker-bundle/cordis.patch.yml',
        'data/dsh-home/profiles/worker/node_modules/@astronexus/dsh-worker-bundle/lib/index.js',
        'scripts/diagnose.ps1',
        'scripts/stop.ps1',
        'scripts/enable-login-start.ps1',
        'scripts/disable-login-start.ps1',
        'README.md'
    )
    $fileEntries = @()
    foreach ($relative in $hashFilePaths) {
        $full = Join-Path $packageRoot ($relative -replace '/', '\')
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw "manifest file missing from package: $relative" }
        $fileEntries += [ordered]@{ path = $relative; sha256 = (Get-Sha256 -Path $full) }
    }
    $manifest = [ordered]@{
        schemaVersion = 1
        name = $packageName
        packageVersion = $PackageVersion
        channel = $Channel
        official = $isOfficial
        test = $isBeta
        release = [bool]$Release
        signed = $false
        signature = $null
        note = if ($isBeta) { 'Local beta/test build; not a production release.' } else { 'Official CI build; unsigned.' }
        platform = 'win32-x64'
        entry = 'bin/AstroNexusDevice.exe'
        buildId = $BuildId
        sourceRevision = $SourceRevision
        builtAtUtc = $buildTimeUtc
        components = [ordered]@{
            node = $NodeVersion
            npm = $actualNpmVersion
            dsh = $DshVersion
            pnpm = $PnpmVersion
            runner = [ordered]@{
                source = 'plugin-client/device/runner/runner.mjs'
                sha256 = $runnerSha
            }
        }
        sources = [ordered]@{
            nodeZip = [ordered]@{ name = $nodeZipName; sha256 = $actualNodeZipSha }
            dshTarball = [ordered]@{ name = $tarballName; sha256 = $actualTarballSha }
        }
        state = [ordered]@{
            dataRoot = 'data'
            config = 'data/config/device.env'
            configExample = 'data/config/device.env.example'
            deviceState = 'data/state/device.json'
            dshHome = 'data/dsh-home'
            runnerLog = 'data/logs/runner.log'
            launcherLog = 'data/logs/launcher.log'
            workDir = 'data/work'
        }
        profile = 'worker'
        plugin = 'astronexus-device-permission'
        launcher = 'bin/AstroNexusDevice.exe'
        files = $fileEntries
    }
    $manifestText = ($manifest | ConvertTo-Json -Depth 12) + "`n"
    $manifestPath = Join-Path $packageRoot 'manifest.json'
    [System.IO.File]::WriteAllText($manifestPath, $manifestText, $script:Utf8NoBom)
    $insideManifestSha = Get-Sha256 -Path $manifestPath
    Write-BuildLog "package README sha256 $insideReadmeSha; manifest sha256 $insideManifestSha" 'OK'

    # ---- artifacts ------------------------------------------------------------------------
    if (Test-Path -LiteralPath $artifactsDir) { Remove-Item -LiteralPath $artifactsDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $artifactsDir | Out-Null
    $zipName = "AstroNexusDevicePortable-$PackageVersion$channelSuffix-win-x64-unsigned.zip"
    $manifestOutName = "AstroNexusDevicePortable-$PackageVersion$channelSuffix-win-x64-unsigned.manifest.json"
    $zipPath = Join-Path $artifactsDir $zipName
    $sevenZipOut = Join-Path $artifactsDir '7z-zip.log'
    $sevenZipErr = Join-Path $artifactsDir '7z-zip.err.log'
    Write-BuildLog "creating $zipName with 7-Zip"
    Push-Location -LiteralPath $stageDir
    try {
        $previous = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & $sevenZip a -tzip -mx=5 -mmt=on $zipPath $packageName 1> $sevenZipOut 2> $sevenZipErr
            $zipCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $previous
        }
    } finally {
        Pop-Location
    }
    if ($zipCode -ne 0) { throw "7z failed to create the ZIP (exit $zipCode; see $sevenZipErr)" }
    if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) { throw 'the ZIP artifact was not produced' }
    $zipSha = Get-Sha256 -Path $zipPath
    $zipInfo = Get-Item -LiteralPath $zipPath
    Copy-Item -LiteralPath $manifestPath -Destination (Join-Path $artifactsDir $manifestOutName) -Force
    $manifestOutPath = Join-Path $artifactsDir $manifestOutName
    $manifestOutSha = Get-Sha256 -Path $manifestOutPath
    $manifestOutInfo = Get-Item -LiteralPath $manifestOutPath

    $outsideReadme = Get-ReadmeText -Values $readmeValues -ChannelName $Channel
    $artifactSection = @(
        ''
        '## Artifacts'
        ''
        '| File | Size (bytes) | SHA256 |'
        '| --- | --- | --- |'
        ('| `' + $zipName + '` | ' + $zipInfo.Length + ' | `' + $zipSha + '` |')
        ('| `' + $manifestOutName + '` | ' + $manifestOutInfo.Length + ' | `' + $manifestOutSha + '` |')
        ''
        '`SHA256SUMS` also includes the SHA256 of this README.'
    ) -join [Environment]::NewLine
    $readmeOutPath = Join-Path $artifactsDir 'README.md'
    [System.IO.File]::WriteAllText($readmeOutPath, $outsideReadme + [Environment]::NewLine + $artifactSection + [Environment]::NewLine, $script:Utf8NoBom)
    $readmeOutSha = Get-Sha256 -Path $readmeOutPath
    $sumsText = ($zipSha + '  ' + $zipName + [Environment]::NewLine + $manifestOutSha + '  ' + $manifestOutName + [Environment]::NewLine + $readmeOutSha + '  README.md' + [Environment]::NewLine)
    [System.IO.File]::WriteAllText((Join-Path $artifactsDir 'SHA256SUMS'), $sumsText, $script:Utf8NoBom)
    $sumsPath = Join-Path $artifactsDir 'SHA256SUMS'

    # Replace only artifacts from this package family in the destination directory.
    Get-ChildItem -LiteralPath $OutDir -File -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -match '^AstroNexusDevicePortable-' -or $_.Name -in @('README.md', 'SHA256SUMS')
    } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
    foreach ($file in @($zipName, $manifestOutName, 'README.md', 'SHA256SUMS')) {
        Copy-Item -LiteralPath (Join-Path $artifactsDir $file) -Destination (Join-Path $OutDir $file) -Force
    }

    Write-BuildLog "artifact: $zipName ($([math]::Round($zipInfo.Length / 1MB, 1)) MB)" 'OK'
    Write-BuildLog "sha256:   $zipSha" 'OK'
    Write-BuildLog "manifest: $manifestOutName (sha256 $manifestOutSha)" 'OK'
    Write-BuildLog "out dir:  $OutDir"
    Write-BuildLog 'build complete' 'OK'
    exit 0
} catch {
    Write-BuildLog "BUILD FAILED: $($_.Exception.Message)" 'ERROR'
    exit 1
}
