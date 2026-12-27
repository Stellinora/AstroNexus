#Requires -Version 5.1
<#
  AstroNexus Windows device portable supervisor.

  This script is the body behind bin\AstroNexusDevice.exe. It is started hidden by that exe.
  Normal mode: read data\config\device.env, force package-local state paths, start the bundled
  node.exe app\runner.mjs hidden, write logs, and supervise it until the stop event or exit.

  -Check    seed the package layout/config, report readiness without starting the runner.
  -RunOnce  start one runner instance and exit with its status (used by headless tests).
  -Stop     signal the supervisor and wait for it to tear down the runner process tree.

  This file is ASCII-only on purpose so Windows PowerShell 5.1 parses it consistently. The
  package README and config example are UTF-8 and may contain Chinese text.
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$RunOnce,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($PSScriptRoot)) {
    Write-Error 'start-portable.ps1 must be executed from its file path.'
    exit 1
}

$script:BinDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
$script:RootDir = Split-Path -Parent $script:BinDir
$script:RootDir = [System.IO.Path]::GetFullPath($script:RootDir)
if ($script:RootDir.Length -gt 3) {
    $script:RootDir = $script:RootDir.TrimEnd([char]'\', [char]'/')
}

$script:DataDir = Join-Path $script:RootDir 'data'
$script:ConfigDir = Join-Path $script:DataDir 'config'
$script:StateDir = Join-Path $script:DataDir 'state'
$script:DshHomeDir = Join-Path $script:DataDir 'dsh-home'
$script:LogsDir = Join-Path $script:DataDir 'logs'
$script:DefaultWorkDir = Join-Path $script:DataDir 'work'
$script:ConfigExample = Join-Path $script:ConfigDir 'device.env.example'
$script:ConfigFile = Join-Path $script:ConfigDir 'device.env'
$script:StateFile = Join-Path $script:StateDir 'device.json'
$script:LogFile = Join-Path $script:LogsDir 'runner.log'
$script:LauncherLog = Join-Path $script:LogsDir 'launcher.log'
$script:StdoutLog = Join-Path $script:LogsDir 'runner.stdout.log'
$script:StderrLog = Join-Path $script:LogsDir 'runner.stderr.log'
$script:FallbackLog = Join-Path ([System.IO.Path]::GetTempPath()) 'AstroNexusDevicePortable-launcher-error.log'
$script:Utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
$script:NodeExe = Join-Path $script:RootDir 'node\node.exe'
$script:RunnerPath = Join-Path $script:RootDir 'app\runner.mjs'
$script:DshBin = Join-Path $script:RootDir 'runtime\node_modules\@deepseek-ai\dsh\lib\bin.js'
$script:ProfileSeed = Join-Path $script:RootDir 'app\profile-worker'
$script:PluginSeed = Join-Path $script:RootDir 'app\device-permission'
$script:Manifest = $null

try {
    $manifestPath = Join-Path $script:RootDir 'manifest.json'
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
        $script:Manifest = Get-Content -LiteralPath $manifestPath -Raw -ErrorAction Stop | ConvertFrom-Json
    }
} catch {
    $script:Manifest = $null
}

function Get-Timestamp {
    return (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fff')
}

function Write-FallbackLog {
    param([string]$Message)
    try {
        $line = (Get-Timestamp) + ' [launcher] ' + $Message + [Environment]::NewLine
        [System.IO.File]::AppendAllText($script:FallbackLog, $line, $script:Utf8NoBom)
    } catch {
    }
}

function Write-LauncherLog {
    param([string]$Message)
    try {
        $line = (Get-Timestamp) + ' [launcher] ' + $Message + [Environment]::NewLine
        [System.IO.File]::AppendAllText($script:LauncherLog, $line, $script:Utf8NoBom)
    } catch {
        Write-FallbackLog ('could not write launcher.log: ' + $_.Exception.Message)
    }
}

function Write-Console {
    param([string]$Message)
    try { Write-Host $Message } catch { }
}

function Get-PackageIdentity {
    if ($null -eq $script:Manifest) {
        return 'unknown (manifest.json missing or unreadable)'
    }
    return ('{0} channel={1} official={2} signed={3}' -f [string]$script:Manifest.packageVersion, [string]$script:Manifest.channel, [string]$script:Manifest.official, [string]$script:Manifest.signed)
}

function Ensure-PortableDirectories {
    foreach ($dir in @($script:DataDir, $script:ConfigDir, $script:StateDir, $script:DshHomeDir, $script:LogsDir, $script:DefaultWorkDir)) {
        New-Item -ItemType Directory -Force -Path $dir -ErrorAction Stop | Out-Null
    }
}

function Get-InstanceNames {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $key = $script:RootDir.ToUpperInvariant()
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($key)
        $hashBytes = $sha.ComputeHash($bytes)
        $hex = -join ($hashBytes | ForEach-Object { $_.ToString('x2') })
        $suffix = $hex.Substring(0, 16)
    } finally {
        $sha.Dispose()
    }
    return @{
        MutexName = 'Local\AstroNexusDevicePortable-' + $suffix
        StopEventName = 'Local\AstroNexusDevicePortable-' + $suffix + '-stop'
    }
}

function Read-DeviceEnv {
    param([string]$Path)
    $map = @{}
    $lines = [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)
    for ($index = 0; $index -lt $lines.Length; $index++) {
        $line = $lines[$index].Trim()
        if ($index -eq 0) { $line = $line.TrimStart([char]0xFEFF).Trim() }
        if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
        $equals = $line.IndexOf('=')
        if ($equals -lt 1) {
            throw ('invalid device.env line {0}: expected KEY=VALUE' -f ($index + 1))
        }
        $name = $line.Substring(0, $equals).Trim()
        if ($name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
            throw ('invalid device.env variable name at line {0}' -f ($index + 1))
        }
        $value = $line.Substring($equals + 1).Trim()
        if ($value.Length -ge 2) {
            $first = $value[0]
            $last = $value[$value.Length - 1]
            if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                $value = $value.Substring(1, $value.Length - 2)
            }
        }
        $map[$name] = $value
    }
    return $map
}

function Assert-PortableSources {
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
        'app\worker-bundle\locale\en.json',
        'app\worker-bundle\locale\zh.json',
        'app\profile-migrate.mjs',
        'data\config\device.env.example'
    )
    foreach ($relative in $required) {
        $full = Join-Path $script:RootDir $relative
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
            throw ('required package file is missing: ' + $relative)
        }
    }
}

function Sync-DeviceConfig {
    if (-not (Test-Path -LiteralPath $script:ConfigFile -PathType Leaf)) {
        if (-not (Test-Path -LiteralPath $script:ConfigExample -PathType Leaf)) {
            throw 'data\config\device.env and its example are both missing'
        }
        Copy-Item -LiteralPath $script:ConfigExample -Destination $script:ConfigFile -Force -ErrorAction Stop
        Write-LauncherLog 'created data\config\device.env from the example (placeholder values only)'
    }
}

function Sync-WorkerProfile {
    $profileDir = Join-Path $script:DshHomeDir 'profiles\worker'
    $pluginDir = Join-Path $profileDir 'node_modules\@astronexus\dsh-plugin-device-permission'
    $bundleDir = Join-Path $profileDir 'node_modules\@astronexus\dsh-worker-bundle'
    New-Item -ItemType Directory -Force -Path $profileDir, $pluginDir, $bundleDir -ErrorAction Stop | Out-Null
    foreach ($seedFile in @('package.json', 'cordis.patch.yml')) {
        $source = Join-Path $script:ProfileSeed $seedFile
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw ('worker profile seed is incomplete: ' + $source)
        }
        $destination = Join-Path $profileDir $seedFile
        # Existing package.json/cordis.patch.yml is the user/device layer; only seed missing files.
        if (-not (Test-Path -LiteralPath $destination -PathType Leaf)) {
            Copy-Item -LiteralPath $source -Destination $destination -Force -ErrorAction Stop
        }
    }
    $bundleSeed = Join-Path $script:RootDir 'app\worker-bundle'
    foreach ($bundleFile in @('package.json', 'cordis.patch.yml', 'lib\index.js', 'locale\en.json', 'locale\zh.json')) {
        $source = Join-Path $bundleSeed $bundleFile
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw ('worker bundle seed is incomplete: ' + $source)
        }
        $destination = Join-Path $bundleDir $bundleFile
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) -ErrorAction Stop | Out-Null
        Copy-Item -LiteralPath $source -Destination $destination -Force -ErrorAction Stop
    }
    $packagePath = Join-Path $profileDir 'package.json'
    $package = Get-Content -LiteralPath $packagePath -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($null -eq $package.dsh -or $null -eq $package.dsh.profile) {
        throw 'worker profile package.json is missing dsh.profile'
    }
    $bundles = @($package.dsh.profile.bundles)
    if (-not ($bundles -contains '@astronexus/dsh-worker-bundle')) {
        $package.dsh.profile.bundles = @($bundles + '@astronexus/dsh-worker-bundle')
        $packageJson = $package | ConvertTo-Json -Depth 100
        [System.IO.File]::WriteAllText($packagePath, $packageJson + [Environment]::NewLine, $script:Utf8NoBom)
        Write-LauncherLog 'added @astronexus/dsh-worker-bundle to the worker profile bundle list'
    }
    $pluginSeeds = @(
        @{ Source = (Join-Path $script:PluginSeed 'package.json'); Destination = (Join-Path $pluginDir 'package.json') },
        @{ Source = (Join-Path $script:PluginSeed 'index.js'); Destination = (Join-Path $pluginDir 'index.js') }
    )
    foreach ($seed in $pluginSeeds) {
        if (-not (Test-Path -LiteralPath $seed.Source -PathType Leaf)) {
            throw ('device-permission seed is incomplete: ' + $seed.Source)
        }
        Copy-Item -LiteralPath $seed.Source -Destination $seed.Destination -Force -ErrorAction Stop
    }
    $migrateScript = Join-Path $script:RootDir 'app\profile-migrate.mjs'
    $managedPatch = Join-Path $bundleSeed 'cordis.patch.yml'
    $baseline = Join-Path $profileDir '.astronexus-managed-worker.patch.yml'
    $env:ASTRONEXUS_DSH_PACKAGE_JSON = Join-Path $script:RootDir 'runtime\node_modules\@deepseek-ai\dsh\package.json'
    $migrateOutput = & $script:NodeExe $migrateScript (Join-Path $profileDir 'cordis.patch.yml') $managedPatch $baseline 2>&1
    $migrateCode = $LASTEXITCODE
    if ($migrateCode -ne 0) {
        Write-LauncherLog ('worker profile patch migration failed; existing profile patch kept: ' + ($migrateOutput -join ' '))
    } else {
        Write-LauncherLog 'migrated legacy worker profile rows into the worker bundle layer'
    }
    Remove-Item Env:ASTRONEXUS_DSH_PACKAGE_JSON -ErrorAction SilentlyContinue
}

function Test-ConfigUsable {
    param([hashtable]$Map, [string]$Name)
    if (-not $Map.ContainsKey($Name)) { return $false }
    $value = [string]$Map[$Name]
    if ([string]::IsNullOrWhiteSpace($value)) { return $false }
    if ($value -like 'REPLACE_WITH_*') { return $false }
    return $true
}

function Test-StateFileReady {
    if (-not (Test-Path -LiteralPath $script:StateFile -PathType Leaf)) { return $false }
    try {
        $state = Get-Content -LiteralPath $script:StateFile -Raw -ErrorAction Stop | ConvertFrom-Json
        if ([string]::IsNullOrWhiteSpace([string]$state.agentId)) { return $false }
        if ([string]::IsNullOrWhiteSpace([string]$state.token)) { return $false }
        $expires = $null
        if ($state.PSObject.Properties.Match('tokenExpiresAt').Count -gt 0) {
            $expires = $state.tokenExpiresAt
        }
        if ($null -ne $expires -and -not [string]::IsNullOrWhiteSpace([string]$expires)) {
            $expiresNumber = 0.0
            if ([double]::TryParse([string]$expires, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$expiresNumber)) {
                $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                if ($expiresNumber -le $now) { return $false }
            }
        }
        return $true
    } catch {
        return $false
    }
}

function Get-CredentialMode {
    param([hashtable]$Map)
    if (Test-StateFileReady) { return 'state' }
    if (Test-ConfigUsable -Map $Map -Name 'ASTRO_PAIR_CODE') { return 'pairing' }
    if ((Test-ConfigUsable -Map $Map -Name 'ASTRO_TOKEN') -and (Test-ConfigUsable -Map $Map -Name 'ASTRO_AGENT_ID')) { return 'static' }
    return ''
}

function Get-ConfigProblems {
    param([hashtable]$Map)
    $problems = New-Object System.Collections.ArrayList
    $url = ''
    if ($Map.ContainsKey('ASTRO_EXECUTOR_URL')) { $url = [string]$Map['ASTRO_EXECUTOR_URL'] }
    if ([string]::IsNullOrWhiteSpace($url)) {
        [void]$problems.Add('ASTRO_EXECUTOR_URL is missing')
    } elseif ($url -match 'cloud\.example') {
        [void]$problems.Add('ASTRO_EXECUTOR_URL still uses the example host')
    } elseif ($url -notmatch '^https?://') {
        [void]$problems.Add('ASTRO_EXECUTOR_URL must start with http:// or https://')
    }
    if ((Get-CredentialMode -Map $Map) -eq '') {
        [void]$problems.Add('no usable device credential: set ASTRO_PAIR_CODE, or ASTRO_TOKEN and ASTRO_AGENT_ID, or provide data\state\device.json')
    }
    return $problems
}

function Resolve-PortablePath {
    param([string]$Value, [string]$DefaultPath)
    if ([string]::IsNullOrWhiteSpace($Value)) {
        $candidate = $DefaultPath
    } elseif ([System.IO.Path]::IsPathRooted($Value)) {
        $candidate = $Value
    } else {
        $candidate = Join-Path $script:RootDir $Value
    }
    return [System.IO.Path]::GetFullPath($candidate)
}

function Set-RunnerEnvironment {
    param([hashtable]$Map)

    $inheritedNames = @([System.Environment]::GetEnvironmentVariables().Keys)
    foreach ($name in $inheritedNames) {
        if ([string]$name -like 'ASTRO_*') {
            [System.Environment]::SetEnvironmentVariable([string]$name, $null, 'Process')
        }
    }
    foreach ($key in $Map.Keys) {
        [System.Environment]::SetEnvironmentVariable([string]$key, [string]$Map[$key], 'Process')
    }

    $cwd = Resolve-PortablePath -Value ([string]$Map['ASTRO_CWD']) -DefaultPath $script:DefaultWorkDir
    New-Item -ItemType Directory -Force -Path $cwd -ErrorAction Stop | Out-Null

    $roots = New-Object System.Collections.ArrayList
    $rootsValue = ''
    if ($Map.ContainsKey('ASTRO_ROOTS')) { $rootsValue = [string]$Map['ASTRO_ROOTS'] }
    if (-not [string]::IsNullOrWhiteSpace($rootsValue)) {
        foreach ($part in $rootsValue.Split(';')) {
            if ([string]::IsNullOrWhiteSpace($part)) { continue }
            [void]$roots.Add((Resolve-PortablePath -Value $part.Trim() -DefaultPath $cwd))
        }
    }
    if ($roots.Count -eq 0) { [void]$roots.Add($cwd) }
    $rootsJoined = ($roots.ToArray([string])) -join ';'

    $nodeDir = Split-Path -Parent $script:NodeExe
    $currentPath = [System.Environment]::GetEnvironmentVariable('PATH', 'Process')
    if ([string]::IsNullOrWhiteSpace($currentPath)) { $currentPath = $nodeDir } else { $currentPath = $nodeDir + ';' + $currentPath }
    [System.Environment]::SetEnvironmentVariable('PATH', $currentPath, 'Process')

    [System.Environment]::SetEnvironmentVariable('DSH_HOME', $script:DshHomeDir, 'Process')
    [System.Environment]::SetEnvironmentVariable('ASTRO_STATE_FILE', $script:StateFile, 'Process')
    [System.Environment]::SetEnvironmentVariable('ASTRO_LOG_FILE', $script:LogFile, 'Process')
    [System.Environment]::SetEnvironmentVariable('ASTRO_CWD', $cwd, 'Process')
    [System.Environment]::SetEnvironmentVariable('ASTRO_ROOTS', $rootsJoined, 'Process')
    [System.Environment]::SetEnvironmentVariable('ASTRO_DSH_PROFILE', 'worker', 'Process')

    $dshArgs = @($script:DshBin)
    $modelPatch = ''
    if ($Map.ContainsKey('DEVICE_MODEL_PATCH')) { $modelPatch = [string]$Map['DEVICE_MODEL_PATCH'] }
    if (-not [string]::IsNullOrWhiteSpace($modelPatch)) {
        $resolvedPatch = Resolve-PortablePath -Value $modelPatch -DefaultPath $script:RootDir
        if (-not (Test-Path -LiteralPath $resolvedPatch -PathType Leaf)) {
            throw 'DEVICE_MODEL_PATCH points to a file that does not exist'
        }
        $dshArgs += '--patch'
        $dshArgs += $resolvedPatch
    }
    $dshArgsJson = ConvertTo-Json -InputObject ([string[]]$dshArgs) -Compress
    if (-not $dshArgsJson.StartsWith('[')) {
        throw 'launcher failed to create the ASTRO_DSH_ARGS JSON array'
    }
    [System.Environment]::SetEnvironmentVariable('ASTRO_DSH_COMMAND', $script:NodeExe, 'Process')
    [System.Environment]::SetEnvironmentVariable('ASTRO_DSH_ARGS', $dshArgsJson, 'Process')
    [System.Environment]::SetEnvironmentVariable('DEVICE_MODEL_PATCH', $null, 'Process')

    return @{
        Cwd = $cwd
        Roots = $rootsJoined
        DshHome = $script:DshHomeDir
        StateFile = $script:StateFile
        LogFile = $script:LogFile
        DshArgsJson = $dshArgsJson
        NodeDir = $nodeDir
    }
}

function Start-RunnerProcess {
    if (-not (Test-Path -LiteralPath $script:NodeExe -PathType Leaf)) {
        throw 'bundled node.exe is missing'
    }
    if (-not (Test-Path -LiteralPath $script:RunnerPath -PathType Leaf)) {
        throw 'bundled app\runner.mjs is missing'
    }
    try {
        $process = Start-Process -FilePath $script:NodeExe `
            -ArgumentList @(('"' + $script:RunnerPath + '"')) `
            -WorkingDirectory $script:RootDir `
            -WindowStyle Hidden `
            -PassThru `
            -RedirectStandardOutput $script:StdoutLog `
            -RedirectStandardError $script:StderrLog `
            -ErrorAction Stop
    } catch {
        throw ('could not start the node runner: ' + $_.Exception.Message)
    }
    if ($null -eq $process) { throw 'the node runner did not start' }
    return $process
}

function Stop-RunnerProcessTree {
    param([int]$ProcessId)
    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    try {
        $killer = Start-Process -FilePath $taskkill -ArgumentList @('/PID', [string]$ProcessId, '/T', '/F') -WindowStyle Hidden -PassThru -Wait -ErrorAction Stop
        if ($killer.ExitCode -eq 0) { return $true }
        Write-LauncherLog ('taskkill exited with code ' + $killer.ExitCode + ' for pid ' + $ProcessId)
    } catch {
        Write-LauncherLog ('taskkill failed for pid ' + $ProcessId + ': ' + $_.Exception.Message)
    }
    try {
        Stop-Process -Id $ProcessId -Force -ErrorAction Stop
        return $true
    } catch {
        Write-LauncherLog ('could not stop pid ' + $ProcessId + ': ' + $_.Exception.Message)
        return $false
    }
}

function Invoke-Supervisor {
    param(
        [System.Threading.EventWaitHandle]$StopEvent,
        [switch]$Once
    )
    $result = 0
    while ($true) {
        $child = $null
        $stopRequested = $false
        $childExitCode = 0
        try {
            $child = Start-RunnerProcess
            Write-LauncherLog ('runner started pid=' + $child.Id)
            while (-not $child.WaitForExit(500)) {
                if ($StopEvent.WaitOne(0)) {
                    $stopRequested = $true
                    break
                }
            }
            if ($stopRequested) {
                Write-LauncherLog 'stop requested; terminating the runner process tree'
                [void](Stop-RunnerProcessTree -ProcessId $child.Id)
            }
            $exited = $false
            try { $exited = $child.WaitForExit(10000) } catch { }
            if (-not $exited) {
                Write-LauncherLog ('runner pid ' + $child.Id + ' did not exit after stop; forcing termination')
                try { Stop-Process -Id $child.Id -Force -ErrorAction Stop } catch { }
                try { [void]$child.WaitForExit(5000) } catch { }
            }
            try { $childExitCode = [int]$child.ExitCode } catch { $childExitCode = -1 }
            Write-LauncherLog ('runner exited code=' + $childExitCode)
        } finally {
            if ($null -ne $child) { $child.Dispose() }
        }
        if ($stopRequested) { $result = 0; break }
        if ($Once) { $result = $childExitCode; break }
        Write-LauncherLog 'runner exited unexpectedly; restarting in 10 seconds'
        if ($StopEvent.WaitOne(10000)) { $result = 0; break }
    }
    return $result
}

function Invoke-StopMode {
    $names = Get-InstanceNames
    $stopEvent = $null
    try {
        try {
            $stopEvent = [System.Threading.EventWaitHandle]::OpenExisting($names.StopEventName)
        } catch [System.Threading.WaitHandleCannotBeOpenedException] {
            $stopEvent = $null
        } catch {
            $stopEvent = $null
        }

        $mutex = [System.Threading.Mutex]::new($false, $names.MutexName)
        $acquired = $false
        try {
            if ($null -ne $stopEvent) {
                [void]$stopEvent.Set()
                Write-LauncherLog 'stop requested by another process'
                try { $acquired = $mutex.WaitOne(30000) } catch [System.Threading.AbandonedMutexException] { $acquired = $true }
                if (-not $acquired) {
                    Write-LauncherLog 'stop timed out waiting for the launcher to exit'
                    Write-Console 'Stop timed out: the background launcher is still running. See data\logs\launcher.log.'
                    return 1
                }
            } else {
                try { $acquired = $mutex.WaitOne(1500) } catch [System.Threading.AbandonedMutexException] { $acquired = $true }
                if (-not $acquired) {
                    Write-LauncherLog 'stop found a busy instance but no stop event yet; retry in a moment'
                    Write-Console 'A launcher instance is starting. Retry the stop command in a moment.'
                    return 1
                }
            }

            $orphans = @()
            try {
                $orphans = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop | Where-Object {
                    $_.CommandLine -and $_.CommandLine.IndexOf($script:RunnerPath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
                })
            } catch {
                Write-LauncherLog ('could not check for orphan node runner processes: ' + $_.Exception.Message)
            }
            foreach ($orphan in $orphans) {
                Write-LauncherLog ('stopping leftover runner pid ' + $orphan.ProcessId)
                [void](Stop-RunnerProcessTree -ProcessId ([int]$orphan.ProcessId))
            }

            if ($null -ne $stopEvent) {
                Write-LauncherLog 'launcher stopped'
                Write-Console 'Launcher stopped.'
            } else {
                Write-LauncherLog 'no launcher was running'
                Write-Console 'No launcher was running.'
            }
            try { $mutex.ReleaseMutex() } catch { }
            return 0
        } finally {
            $mutex.Dispose()
        }
    } finally {
        if ($null -ne $stopEvent) { $stopEvent.Dispose() }
    }
}

function Show-CheckResult {
    param(
        [hashtable]$Config,
        [hashtable]$EnvironmentInfo,
        [object[]]$Problems
    )
    Write-Console 'AstroNexus Windows portable device package'
    Write-Console ('  package      : ' + (Get-PackageIdentity))
    Write-Console ('  root         : ' + $script:RootDir)
    Write-Console ('  credentials  : ' + (Get-CredentialMode -Map $Config))
    Write-Console ('  state file   : ' + $EnvironmentInfo.StateFile)
    Write-Console ('  DSH_HOME     : ' + $EnvironmentInfo.DshHome)
    Write-Console ('  logs         : ' + $EnvironmentInfo.LogFile)
    Write-Console ('  work CWD     : ' + $EnvironmentInfo.Cwd)
    Write-Console ('  work roots   : ' + $EnvironmentInfo.Roots)
    $checkArgs = @(ConvertFrom-Json -InputObject $EnvironmentInfo.DshArgsJson)
    Write-Console ('  launcher args: JSON array with ' + $checkArgs.Count + ' element(s)')
    if ($null -ne $Problems -and $Problems.Count -gt 0) {
        Write-Console '  configuration: NOT READY'
        foreach ($problem in $Problems) {
            Write-Console ('    - ' + [string]$problem)
            Write-LauncherLog ('check problem: ' + [string]$problem)
        }
    } else {
        Write-Console '  configuration: ready'
        Write-LauncherLog 'check: configuration ready'
    }
    Write-Console '  This check did not start the runner or contact the cloud.'
}

# ---------------------------------------------------------------------------------------------
# Entry
# ---------------------------------------------------------------------------------------------

try {
    Ensure-PortableDirectories

    if ($Stop) {
        exit (Invoke-StopMode)
    }

    $names = Get-InstanceNames
    $mutex = [System.Threading.Mutex]::new($false, $names.MutexName)
    $haveMutex = $false
    $stopEvent = $null
    try {
        try { $haveMutex = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $haveMutex = $true }
        if (-not $haveMutex) {
            Write-LauncherLog 'another portable launcher instance is already running; this invocation exits'
            if ($Check) { Write-Console 'Another portable launcher instance is already running.' }
            exit 0
        }

        if (-not $Check) {
            $stopEvent = [System.Threading.EventWaitHandle]::new($false, [System.Threading.EventResetMode]::ManualReset, $names.StopEventName)
            [void]$stopEvent.Reset()
        }

        Assert-PortableSources
        Sync-DeviceConfig
        Sync-WorkerProfile
        $config = Read-DeviceEnv -Path $script:ConfigFile
        $problems = @(Get-ConfigProblems -Map $config)

        if (-not $Check -and $problems.Count -gt 0) {
            foreach ($problem in $problems) {
                Write-LauncherLog ('configuration not ready: ' + [string]$problem)
            }
            Write-Console 'Configuration is not ready. See data\logs\launcher.log.'
            exit 2
        }

        $environmentInfo = Set-RunnerEnvironment -Map $config

        if ($Check) {
            Show-CheckResult -Config $config -EnvironmentInfo $environmentInfo -Problems $problems
            if ($problems.Count -gt 0) { exit 2 }
            exit 0
        }

        Write-LauncherLog ('package: ' + (Get-PackageIdentity))
        Write-LauncherLog ('starting supervisor (mode=' + $(if ($RunOnce) { 'run-once' } else { 'supervisor' }) + ')')
        Write-LauncherLog ('state file=' + $environmentInfo.StateFile + '; DSH_HOME=' + $environmentInfo.DshHome + '; log=' + $environmentInfo.LogFile)
        $exitCode = Invoke-Supervisor -StopEvent $stopEvent -Once:$RunOnce
        exit $exitCode
    } finally {
        if ($null -ne $stopEvent) { $stopEvent.Dispose() }
        if ($haveMutex) { try { [void]$mutex.ReleaseMutex() } catch { } }
        $mutex.Dispose()
    }
} catch {
    Write-LauncherLog ('launcher failed: ' + $_.Exception.Message)
    Write-Console ('ERROR: ' + $_.Exception.Message)
    exit 1
}
