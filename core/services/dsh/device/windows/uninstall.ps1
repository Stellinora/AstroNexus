#requires -Version 5.1
<#
.SYNOPSIS
  Remove the AstroNexus Windows device installation for the current user.

.DESCRIPTION
  Stops the runner, removes the log-on scheduled task and Startup shortcut, and deletes the
  install directory. The device record in the cloud and any provider credentials are not
  touched. -KeepDshHome removes the runtime, scripts, configuration and logs but keeps
  dsh-home (sessions/credentials) for inspection or reinstall.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = '',
  [switch]$KeepDshHome
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  $InstallDir = Split-Path -Parent $PSScriptRoot
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

if (-not (Test-Path -LiteralPath $InstallDir -PathType Container)) {
  Write-Host "install directory not found: $InstallDir"
  exit 1
}
if (-not (Test-Path -LiteralPath (Join-Path $InstallDir 'manifest.json') -PathType Leaf)) {
  Write-Host "refusing to remove $InstallDir : manifest.json was not found, so this does not look like an AstroNexus device install"
  exit 1
}

$stopScript = Join-Path $InstallDir 'scripts\stop-runner.ps1'
if (Test-Path -LiteralPath $stopScript -PathType Leaf) {
  try { & $stopScript -InstallDir $InstallDir } catch { Write-Warning "could not stop the runner: $($_.Exception.Message)" }
}

# Remove the scheduled task only when it points at this installation.
try {
  $task = Get-ScheduledTask -TaskName 'AstroNexusDeviceRunner' -ErrorAction SilentlyContinue
  if ($null -ne $task) {
    $pointsHere = $false
    foreach ($action in @($task.Actions)) {
      if ([string]$action.Arguments -match [regex]::Escape($InstallDir)) { $pointsHere = $true }
    }
    if ($pointsHere) {
      Unregister-ScheduledTask -TaskName 'AstroNexusDeviceRunner' -Confirm:$false -ErrorAction Stop
      Write-Host 'removed scheduled task AstroNexusDeviceRunner'
    } else {
      Write-Warning 'scheduled task AstroNexusDeviceRunner exists but does not reference this install; left unchanged'
    }
  }
} catch {
  Write-Warning "could not remove the scheduled task: $($_.Exception.Message)"
}

$shortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'AstroNexus Device Runner.lnk'
if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) {
  try {
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
    if (([string]$shortcut.Arguments) -match [regex]::Escape($InstallDir)) {
      Remove-Item -LiteralPath $shortcutPath -Force
      Write-Host "removed startup shortcut: $shortcutPath"
    } else {
      Write-Warning 'Startup shortcut exists but does not reference this install; left unchanged'
    }
  } catch {
    Write-Warning "could not remove the startup shortcut: $($_.Exception.Message)"
  }
}

if ($KeepDshHome) {
  foreach ($name in @('node', 'runtime', 'device', 'scripts', 'config', 'logs')) {
    $path = Join-Path $InstallDir $name
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
  }
  foreach ($name in @('manifest.json', 'README.md')) {
    $path = Join-Path $InstallDir $name
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
  }
  Write-Host "removed the runtime and configuration; kept $(Join-Path $InstallDir 'dsh-home')"
} else {
  try {
    Remove-Item -LiteralPath $InstallDir -Recurse -Force
    Write-Host "removed $InstallDir"
  } catch {
    Write-Host "could not remove the install directory: $($_.Exception.Message). If this PowerShell is still inside the directory, close it and delete $InstallDir manually."
    exit 1
  }
}
exit 0
