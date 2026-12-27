#requires -Version 5.1
<#
.SYNOPSIS
  Install or upgrade a per-user AstroNexus Windows device runtime.

.DESCRIPTION
  Copies the bundled Node.js + DSH runtime, worker profile seed, reference device runner
  and device-permission plugin into %LOCALAPPDATA%\AstroNexus (or -InstallDir). It seeds
  dsh-home\profiles\worker, links the device-permission plugin with the bundled dsh CLI,
  proves the worker profile composes without warnings, writes a placeholder configuration
  file, and registers a log-on scheduled task (or a Startup shortcut fallback) for the
  current user. It never needs admin, never changes system PATH, and never writes a real
  device token or provider key.

  The self-extracting installer invokes this file through bootstrap.cjs. The payload is
  extracted to a temporary directory, so the installer can be run repeatedly: an existing
  installation is upgraded while dsh-home, logs and an existing config\device.env are kept.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = '',
  [switch]$NoTask,
  [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:LogPath = $null

function Write-InstallLog {
  param(
    [string]$Message,
    [ValidateSet('INFO', 'WARN', 'ERROR', 'OK')]
    [string]$Level = 'INFO'
  )
  $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fffK'), $Level, $Message
  Write-Host $line
  if ($null -ne $script:LogPath) {
    try { Add-Content -LiteralPath $script:LogPath -Value $line -Encoding UTF8 } catch { }
  }
}

function Copy-Tree {
  param(
    [string]$Source,
    [string]$Destination,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
    throw "payload directory missing: $Label ($Source)"
  }
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null
  & robocopy.exe $Source $Destination /E /R:2 /W:2 /NP /NFL /NDL /NJH /NJS /MT:8 | Out-Null
  $robocopyCode = $LASTEXITCODE
  if ($robocopyCode -ge 8) {
    throw "robocopy failed while copying $Label (exit $robocopyCode)"
  }
  Write-InstallLog "copied $Label" 'OK'
}

function Invoke-Captured {
  param(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$OutFile,
    [string]$ErrFile
  )
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $FilePath @Arguments 1> $OutFile 2> $ErrFile
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Get-TaskArguments {
  param([string]$RunnerScript)
  return '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $RunnerScript + '"'
}

function Remove-StartupShortcut {
  $shortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'AstroNexus Device Runner.lnk'
  if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) {
    Remove-Item -LiteralPath $shortcutPath -Force -ErrorAction SilentlyContinue
  }
}

try {
  $sourceRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
  $sourceManifest = Join-Path $sourceRoot 'manifest.json'
  if (-not (Test-Path -LiteralPath $sourceManifest -PathType Leaf)) {
    throw "payload manifest not found: $sourceManifest (run the self-extracting installer or its extracted install.ps1)"
  }

  if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    if (-not [string]::IsNullOrWhiteSpace($env:ASTRO_DEVICE_INSTALL_DIR)) {
      $InstallDir = $env:ASTRO_DEVICE_INSTALL_DIR
    } else {
      $InstallDir = Join-Path $env:LOCALAPPDATA 'AstroNexus'
    }
  }
  if (-not [System.IO.Path]::IsPathRooted($InstallDir)) {
    $InstallDir = Join-Path (Get-Location).Path $InstallDir
  }
  $InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
  if ($InstallDir.Length -gt 3) { $InstallDir = $InstallDir.TrimEnd('\') }
  if ($env:ASTRO_DEVICE_NO_TASK -eq '1') { $NoTask = $true }

  $driveRoot = [System.IO.Path]::GetPathRoot($InstallDir).TrimEnd('\')
  if ($InstallDir.TrimEnd('\') -eq $driveRoot) { throw "refusing to install into a drive root: $InstallDir" }
  $profileRoot = [System.IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\')
  $localAppDataRoot = [System.IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
  if ($InstallDir -eq $profileRoot -or $InstallDir -eq $localAppDataRoot) {
    throw "refusing to install directly into the user profile or LocalAppData: $InstallDir"
  }
  if ($sourceRoot.TrimEnd('\') -eq $InstallDir) {
    throw 'the payload source and install target are the same directory'
  }

  $manifest = Get-Content -LiteralPath $sourceManifest -Raw | ConvertFrom-Json
  if ($manifest.platform -ne 'win32-x64') {
    throw "unsupported payload platform: $($manifest.platform)"
  }
  Write-InstallLog ("AstroNexus Device Setup {0} (node {1}, dsh {2})" -f $manifest.packageVersion, $manifest.components.node, $manifest.components.dsh)

  $verified = 0
  foreach ($entry in @($manifest.files)) {
    $relative = ([string]$entry.path) -replace '/', '\'
    $file = Join-Path $sourceRoot $relative
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
      throw "payload is missing manifest file: $relative"
    }
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne ([string]$entry.sha256).ToLowerInvariant()) {
      throw "payload hash mismatch for $relative; rebuild the installer"
    }
    $verified += 1
  }
  if ($verified -eq 0) { throw 'manifest has no files[] entries' }
  Write-InstallLog "verified $verified payload files against manifest" 'OK'

  $existingInstall = $false
  if (Test-Path -LiteralPath $InstallDir -PathType Container) {
    if (Test-Path -LiteralPath (Join-Path $InstallDir 'manifest.json') -PathType Leaf) {
      $existingInstall = $true
    } else {
      $existingChildren = @(Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction Stop)
      if ($existingChildren.Count -gt 0 -and -not $Force) {
        throw "target directory is not empty and is not an AstroNexus install: $InstallDir (use -Force only if you are sure)"
      }
    }
  }
  if ($existingInstall) {
    Write-InstallLog "existing installation detected; upgrading in place (dsh-home, logs and config\device.env are preserved)" 'WARN'
  }

  $nodeDir = Join-Path $InstallDir 'node'
  $runtimeDir = Join-Path $InstallDir 'runtime'
  $logsDir = Join-Path $InstallDir 'logs'
  $configDir = Join-Path $InstallDir 'config'
  $dshHome = Join-Path $InstallDir 'dsh-home'
  New-Item -ItemType Directory -Force -Path $InstallDir, $logsDir, $configDir, $dshHome | Out-Null
  $script:LogPath = Join-Path $logsDir 'install.log'
  Write-InstallLog "source: $sourceRoot"
  Write-InstallLog "target: $InstallDir"

  if ($existingInstall) {
    $oldStop = Join-Path $InstallDir 'scripts\stop-runner.ps1'
    if (Test-Path -LiteralPath $oldStop -PathType Leaf) {
      try {
        & $oldStop -InstallDir $InstallDir | Out-Null
      } catch {
        Write-InstallLog "could not stop the previous runner: $($_.Exception.Message)" 'WARN'
      }
    }
  }

  foreach ($name in @('node', 'runtime', 'device', 'scripts')) {
    $path = Join-Path $InstallDir $name
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Recurse -Force
    }
  }
  Copy-Tree -Source (Join-Path $sourceRoot 'node') -Destination $nodeDir -Label 'bundled Node.js'
  Copy-Tree -Source (Join-Path $sourceRoot 'runtime') -Destination $runtimeDir -Label 'bundled DSH runtime'
  Copy-Tree -Source (Join-Path $sourceRoot 'device') -Destination (Join-Path $InstallDir 'device') -Label 'device runner and profile seed'
  Copy-Tree -Source (Join-Path $sourceRoot 'scripts') -Destination (Join-Path $InstallDir 'scripts') -Label 'device scripts'
  Copy-Item -LiteralPath (Join-Path $sourceRoot 'manifest.json') -Destination (Join-Path $InstallDir 'manifest.json') -Force
  $sourceReadme = Join-Path $sourceRoot 'README.md'
  if (Test-Path -LiteralPath $sourceReadme -PathType Leaf) {
    Copy-Item -LiteralPath $sourceReadme -Destination (Join-Path $InstallDir 'README.md') -Force
    Write-InstallLog 'copied README.md' 'OK'
  }

  $sourceConfigExample = Join-Path $sourceRoot 'config\device.env.example'
  if (-not (Test-Path -LiteralPath $sourceConfigExample -PathType Leaf)) {
    throw "payload is missing config\device.env.example"
  }
  $targetConfigExample = Join-Path $configDir 'device.env.example'
  Copy-Item -LiteralPath $sourceConfigExample -Destination $targetConfigExample -Force
  $targetConfig = Join-Path $configDir 'device.env'
  if (-not (Test-Path -LiteralPath $targetConfig -PathType Leaf)) {
    Copy-Item -LiteralPath $targetConfigExample -Destination $targetConfig
    Write-InstallLog 'created config\device.env from the example (placeholders only; no token or provider key was written)' 'WARN'
  } else {
    Write-InstallLog 'kept existing config\device.env' 'OK'
  }

  $nodeExe = Join-Path $nodeDir 'node.exe'
  $dshBin = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
  $installedNodeVersion = (& $nodeExe --version | Out-String).Trim()
  if ($installedNodeVersion -ne ('v' + $manifest.components.node)) {
    throw "installed node.exe reports '$installedNodeVersion', expected v$($manifest.components.node)"
  }

  $profileDir = Join-Path $dshHome 'profiles\worker'
  $seedDir = Join-Path $InstallDir 'device\profile-worker'
  New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
  foreach ($seedFile in @('package.json', 'cordis.patch.yml')) {
    $seedPath = Join-Path $seedDir $seedFile
    if (-not (Test-Path -LiteralPath $seedPath -PathType Leaf)) {
      throw "worker profile seed is missing $seedFile"
    }
    $targetPath = Join-Path $profileDir $seedFile
    # An existing package.json/cordis.patch.yml is the user/device layer and must survive
    # upgrades. Only seed a missing file; managed rows live in the worker bundle.
    if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
      Copy-Item -LiteralPath $seedPath -Destination $targetPath -Force
    }
  }

  $env:DSH_HOME = $dshHome
  $env:PATH = "$nodeDir;$runtimeDir;$env:PATH"
  $bundleDir = Join-Path $InstallDir 'device\worker-bundle'
  $bundleOut = Join-Path $logsDir 'worker-bundle-add.out.log'
  $bundleErr = Join-Path $logsDir 'worker-bundle-add.err.log'
  $bundleCode = Invoke-Captured -FilePath $nodeExe -Arguments @($dshBin, 'plugin', '--profile', 'worker', 'add', $bundleDir) -OutFile $bundleOut -ErrFile $bundleErr
  if ($bundleCode -ne 0) {
    throw "dsh plugin --profile worker add worker-bundle failed with exit $bundleCode (see $bundleOut and $bundleErr)"
  }
  Write-InstallLog 'linked worker bundle into worker profile' 'OK'

  $pluginDir = Join-Path $InstallDir 'device\device-permission'
  $pluginOut = Join-Path $logsDir 'plugin-add.out.log'
  $pluginErr = Join-Path $logsDir 'plugin-add.err.log'
  $pluginCode = Invoke-Captured -FilePath $nodeExe -Arguments @($dshBin, 'plugin', '--profile', 'worker', 'add', $pluginDir) -OutFile $pluginOut -ErrFile $pluginErr
  if ((Test-Path -LiteralPath $pluginOut) -and ((Get-Item -LiteralPath $pluginOut).Length -gt 0)) {
    foreach ($line in @(Get-Content -LiteralPath $pluginOut -ErrorAction SilentlyContinue)) {
      if (-not [string]::IsNullOrWhiteSpace($line)) { Write-InstallLog ("  plugin: " + $line) }
    }
  }
  if ($pluginCode -ne 0) {
    throw "dsh plugin --profile worker add failed with exit $pluginCode (see $pluginOut and $pluginErr)"
  }
  Write-InstallLog 'linked device-permission into worker profile' 'OK'

  $migrateScript = Join-Path $InstallDir 'device\profile-migrate.mjs'
  $managedPatch = Join-Path $bundleDir 'cordis.patch.yml'
  $baseline = Join-Path $profileDir '.astronexus-managed-worker.patch.yml'
  $migrateOut = Join-Path $logsDir 'profile-migrate.out.log'
  $migrateErr = Join-Path $logsDir 'profile-migrate.err.log'
  $env:ASTRONEXUS_DSH_PACKAGE_JSON = Join-Path $runtimeDir 'node_modules\@deepseek-ai\dsh\package.json'
  $migrateCode = Invoke-Captured -FilePath $nodeExe -Arguments @($migrateScript, (Join-Path $profileDir 'cordis.patch.yml'), $managedPatch, $baseline) -OutFile $migrateOut -ErrFile $migrateErr
  if ($migrateCode -ne 0) {
    Write-InstallLog 'worker profile patch migration failed; existing profile patch kept' 'WARN'
  } else {
    Write-InstallLog 'migrated legacy worker profile rows into the worker bundle layer' 'OK'
  }
  Remove-Item Env:ASTRONEXUS_DSH_PACKAGE_JSON -ErrorAction SilentlyContinue

  $dumpOut = Join-Path $dshHome 'composed-worker.yml'
  $dumpErr = Join-Path $logsDir 'dump-config.err.log'
  $dumpCode = Invoke-Captured -FilePath $nodeExe -Arguments @($dshBin, '--profile', 'worker', '--dump-config') -OutFile $dumpOut -ErrFile $dumpErr
  if ($dumpCode -ne 0) {
    throw "worker profile --dump-config failed with exit $dumpCode (see $dumpOut and $dumpErr)"
  }
  if ((Test-Path -LiteralPath $dumpErr) -and ((Get-Item -LiteralPath $dumpErr).Length -gt 0)) {
    $dumpErrorText = (Get-Content -LiteralPath $dumpErr -Raw).Trim()
    throw "worker profile --dump-config wrote warnings: $dumpErrorText"
  }
  $composed = Get-Content -LiteralPath $dumpOut -Raw
  if ($composed -notmatch 'id:\s*astronexus-device-permission') {
    throw 'worker profile composes, but astronexus-device-permission is missing from it'
  }
  if ($composed -notmatch 'id:\s*headless-runner') {
    throw 'worker profile composes, but headless-runner is missing from it'
  }
  if ($composed -notmatch 'execution worker') {
    throw 'worker profile composes, but the worker bundle persona is missing from it'
  }
  Write-InstallLog 'worker profile composes with exit 0 and no warnings' 'OK'

  $runnerScript = Join-Path $InstallDir 'scripts\start-runner.ps1'
  if (-not (Test-Path -LiteralPath $runnerScript -PathType Leaf)) {
    throw "start-runner.ps1 was not copied into $runnerScript"
  }
  $startupMode = 'not registered'
  if ($NoTask) {
    Write-InstallLog 'log-on scheduled task was not registered (-NoTask)' 'WARN'
    $startupMode = 'not registered (-NoTask)'
  } else {
    $taskRegistered = $false
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (-not (Test-Path -LiteralPath $psExe -PathType Leaf)) {
      $psExe = Join-Path $PSHOME 'powershell.exe'
    }
    $taskArguments = Get-TaskArguments -RunnerScript $runnerScript
    try {
      $action = New-ScheduledTaskAction -Execute $psExe -Argument $taskArguments -WorkingDirectory $InstallDir
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
      $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
      Register-ScheduledTask -TaskName 'AstroNexusDeviceRunner' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'AstroNexus device runner (starts at logon for the current user)' -Force | Out-Null
      $taskRegistered = $true
      Remove-StartupShortcut
      Write-InstallLog 'registered scheduled task AstroNexusDeviceRunner (at logon, current user)' 'OK'
      $startupMode = 'scheduled task AstroNexusDeviceRunner'
    } catch {
      Write-InstallLog "scheduled task registration failed, trying a Startup shortcut: $($_.Exception.Message)" 'WARN'
    }
    if (-not $taskRegistered) {
      try {
        $shortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'AstroNexus Device Runner.lnk'
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $psExe
        $shortcut.Arguments = $taskArguments
        $shortcut.WorkingDirectory = $InstallDir
        $shortcut.WindowStyle = 7
        $shortcut.Description = 'AstroNexus device runner (starts at logon for the current user)'
        $shortcut.Save()
        Write-InstallLog "registered Startup shortcut: $shortcutPath" 'OK'
        $startupMode = 'Startup shortcut'
      } catch {
        Write-InstallLog "could not register a Startup shortcut: $($_.Exception.Message)" 'WARN'
      }
    }
  }

  Write-InstallLog 'installation complete' 'OK'
  Write-Host ''
  Write-Host "Installed to: $InstallDir"
  Write-Host "Node.js $($manifest.components.node), DSH $($manifest.components.dsh), package $($manifest.packageVersion)"
  Write-Host "Edit configuration: $(Join-Path $configDir 'device.env')"
  Write-Host '  Replace ASTRO_EXECUTOR_URL, ASTRO_AGENT_ID and ASTRO_TOKEN (placeholders were created; no token was written).'
  Write-Host "Log-on startup: $startupMode"
  Write-Host "Start now: powershell -NoProfile -ExecutionPolicy Bypass -File `"$runnerScript`""
  Write-Host "Diagnose:  powershell -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $InstallDir 'scripts\diagnose.ps1')`""
  Write-Host "Uninstall: powershell -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $InstallDir 'scripts\uninstall.ps1')`""
  Write-Host "Logs: $(Join-Path $logsDir 'runner.log')"
  Write-Host 'No credentials were written by this installer. This is an unsigned prototype.'
  exit 0
} catch {
  $message = $_.Exception.Message
  Write-InstallLog "INSTALL FAILED: $message" 'ERROR'
  Write-Host ''
  Write-Host "Installation failed: $message"
  if ($null -ne $script:LogPath) { Write-Host "See $script:LogPath" }
  exit 1
}
