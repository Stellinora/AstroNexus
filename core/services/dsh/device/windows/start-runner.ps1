#requires -Version 5.1
<#
.SYNOPSIS
  Load device.env and supervise the bundled AstroNexus device runner.

.DESCRIPTION
  This is the log-on entry point registered by install.ps1. It never reads a token from
  its command line: the device token and provider key come from config\device.env, which
  is a per-user file. Only key names/status are logged; values are never printed.

  The current runner calls `dsh` with execFile(command, args) and splits ASTRO_DSH_ARGS on
  whitespace. On Windows the npm `dsh.cmd` shim cannot be spawned that way, so this
  launcher points ASTRO_DSH_COMMAND at the bundled node.exe and passes the DSH CLI entry
  (lib\bin.js) through ASTRO_DSH_ARGS. Paths containing spaces are shortened to their
  8.3 form before being placed in ASTRO_DSH_ARGS. Both are workarounds for the current
  runner, not a change to it.

.PARAMETER Once
  Run the runner once and exit with its exit code (diagnostics/tests). The normal
  scheduled task does not pass this; it restarts the runner after an unexpected exit.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = '',
  [switch]$Once,
  [ValidateRange(1, 600)]
  [int]$RestartDelaySeconds = 10
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  $InstallDir = Split-Path -Parent $PSScriptRoot
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

$nodeDir = Join-Path $InstallDir 'node'
$runtimeDir = Join-Path $InstallDir 'runtime'
$logDir = Join-Path $InstallDir 'logs'
$configPath = Join-Path $InstallDir 'config\device.env'
$logPath = Join-Path $logDir 'runner.log'
$stopFlag = Join-Path $logDir 'stop.flag'
$dshHome = Join-Path $InstallDir 'dsh-home'
$nodeExe = Join-Path $nodeDir 'node.exe'
$dshBin = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
$runnerPath = Join-Path $InstallDir 'device\runner.mjs'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-RunnerLog {
  param([string]$Message)
  $line = '{0} [start-runner] {1}' -f (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fffK'), $Message
  try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { }
  Write-Host $line
}

function Rotate-RunnerLog {
  if (-not (Test-Path -LiteralPath $logPath)) { return }
  $info = Get-Item -LiteralPath $logPath
  if ($info.Length -le 5MB) { return }
  $oldest = "$logPath.3"
  if (Test-Path -LiteralPath $oldest) { Remove-Item -LiteralPath $oldest -Force -ErrorAction SilentlyContinue }
  for ($i = 2; $i -ge 1; $i--) {
    $source = "$logPath.$i"
    if (Test-Path -LiteralPath $source) {
      Move-Item -LiteralPath $source -Destination "$logPath.$($i + 1)" -Force -ErrorAction SilentlyContinue
    }
  }
  Move-Item -LiteralPath $logPath -Destination "$logPath.1" -Force -ErrorAction SilentlyContinue
}

function Read-DeviceEnv {
  param([string]$Path)
  foreach ($raw in (Get-Content -LiteralPath $Path -ErrorAction Stop)) {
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
    [Environment]::SetEnvironmentVariable($name, $value, 'Process')
  }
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

if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
  Write-RunnerLog "missing bundled node: $nodeExe"
  exit 1
}
if (-not (Test-Path -LiteralPath $dshBin -PathType Leaf)) {
  Write-RunnerLog "missing bundled DSH CLI: $dshBin"
  exit 1
}
if (-not (Test-Path -LiteralPath $runnerPath -PathType Leaf)) {
  Write-RunnerLog "missing runner: $runnerPath"
  exit 1
}

if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
  Write-RunnerLog "configuration file not found: $configPath (copy config\device.env.example to device.env and fill it in)"
  exit 1
}

Read-DeviceEnv -Path $configPath

$url = [Environment]::GetEnvironmentVariable('ASTRO_EXECUTOR_URL', 'Process')
$token = [Environment]::GetEnvironmentVariable('ASTRO_TOKEN', 'Process')
$agentId = [Environment]::GetEnvironmentVariable('ASTRO_AGENT_ID', 'Process')
$missing = New-Object System.Collections.ArrayList
if ([string]::IsNullOrWhiteSpace($url) -or $url -match 'cloud\.example') { [void]$missing.Add('ASTRO_EXECUTOR_URL') }
if ([string]::IsNullOrWhiteSpace($token) -or $token -eq 'REPLACE_WITH_DEVICE_TOKEN') { [void]$missing.Add('ASTRO_TOKEN') }
if ([string]::IsNullOrWhiteSpace($agentId) -or $agentId -eq 'REPLACE_WITH_AGENT_ID') { [void]$missing.Add('ASTRO_AGENT_ID') }
if ($missing.Count -gt 0) {
  Write-RunnerLog ("configuration incomplete in {0}: {1}" -f $configPath, ($missing -join ', '))
  exit 1
}

if ([string]::IsNullOrWhiteSpace($env:ASTRO_CWD)) { $env:ASTRO_CWD = $env:USERPROFILE }
if ([string]::IsNullOrWhiteSpace($env:ASTRO_ROOTS)) { $env:ASTRO_ROOTS = $env:ASTRO_CWD }
if ([string]::IsNullOrWhiteSpace($env:ASTRO_DSH_PROFILE)) { $env:ASTRO_DSH_PROFILE = 'worker' }
if (-not (Test-Path -LiteralPath $env:ASTRO_CWD -PathType Container)) {
  Write-RunnerLog "configured ASTRO_CWD does not exist: $($env:ASTRO_CWD)"
  exit 1
}

# Launcher-owned settings. They are derived from the portable runtime, not from the host
# PATH, so a portable install never executes a different `dsh` than the one it shipped.
$env:DSH_HOME = $dshHome
$env:ASTRO_DSH_COMMAND = $nodeExe
$dshBinForArgs = Get-NoSpacePath -Path $dshBin
if ([string]::IsNullOrWhiteSpace($dshBinForArgs)) {
  Write-RunnerLog "cannot represent DSH CLI path without whitespace (8.3 name unavailable): $dshBin"
  exit 1
}
$dshArgs = $dshBinForArgs
$modelPatch = [Environment]::GetEnvironmentVariable('DEVICE_MODEL_PATCH', 'Process')
if (-not [string]::IsNullOrWhiteSpace($modelPatch)) {
  if (-not (Test-Path -LiteralPath $modelPatch -PathType Leaf)) {
    Write-RunnerLog "DEVICE_MODEL_PATCH does not exist: $modelPatch"
    exit 1
  }
  $patchForArgs = Get-NoSpacePath -Path $modelPatch
  if ([string]::IsNullOrWhiteSpace($patchForArgs)) {
    Write-RunnerLog "cannot represent DEVICE_MODEL_PATCH path without whitespace (8.3 name unavailable): $modelPatch"
    exit 1
  }
  $dshArgs = $dshArgs + ' --patch ' + $patchForArgs
}
$env:ASTRO_DSH_ARGS = $dshArgs
$env:PATH = "$nodeDir;$runtimeDir;$env:PATH"

if (Test-Path -LiteralPath $stopFlag) { Remove-Item -LiteralPath $stopFlag -Force -ErrorAction SilentlyContinue }

Write-RunnerLog ("starting device runner: profile={0} cwd={1} dshHome={2}" -f $env:ASTRO_DSH_PROFILE, $env:ASTRO_CWD, $dshHome)

while ($true) {
  Rotate-RunnerLog
  Write-RunnerLog "launching $nodeExe $runnerPath"
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $started = Get-Date
  $exitCode = 1
  try {
    & $nodeExe $runnerPath 2>&1 | ForEach-Object {
      try { Add-Content -LiteralPath $logPath -Value ([string]$_) -Encoding UTF8 } catch { }
    }
    $exitCode = $LASTEXITCODE
  } catch {
    Write-RunnerLog ("failed to launch runner: " + $_.Exception.Message)
  } finally {
    $ErrorActionPreference = $previousPreference
  }
  $elapsed = [int]((Get-Date) - $started).TotalSeconds
  Write-RunnerLog "runner exited with code $exitCode after ${elapsed}s"

  if ($Once) { exit $exitCode }
  if (Test-Path -LiteralPath $stopFlag) {
    Write-RunnerLog 'stop requested; not restarting'
    break
  }
  Write-RunnerLog "restarting in $RestartDelaySeconds seconds"
  Start-Sleep -Seconds $RestartDelaySeconds
}
exit 0
