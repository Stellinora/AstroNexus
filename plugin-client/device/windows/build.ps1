#requires -Version 5.1
<#
.SYNOPSIS
  Build the unsigned AstroNexus Windows device installer prototype.

.DESCRIPTION
  Produces AstroNexusDeviceSetup-<PackageVersion>-win-x64.exe in -OutDir. The build:
    * downloads and verifies the portable Windows Node.js zip, then installs
      @deepseek-ai/dsh from the vendored tarball into a build-local npm prefix (no system
      PATH changes, no global npm install, no host Node.js required);
    * stages a self-contained payload (Node.js, DSH runtime, current reference runner,
      profile-worker seed, device-permission plugin, PowerShell scripts, config example);
    * wraps the payload in a 7-Zip Setup SFX using 7zSD.sfx from the official LZMA SDK,
      with node\node.exe bootstrap.cjs as the entry point (the installed 7z.sfx is a plain
      extractor and cannot run an install command);
    * writes manifest.json, SHA256SUMS and a README next to the installer.

  Network is needed on a clean build host for the Node.js zip (nodejs.org), the DSH
  transitively resolved npm dependencies (registry.npmjs.org), and the LZMA SDK
  (7-zip.org). The vendored DSH tarball is verified against infra/vendor/dsh/SHA256SUMS.
#>
[CmdletBinding()]
param(
  [string]$PackageVersion = '0.1.0',
  [string]$NodeVersion = '24.22.3',
  [string]$DshVersion = '0.3.0-rc.4',
  [string]$WorkDir = (Join-Path $env:TEMP 'astronexus-winbuild'),
  [string]$OutDir = (Join-Path $env:TEMP 'astronexus-win-artifacts'),
  [string]$SevenZip = '',
  [string]$SfxModule = '',
  [switch]$ForceRuntime,
  [switch]$ShowExtractionProgress
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:BuildLog = $null
$script:WorkDir = $null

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
  $robocopyCode = $LASTEXITCODE
  if ($robocopyCode -ge 8) {
    throw "robocopy failed while copying $Label (exit $robocopyCode)"
  }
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
  if ($code -ne 0) {
    throw "$Label failed with exit $code"
  }
  Write-BuildLog "$Label completed" 'OK'
}

function Get-NoSpacePath {
  param([string]$Path)
  if ($Path -notmatch '\s') { return $Path }
  $command = 'for %I in ("' + $Path + '") do @echo %~sI'
  $output = & cmd.exe /d /c $command 2>$null
  $short = $output | Select-Object -First 1
  if ([string]::IsNullOrWhiteSpace($short)) { return $null }
  $short = ([string]$short).Trim()
  if ($short -match '\s' -or $short.StartsWith('"')) { return $null }
  if (-not (Test-Path -LiteralPath $short)) { return $null }
  return $short
}

try {
  if ($PackageVersion -notmatch '^[0-9A-Za-z][0-9A-Za-z._-]*$') {
    throw "PackageVersion may only contain letters, digits, dot, underscore and hyphen: $PackageVersion"
  }
  $originalLocation = (Get-Location).ProviderPath
  if ($SevenZip -and -not [System.IO.Path]::IsPathRooted($SevenZip)) { $SevenZip = Join-Path $originalLocation $SevenZip }
  if ($SfxModule -and -not [System.IO.Path]::IsPathRooted($SfxModule)) { $SfxModule = Join-Path $originalLocation $SfxModule }
  if ([string]::IsNullOrWhiteSpace($WorkDir)) { $WorkDir = Join-Path $env:TEMP 'astronexus-winbuild' }
  if ([string]::IsNullOrWhiteSpace($OutDir)) { $OutDir = Join-Path $env:TEMP 'astronexus-win-artifacts' }
  $WorkDir = [System.IO.Path]::GetFullPath($WorkDir)
  $OutDir = [System.IO.Path]::GetFullPath($OutDir)
  $script:WorkDir = $WorkDir
  New-Item -ItemType Directory -Force -Path $WorkDir, $OutDir | Out-Null
  Set-Location -LiteralPath $WorkDir
  $script:BuildLog = Join-Path $WorkDir 'build.log'
  Write-BuildLog "build start (package $PackageVersion, node $NodeVersion, dsh $DshVersion)"
  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

  $repositoryRoot = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).FullName
  Write-BuildLog "repository root: $repositoryRoot"
  $nodeZipName = "node-v$NodeVersion-win-x64.zip"
  $nodeDirName = "node-v$NodeVersion-win-x64"
  $nodeZip = Join-Path $WorkDir $nodeZipName
  $nodeDir = Join-Path $WorkDir $nodeDirName
  $runtimeDir = Join-Path $WorkDir 'runtime'
  $vendorDir = Join-Path $repositoryRoot 'infra\vendor\dsh'
  $tarballName = "deepseek-ai-dsh-$DshVersion.tgz"
  $vendorTarball = Join-Path $vendorDir $tarballName
  $tarballInWork = Join-Path $WorkDir $tarballName
  $runnerSource = Join-Path $repositoryRoot 'plugin-client\device\runner\runner.mjs'
  $profileSeedSource = Join-Path $repositoryRoot 'plugin-client\profile-worker'
  $pluginSource = Join-Path $repositoryRoot 'plugin-client\device-permission'
  $workerBundleSource = Join-Path $repositoryRoot 'plugin-client\worker-bundle'
  $migrateScriptSource = Join-Path $repositoryRoot 'infra\docker\profile-migrate.mjs'
  $payload = Join-Path $WorkDir 'payload'
  $setupDir = Join-Path $WorkDir 'setup'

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

  # ---- SFX stub -------------------------------------------------------------------------
  $stubPath = ''
  $stubLabel = ''
  $stubSha = ''
  if ($SfxModule) {
    if (-not (Test-Path -LiteralPath $SfxModule -PathType Leaf)) { throw "SfxModule not found: $SfxModule" }
    $stubPath = (Resolve-Path -LiteralPath $SfxModule).ProviderPath
    $stubSha = Get-Sha256 -Path $stubPath
    $stubLabel = if ($stubSha -eq '436be3c4bada675a682802929384b548100f710b3ceaa87c9b2c7150963346b8') { '7zSD.sfx 23.01' } else { 'custom SFX module' }
  } else {
    $candidateStub = Join-Path $WorkDir '7zSD.sfx'
    if ((Test-Path -LiteralPath $candidateStub -PathType Leaf) -and ((Get-Sha256 -Path $candidateStub) -eq '436be3c4bada675a682802929384b548100f710b3ceaa87c9b2c7150963346b8')) {
      $stubPath = $candidateStub
    } else {
      $lzmaSdk = Join-Path $WorkDir 'lzma2301.7z'
      $lzmaSdkSha = '317dd834d6bbfd95433488b832e823cd3d4d420101436422c03af88507dd1370'
      if (-not (Test-Path -LiteralPath $lzmaSdk -PathType Leaf)) {
        Save-Download -Uri 'https://www.7-zip.org/a/lzma2301.7z' -Destination $lzmaSdk
      }
      $actualSdkSha = Get-Sha256 -Path $lzmaSdk
      if ($actualSdkSha -ne $lzmaSdkSha) {
        throw "LZMA SDK hash mismatch: expected $lzmaSdkSha, got $actualSdkSha"
      }
      $stubExtract = Join-Path $WorkDir 'sfx-extract'
      if (Test-Path -LiteralPath $stubExtract) { Remove-Item -LiteralPath $stubExtract -Recurse -Force }
      New-Item -ItemType Directory -Force -Path $stubExtract | Out-Null
      & $sevenZip x -y "-o$stubExtract" $lzmaSdk 'bin\7zSD.sfx' | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "7z failed to extract 7zSD.sfx from the LZMA SDK (exit $LASTEXITCODE)" }
      $extractedStub = Join-Path $stubExtract 'bin\7zSD.sfx'
      if (-not (Test-Path -LiteralPath $extractedStub -PathType Leaf)) { throw '7zSD.sfx was not found in the LZMA SDK archive' }
      if ((Get-Sha256 -Path $extractedStub) -ne '436be3c4bada675a682802929384b548100f710b3ceaa87c9b2c7150963346b8') {
        throw 'extracted 7zSD.sfx hash does not match the pinned LZMA SDK 23.01 stub'
      }
      Copy-Item -LiteralPath $extractedStub -Destination $candidateStub -Force
      $stubPath = $candidateStub
    }
    $stubSha = Get-Sha256 -Path $stubPath
    $stubLabel = '7zSD.sfx 23.01'
  }
  Write-BuildLog "SFX stub: $stubPath ($stubLabel, sha256 $stubSha)"

  # ---- portable Node.js -----------------------------------------------------------------
  if (-not (Test-Path -LiteralPath (Join-Path $WorkDir 'SHASUMS256.txt') -PathType Leaf)) {
    Save-Download -Uri "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" -Destination (Join-Path $WorkDir 'SHASUMS256.txt')
  }
  if (-not (Test-Path -LiteralPath $nodeZip -PathType Leaf)) {
    Save-Download -Uri "https://nodejs.org/dist/v$NodeVersion/$nodeZipName" -Destination $nodeZip
  }
  $sums = Get-Content -LiteralPath (Join-Path $WorkDir 'SHASUMS256.txt')
  $sumLine = $sums | Where-Object { $_.Trim().EndsWith($nodeZipName) } | Select-Object -First 1
  if (-not $sumLine) { throw "no checksum entry for $nodeZipName in SHASUMS256.txt" }
  $expectedNodeZipSha = (($sumLine -split '\s+')[0]).ToLowerInvariant()
  $actualNodeZipSha = Get-Sha256 -Path $nodeZip
  if ($actualNodeZipSha -ne $expectedNodeZipSha) {
    throw "Node.js zip hash mismatch: expected $expectedNodeZipSha, got $actualNodeZipSha"
  }
  Write-BuildLog "Node.js zip verified: $actualNodeZipSha" 'OK'
  if (Test-Path -LiteralPath $nodeDir) {
    $existingNode = Join-Path $nodeDir 'node.exe'
    if (-not (Test-Path -LiteralPath $existingNode -PathType Leaf)) {
      Remove-Item -LiteralPath $nodeDir -Recurse -Force
    } else {
      $existingNodeVersion = (& $existingNode --version | Out-String).Trim()
      if ($existingNodeVersion -ne "v$NodeVersion") { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
    }
  }
  if (-not (Test-Path -LiteralPath $nodeDir -PathType Container)) {
    & $sevenZip x -y "-o$WorkDir" $nodeZip | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "7z failed to extract $nodeZipName (exit $LASTEXITCODE)" }
  }
  $nodeExe = Join-Path $nodeDir 'node.exe'
  $npmCmd = Join-Path $nodeDir 'npm.cmd'
  if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { throw "node.exe not found after extracting $nodeZipName" }
  if (-not (Test-Path -LiteralPath $npmCmd -PathType Leaf)) { throw "npm.cmd not found under $nodeDir" }
  $actualNodeVersion = (& $nodeExe --version | Out-String).Trim()
  if ($actualNodeVersion -ne "v$NodeVersion") { throw "portable Node.js reports $actualNodeVersion, expected v$NodeVersion" }
  $env:PATH = "$nodeDir;$env:PATH"
  $actualNpmVersion = (& $npmCmd --version | Out-String).Trim()
  Write-BuildLog "portable Node.js $actualNodeVersion, npm $actualNpmVersion (build-local prefix; host Node.js not used)"

  # ---- DSH runtime (npm -g --prefix into the build dir) ---------------------------------
  if (-not (Test-Path -LiteralPath (Join-Path $vendorDir 'SHA256SUMS') -PathType Leaf)) { throw "missing infra/vendor/dsh/SHA256SUMS" }
  if (-not (Test-Path -LiteralPath $vendorTarball -PathType Leaf)) { throw "missing vendored DSH tarball: $vendorTarball" }
  $vendorSums = Get-Content -LiteralPath (Join-Path $vendorDir 'SHA256SUMS')
  $vendorLine = $vendorSums | Where-Object { $_.Trim().EndsWith($tarballName) } | Select-Object -First 1
  if (-not $vendorLine) { throw "no checksum entry for $tarballName in infra/vendor/dsh/SHA256SUMS" }
  $expectedTarballSha = (($vendorLine -split '\s+')[0]).ToLowerInvariant()
  $actualTarballSha = Get-Sha256 -Path $vendorTarball
  if ($actualTarballSha -ne $expectedTarballSha) {
    throw "vendored DSH tarball hash mismatch: expected $expectedTarballSha, got $actualTarballSha"
  }
  if ((Test-Path -LiteralPath $tarballInWork) -and ((Get-Sha256 -Path $tarballInWork) -ne $expectedTarballSha)) {
    Remove-Item -LiteralPath $tarballInWork -Force
  }
  if (-not (Test-Path -LiteralPath $tarballInWork -PathType Leaf)) {
    Copy-Item -LiteralPath $vendorTarball -Destination $tarballInWork -Force
  }
  Write-BuildLog "vendored DSH tarball verified: $actualTarballSha" 'OK'

  $runtimeDshPackageJson = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\package.json'
  $runtimeDshBin = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
  $reuseRuntime = $false
  if ((-not $ForceRuntime) -and (Test-Path -LiteralPath $runtimeDshPackageJson -PathType Leaf) -and (Test-Path -LiteralPath $runtimeDshBin -PathType Leaf)) {
    try {
      $runtimePackage = Get-Content -LiteralPath $runtimeDshPackageJson -Raw | ConvertFrom-Json
      if ($runtimePackage.version -eq $DshVersion) { $reuseRuntime = $true }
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
      'pnpm@12.15.0'
    )
    Write-BuildLog 'installing @deepseek-ai/dsh into the build-local npm prefix; this can take several minutes and needs registry.npmjs.org'
    Invoke-BuildCommand -FilePath $npmCmd -Arguments $npmArguments -Label 'npm install @deepseek-ai/dsh'
  }
  if (-not (Test-Path -LiteralPath $runtimeDshBin -PathType Leaf)) { throw "DSH CLI not found after install: $runtimeDshBin" }
  $installedDshVersion = (& $nodeExe $runtimeDshBin --version | Out-String).Trim()
  if ($installedDshVersion -ne $DshVersion) {
    throw "dsh --version reports '$installedDshVersion', expected $DshVersion (use -ForceRuntime if the cache is stale)"
  }
  Write-BuildLog "DSH runtime verified: dsh --version = $installedDshVersion" 'OK'
  $pnpmPackageJson = Join-Path $runtimeDir 'node_modules\pnpm\package.json'
  if (-not (Test-Path -LiteralPath $pnpmPackageJson -PathType Leaf)) { throw 'pnpm was not installed into the runtime prefix; profile plugin add would fail' }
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
  if ($nativeCode -ne 0) {
    throw "native dependency check could not run (exit $nativeCode): $($nativeOutput -join ' ')"
  }
  $nativeFailed = $false
  foreach ($line in $nativeOutput) {
    $text = ([string]$line).Trim()
    Write-BuildLog "native: $text"
    if ($text -match '=fail') { $nativeFailed = $true }
  }
  if ($nativeFailed) { throw 'a Windows native dependency (node-pty/koffi) failed to load; check the allow-scripts install and registry output' }
  Write-BuildLog 'native dependencies load on this Windows build host' 'OK'

  # ---- payload --------------------------------------------------------------------------
  if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $payload | Out-Null
  Copy-Tree -Source $nodeDir -Destination (Join-Path $payload 'node') -Label 'Node.js runtime'
  Copy-Tree -Source $runtimeDir -Destination (Join-Path $payload 'runtime') -Label 'DSH runtime'
  New-Item -ItemType Directory -Force -Path (Join-Path $payload 'device'), (Join-Path $payload 'scripts'), (Join-Path $payload 'config') | Out-Null
  Copy-Item -LiteralPath $runnerSource -Destination (Join-Path $payload 'device\runner.mjs') -Force
  Copy-Tree -Source $profileSeedSource -Destination (Join-Path $payload 'device\profile-worker') -Label 'worker profile seed'
  Copy-Tree -Source $pluginSource -Destination (Join-Path $payload 'device\device-permission') -Label 'device-permission plugin'
  Copy-Tree -Source $workerBundleSource -Destination (Join-Path $payload 'device\worker-bundle') -Label 'worker bundle'
  Copy-Item -LiteralPath $migrateScriptSource -Destination (Join-Path $payload 'device\profile-migrate.mjs') -Force

  $runtimeScripts = @('start-runner.ps1', 'stop-runner.ps1', 'diagnose.ps1', 'uninstall.ps1')
  foreach ($script in $runtimeScripts) {
    $scriptSource = Join-Path $PSScriptRoot $script
    if (-not (Test-Path -LiteralPath $scriptSource -PathType Leaf)) { throw "missing script source: $scriptSource" }
    Copy-Item -LiteralPath $scriptSource -Destination (Join-Path $payload "scripts\$script") -Force
  }
  foreach ($file in @('install.ps1', 'bootstrap.cjs', 'README.md', 'device.env.example')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)) { throw "missing build input: $file" }
  }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Destination (Join-Path $payload 'install.ps1') -Force
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'bootstrap.cjs') -Destination (Join-Path $payload 'bootstrap.cjs') -Force
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination (Join-Path $payload 'README.md') -Force
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'device.env.example') -Destination (Join-Path $payload 'config\device.env.example') -Force

  $secretConfig = @(Get-ChildItem -LiteralPath $payload -Recurse -Force -File -Filter 'device.env' -ErrorAction SilentlyContinue)
  if ($secretConfig.Count -gt 0) {
    throw "refusing to package a config file named device.env (it may contain credentials): $($secretConfig[0].FullName)"
  }
  $workerProfileSource = Get-Content -LiteralPath (Join-Path $payload 'device\profile-worker\package.json') -Raw | ConvertFrom-Json
  $workerBundles = @($workerProfileSource.dsh.profile.bundles)
  if ($workerBundles -contains '@astronexus/dsh-bundle') {
    throw 'worker profile seed unexpectedly depends on the cloud bundle @astronexus/dsh-bundle'
  }
  if (-not ($workerBundles -contains '@astronexus/dsh-worker-bundle')) {
    throw 'worker profile seed is missing the managed @astronexus/dsh-worker-bundle layer'
  }
  if (Test-Path -LiteralPath (Join-Path $payload 'runtime\node_modules\@astronexus')) {
    throw 'DSH runtime unexpectedly contains @astronexus packages; the device payload must not include the cloud bundle'
  }
  if (Test-Path -LiteralPath (Join-Path $payload 'device\device.env')) {
    throw 'payload contains device\device.env'
  }

  $hashFilePaths = @(
    'node/node.exe',
    'runtime/node_modules/@deepseek-ai/dsh/package.json',
    'device/runner.mjs',
    'device/profile-worker/package.json',
    'device/profile-worker/cordis.patch.yml',
    'device/device-permission/package.json',
    'device/device-permission/index.js',
    'device/worker-bundle/package.json',
    'device/worker-bundle/cordis.patch.yml',
    'device/worker-bundle/lib/index.js',
    'device/profile-migrate.mjs',
    'scripts/start-runner.ps1',
    'scripts/stop-runner.ps1',
    'scripts/diagnose.ps1',
    'scripts/uninstall.ps1',
    'config/device.env.example',
    'README.md'
  )
  $fileEntries = @()
  foreach ($relativePath in $hashFilePaths) {
    $full = Join-Path $payload ($relativePath -replace '/', '\')
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw "manifest file missing from payload: $relativePath" }
    $fileEntries += [ordered]@{ path = $relativePath; sha256 = (Get-Sha256 -Path $full) }
  }
  $manifest = [ordered]@{
    schema = 1
    name = 'AstroNexusDevice'
    packageVersion = $PackageVersion
    platform = 'win32-x64'
    generatedAtUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    components = [ordered]@{
      node = $NodeVersion
      npm = $actualNpmVersion
      dsh = $DshVersion
      pnpm = '12.15.0'
    }
    signatures = [ordered]@{
      signed = $false
      note = 'unsigned prototype'
    }
    cloudBundle = $false
    webUi = $false
    sources = [ordered]@{
      nodeZip = [ordered]@{ name = $nodeZipName; sha256 = $actualNodeZipSha }
      dshTarball = [ordered]@{ name = $tarballName; sha256 = $expectedTarballSha }
      sfxStub = [ordered]@{ name = '7zSD.sfx'; label = $stubLabel; sha256 = $stubSha }
    }
    files = $fileEntries
  }
  $manifestJson = $manifest | ConvertTo-Json -Depth 8
  $manifestPath = Join-Path $payload 'manifest.json'
  [System.IO.File]::WriteAllText($manifestPath, $manifestJson + "`n", (New-Object System.Text.UTF8Encoding($false)))
  Write-BuildLog "wrote manifest.json ($($fileEntries.Count) hashed files)" 'OK'

  # ---- 7z archive and SFX ---------------------------------------------------------------
  if (Test-Path -LiteralPath $setupDir) { Remove-Item -LiteralPath $setupDir -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $setupDir | Out-Null
  $archive = Join-Path $setupDir 'payload.7z'
  $sevenZipOut = Join-Path $setupDir '7z.out.log'
  $sevenZipErr = Join-Path $setupDir '7z.err.log'
  Write-BuildLog "compressing payload with 7-Zip (this can take several minutes)"
  Push-Location -LiteralPath $payload
  try {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & $sevenZip a -t7z -mx=5 -mmt=on $archive '*' 1> $sevenZipOut 2> $sevenZipErr
      $archiveCode = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $previous
    }
  } finally {
    Pop-Location
  }
  if ($archiveCode -ne 0) { throw "7z failed to create $archive (exit $archiveCode; see $sevenZipErr)" }
  if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) { throw "7z did not produce $archive" }
  $archiveInfo = Get-Item -LiteralPath $archive
  Write-BuildLog ("payload archive: {0:P0} compressed ({1:N0} bytes)" -f ($archiveInfo.Length / ((Get-ChildItem -LiteralPath $payload -Recurse -Force -File | Measure-Object -Property Length -Sum).Sum)), $archiveInfo.Length) 'OK'

  $progressValue = if ($ShowExtractionProgress) { 'yes' } else { 'no' }
  # 7zSD's text-config parser treats backslash as an escape character. The node path is
  # written with two backslashes here so the parsed RunProgram value contains one.
  $sfxConfig = @"
;!@Install@!UTF-8!
Title="AstroNexus Device Setup $PackageVersion"
BeginPrompt="Install the AstroNexus device runtime for the current user?"
Progress="$progressValue"
RunProgram="node\\node.exe bootstrap.cjs"
;!@InstallEnd@!
"@
  $sfxConfig = ($sfxConfig -replace "`r?`n", "`r`n")
  $sfxConfigPath = Join-Path $setupDir 'config.txt'
  [System.IO.File]::WriteAllText($sfxConfigPath, $sfxConfig, (New-Object System.Text.UTF8Encoding($false)))

  $exeName = "AstroNexusDeviceSetup-$PackageVersion-win-x64.exe"
  $manifestName = "AstroNexusDeviceSetup-$PackageVersion-win-x64.manifest.json"
  $outExe = Join-Path $OutDir $exeName
  $outManifest = Join-Path $OutDir $manifestName
  $output = [System.IO.File]::Open($outExe, [System.IO.FileMode]::Create)
  try {
    foreach ($part in @($stubPath, $sfxConfigPath, $archive)) {
      $input = [System.IO.File]::OpenRead($part)
      try { $input.CopyTo($output) } finally { $input.Dispose() }
    }
  } finally {
    $output.Dispose()
  }
  Copy-Item -LiteralPath $manifestPath -Destination $outManifest -Force
  $exeHash = Get-Sha256 -Path $outExe
  $manifestOutHash = Get-Sha256 -Path $outManifest
  $exeInfo = Get-Item -LiteralPath $outExe
  $sumsText = ($exeHash + '  ' + $exeName + "`r`n" + $manifestOutHash + '  ' + $manifestName + "`r`n")
  [System.IO.File]::WriteAllText((Join-Path $OutDir 'SHA256SUMS'), $sumsText, (New-Object System.Text.UTF8Encoding($false)))
  Write-BuildLog "built $outExe ($([math]::Round($exeInfo.Length / 1MB, 1)) MB, sha256 $exeHash)" 'OK'

  $readmeTemplate = @'
# AstroNexusDeviceSetup {{PACKAGE_VERSION}} (win-x64)

AstroNexus 设备端安装包（未签名）。为当前用户安装；不安装 Windows 服务、不需要管理员、不修改系统 PATH。

## 安装

双击 `{{EXE_NAME}}`，按提示完成安装；默认安装到 `%LOCALAPPDATA%\AstroNexus`。
安装后编辑 `config\device.env`，填写 `ASTRO_EXECUTOR_URL`、`ASTRO_AGENT_ID`、`ASTRO_TOKEN`（以及需要时的 provider key），然后运行 `scripts\start-runner.ps1`。诊断用 `scripts\diagnose.ps1`。

## 文件

- `{{EXE_NAME}}`（sha256 `{{EXE_SHA256}}`）
- `{{MANIFEST_NAME}}`（sha256 `{{MANIFEST_SHA256}}`）
- 内置 Node.js {{NODE_VERSION}}、DSH {{DSH_VERSION}}、设备 runner、worker profile、worker-bundle 与 device-permission。
- 不包含云端 bundle/Web UI，不内置设备 token 或 provider key。
'@
  $readme = $readmeTemplate
  $readme = $readme.Replace('{{PACKAGE_VERSION}}', $PackageVersion)
  $readme = $readme.Replace('{{BUILD_TIME}}', (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
  $readme = $readme.Replace('{{EXE_NAME}}', $exeName)
  $readme = $readme.Replace('{{EXE_SIZE}}', [string]$exeInfo.Length)
  $readme = $readme.Replace('{{EXE_SHA256}}', $exeHash)
  $readme = $readme.Replace('{{MANIFEST_NAME}}', $manifestName)
  $readme = $readme.Replace('{{MANIFEST_SHA256}}', $manifestOutHash)
  $readme = $readme.Replace('{{NODE_VERSION}}', $NodeVersion)
  $readme = $readme.Replace('{{DSH_VERSION}}', $DshVersion)
  [System.IO.File]::WriteAllText((Join-Path $OutDir 'README.md'), $readme, (New-Object System.Text.UTF8Encoding($false)))

  Write-BuildLog "artifact: $outExe"
  Write-BuildLog "sha256:   $exeHash"
  Write-BuildLog "out dir:  $OutDir"
  Write-BuildLog 'build complete' 'OK'
  exit 0
} catch {
  Write-BuildLog "BUILD FAILED: $($_.Exception.Message)" 'ERROR'
  exit 1
}
