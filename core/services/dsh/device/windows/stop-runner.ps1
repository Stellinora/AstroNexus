#requires -Version 5.1
<#
.SYNOPSIS
  Stop the AstroNexus device runner and any DSH worker it is currently supervising.

.DESCRIPTION
  The current runner kills its child with child.kill("SIGTERM"), which on Windows only
  terminates the direct node process. A task-spawned DSH worker can therefore outlive the
  runner. This script sets a stop flag for start-runner.ps1 and terminates only node
  processes whose command line references this installation, plus the matching
  start-runner PowerShell wrapper. It never scans for unrelated node processes.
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
$logDir = Join-Path $InstallDir 'logs'
$stopFlag = Join-Path $logDir 'stop.flag'
$runnerPath = Join-Path $InstallDir 'device\runner.mjs'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Set-Content -LiteralPath $stopFlag -Value (Get-Date).ToString('o') -Encoding ASCII

function Test-PathInCommandLine {
  param([string]$CommandLine, [string]$Path)
  if ([string]::IsNullOrEmpty($CommandLine)) { return $false }
  $pattern = '(?i)' + [regex]::Escape($Path) + '(?=\\|"|\s|$)'
  return [regex]::IsMatch($CommandLine, $pattern)
}

function Get-MatchingProcesses {
  param([string]$Name)
  try {
    Get-CimInstance Win32_Process -Filter "Name='$Name'" -ErrorAction Stop
  } catch {
    @()
  }
}

$stopped = 0
$nodeProcesses = Get-MatchingProcesses -Name 'node.exe' | Where-Object {
  Test-PathInCommandLine -CommandLine $_.CommandLine -Path $InstallDir -or
  Test-PathInCommandLine -CommandLine $_.CommandLine -Path $runnerPath
}
foreach ($process in $nodeProcesses) {
  if ($process.ProcessId -eq $PID) { continue }
  try {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
    Write-Host "stopped node.exe pid=$($process.ProcessId)"
    $stopped += 1
  } catch {
    Write-Warning "could not stop node.exe pid=$($process.ProcessId): $($_.Exception.Message)"
  }
}

# Give start-runner.ps1 a moment to observe the stop flag and exit on its own.
Start-Sleep -Milliseconds 1500
$wrapperProcesses = @()
foreach ($name in @('powershell.exe', 'pwsh.exe')) {
  $wrapperProcesses += Get-MatchingProcesses -Name $name | Where-Object {
    Test-PathInCommandLine -CommandLine $_.CommandLine -Path $InstallDir -and
    $_.CommandLine -match '(?i)start-runner\.ps1'
  }
}
foreach ($process in $wrapperProcesses) {
  if ($process.ProcessId -eq $PID) { continue }
  try {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
    Write-Host "stopped $($process.Name) pid=$($process.ProcessId)"
    $stopped += 1
  } catch {
    Write-Warning "could not stop $($process.Name) pid=$($process.ProcessId): $($_.Exception.Message)"
  }
}

if ($stopped -eq 0) {
  Write-Host 'no running AstroNexus runner process was found for this installation'
} else {
  Write-Host "stop requested; $stopped process(es) terminated"
}
Write-Host "stop flag: $stopFlag (start-runner.ps1 removes it on its next start)"
