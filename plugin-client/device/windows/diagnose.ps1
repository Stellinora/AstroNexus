#requires -Version 5.1
<#
.SYNOPSIS
  Read-only health check for an installed AstroNexus Windows device.

.DESCRIPTION
  Checks the bundled Node/DSH runtime, the worker profile and its permission plugin, the
  manifest hashes, the local configuration (status only, never values), the log-on entry,
  and native dependencies. It never prints the device token or provider key and does not
  contact the cloud.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  $InstallDir = Split-Path -Parent $PSScriptRoot
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

$script:Errors = 0
$script:Warnings = 0

function Write-Section {
  param([string]$Title)
  Write-Host ''
  Write-Host "== $Title =="
}
function Write-Ok {
  param([string]$Message)
  Write-Host "[ OK ] $Message"
}
function Write-Warn {
  param([string]$Message)
  Write-Host "[WARN] $Message"
  $script:Warnings += 1
}
function Write-Fail {
  param([string]$Message)
  Write-Host "[FAIL] $Message"
  $script:Errors += 1
}

$manifestPath = Join-Path $InstallDir 'manifest.json'
$nodeExe = Join-Path $InstallDir 'node\node.exe'
$runtimeDir = Join-Path $InstallDir 'runtime'
$dshBin = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
$dshPackageJson = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\package.json'
$profileDir = Join-Path $InstallDir 'dsh-home\profiles\worker'
$profilePackageJson = Join-Path $profileDir 'package.json'
$configPath = Join-Path $InstallDir 'config\device.env'

Write-Section 'Installation'
Write-Host "install dir: $InstallDir"
if (-not (Test-Path -LiteralPath $InstallDir -PathType Container)) {
  Write-Fail "install directory not found: $InstallDir"
  exit 1
}
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
  Write-Fail "manifest.json not found; this does not look like an AstroNexus device install"
  exit 1
}
$manifest = $null
try {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  Write-Ok "manifest loaded (package $($manifest.packageVersion), platform $($manifest.platform))"
} catch {
  Write-Fail "manifest.json is not valid JSON: $($_.Exception.Message)"
  exit 1
}

Write-Host ("component versions: node={0} dsh={1} pnpm={2}" -f $manifest.components.node, $manifest.components.dsh, $manifest.components.pnpm)
if ($manifest.cloudBundle -ne $false -or $manifest.webUi -ne $false) {
  Write-Fail 'manifest does not declare a device-only payload (cloudBundle/webUi must be false)'
} else {
  Write-Ok 'payload declares no cloud bundle and no web UI'
}

Write-Section 'Runtime files'
if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
  Write-Fail "bundled node.exe missing: $nodeExe"
} else {
  $nodeVersion = (& $nodeExe --version | Out-String).Trim()
  if ($nodeVersion -eq ("v" + $manifest.components.node)) {
    Write-Ok "node.exe reports $nodeVersion"
  } else {
    Write-Fail "node.exe reports $nodeVersion, manifest expects v$($manifest.components.node)"
  }
}
if (-not (Test-Path -LiteralPath $dshBin -PathType Leaf)) {
  Write-Fail "bundled DSH CLI missing: $dshBin"
} else {
  $dshVersion = (& $nodeExe $dshBin --version | Out-String).Trim()
  if ($dshVersion -eq $manifest.components.dsh) {
    Write-Ok "dsh --version reports $dshVersion"
  } else {
    Write-Fail "dsh --version reports '$dshVersion', manifest expects $($manifest.components.dsh)"
  }
}

$hashFailures = 0
if ($null -ne $manifest.PSObject.Properties['files']) {
  foreach ($entry in @($manifest.files)) {
    $relative = ([string]$entry.path) -replace '/', '\'
    $full = Join-Path $InstallDir $relative
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Write-Fail "manifest file missing: $relative"
      $hashFailures += 1
      continue
    }
    $actual = (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne ([string]$entry.sha256).ToLowerInvariant()) {
      Write-Fail "hash mismatch: $relative"
      $hashFailures += 1
    }
  }
  if ($hashFailures -eq 0) { Write-Ok "manifest hashes match ($(@($manifest.files).Count) files)" }
} else {
  Write-Warn 'manifest has no files[] hash list'
}

Write-Section 'Worker profile and device plugin'
foreach ($file in @($profilePackageJson, (Join-Path $profileDir 'cordis.patch.yml'))) {
  if (Test-Path -LiteralPath $file -PathType Leaf) { Write-Ok "present: $file" }
  else { Write-Fail "missing: $file" }
}
$pluginDir = Join-Path $profileDir 'node_modules\@astronexus\dsh-plugin-device-permission'
if ((Test-Path -LiteralPath (Join-Path $pluginDir 'package.json') -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $pluginDir 'index.js') -PathType Leaf)) {
  Write-Ok "device-permission plugin linked at $pluginDir"
} else {
  Write-Fail "device-permission plugin is not linked into the worker profile: $pluginDir"
}
$bundleDir = Join-Path $profileDir 'node_modules\@astronexus\dsh-worker-bundle'
if ((Test-Path -LiteralPath (Join-Path $bundleDir 'package.json') -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $bundleDir 'cordis.patch.yml') -PathType Leaf)) {
  Write-Ok "worker bundle linked at $bundleDir"
} else {
  Write-Fail "worker bundle is not linked into the worker profile: $bundleDir"
}
if (Test-Path -LiteralPath $profilePackageJson -PathType Leaf) {
  try {
    $profileJson = Get-Content -LiteralPath $profilePackageJson -Raw | ConvertFrom-Json
    $bundles = @($profileJson.dsh.profile.bundles)
    if ($bundles -contains '@astronexus/dsh-bundle') {
      Write-Fail 'worker profile unexpectedly includes the cloud bundle @astronexus/dsh-bundle'
    } elseif (-not ($bundles -contains '@astronexus/dsh-worker-bundle')) {
      Write-Fail 'worker profile does not select @astronexus/dsh-worker-bundle'
    } else {
      Write-Ok ("worker profile bundles: " + ($bundles -join ', '))
    }
  } catch {
    Write-Warn "could not parse worker package.json: $($_.Exception.Message)"
  }
}

if (Test-Path -LiteralPath $dshBin -PathType Leaf) {
  $dumpOut = Join-Path $InstallDir 'logs\diagnose-dump-config.yml'
  $dumpErr = Join-Path $InstallDir 'logs\diagnose-dump-config.err'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dumpOut) | Out-Null
  $env:DSH_HOME = Join-Path $InstallDir 'dsh-home'
  $env:PATH = "$(Join-Path $InstallDir 'node');$runtimeDir;$env:PATH"
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $nodeExe $dshBin --profile worker --dump-config 1> $dumpOut 2> $dumpErr
    $dumpCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($dumpCode -ne 0) {
    Write-Fail "worker --dump-config exited with $dumpCode (output: $dumpOut, error: $dumpErr)"
  } elseif ((Test-Path -LiteralPath $dumpErr) -and ((Get-Item -LiteralPath $dumpErr).Length -gt 0)) {
    Write-Warn "worker --dump-config wrote to stderr (see $dumpErr)"
  } else {
    Write-Ok 'worker profile composes with exit 0 and no warnings'
  }
  if (Test-Path -LiteralPath $dumpOut -PathType Leaf) {
    $dumpText = Get-Content -LiteralPath $dumpOut -Raw
    if ($dumpText -match 'id:\s*astronexus-device-permission') { Write-Ok 'device-permission plugin is present in the composed worker config' }
    else { Write-Fail 'astronexus-device-permission is missing from the composed worker config' }
    if ($dumpText -match 'id:\s*headless-runner') { Write-Ok 'headless-runner is present in the composed worker config' }
    else { Write-Fail 'headless-runner is missing from the composed worker config' }
    if ($dumpText -match 'execution worker') { Write-Ok 'worker bundle persona is present in the composed worker config' }
    else { Write-Fail 'worker bundle persona is missing from the composed worker config' }
  }
}

Write-Section 'Native dependencies'
if (Test-Path -LiteralPath $dshPackageJson -PathType Leaf) {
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
    $nativeOutput = & $nodeExe -e $nativeScript $dshPackageJson 2>&1
    $nativeCode = $LASTEXITCODE
  } catch {
    $nativeOutput = @("native check error: $($_.Exception.Message)")
    $nativeCode = 1
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($nativeCode -ne 0) {
    Write-Warn "native dependency check could not run (exit $nativeCode)"
  }
  foreach ($line in $nativeOutput) {
    $text = ([string]$line).Trim()
    if ($text -match '=ok$') { Write-Ok "native module $text" }
    elseif ($text -match '=fail') { Write-Warn "native module $text" }
  }
}

Write-Section 'Device configuration'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
  Write-Warn "configuration file missing: $configPath (copy config\device.env.example to device.env)"
} else {
  $values = @{}
  foreach ($raw in (Get-Content -LiteralPath $configPath -ErrorAction SilentlyContinue)) {
    $line = $raw.Trim()
    if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
    $index = $line.IndexOf('=')
    if ($index -lt 1) { continue }
    $name = $line.Substring(0, $index).Trim()
    if ($name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { continue }
    $value = $line.Substring($index + 1).Trim()
    if ($value.Length -ge 2) {
      $first = $value.Substring(0, 1)
      $last = $value.Substring($value.Length - 1, 1)
      if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
        $value = $value.Substring(1, $value.Length - 2)
      }
    }
    $values[$name] = $value
  }

  $required = @(
    @{ Name = 'ASTRO_EXECUTOR_URL'; Placeholder = 'cloud.example' },
    @{ Name = 'ASTRO_AGENT_ID'; Placeholder = 'REPLACE_WITH_AGENT_ID' },
    @{ Name = 'ASTRO_TOKEN'; Placeholder = 'REPLACE_WITH_DEVICE_TOKEN' }
  )
  foreach ($item in $required) {
    $value = if ($values.ContainsKey($item.Name)) { [string]$values[$item.Name] } else { '' }
    if ([string]::IsNullOrWhiteSpace($value) -or $value -eq $item.Placeholder -or
        ($item.Name -eq 'ASTRO_EXECUTOR_URL' -and $value -match 'cloud\.example')) {
      Write-Warn "$($item.Name): not configured"
    } else {
      Write-Ok "$($item.Name): configured (value not shown)"
    }
  }
  if ($values.ContainsKey('OPENCODE_API_KEY') -and -not [string]::IsNullOrWhiteSpace([string]$values['OPENCODE_API_KEY'])) {
    Write-Ok 'OPENCODE_API_KEY: configured (value not shown)'
  } else {
    Write-Host '[INFO] OPENCODE_API_KEY: not set in device.env (provider credentials may instead live in dsh-home\.credentials.yaml)'
  }
}

Write-Section 'Log-on startup'
$foundStartup = $false
try {
  $task = Get-ScheduledTask -TaskName 'AstroNexusDeviceRunner' -ErrorAction SilentlyContinue
  if ($null -ne $task) {
    $foundStartup = $true
    Write-Ok "scheduled task AstroNexusDeviceRunner exists (state $($task.State))"
  }
} catch {
  Write-Warn "could not query the scheduled task: $($_.Exception.Message)"
}
$shortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'AstroNexus Device Runner.lnk'
if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) {
  $foundStartup = $true
  Write-Ok "startup shortcut exists: $shortcutPath"
}
if (-not $foundStartup) {
  Write-Warn 'no log-on entry found (scheduled task or Startup shortcut); start scripts\start-runner.ps1 manually'
}

Write-Section 'Summary'
Write-Host "errors=$script:Errors warnings=$script:Warnings"
Write-Host "logs: $(Join-Path $InstallDir 'logs')"
Write-Host ('Start manually: powershell -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $InstallDir 'scripts\start-runner.ps1') + '"')
if ($script:Errors -gt 0) { exit 1 }
exit 0
