#Requires -Version 5.1
<#
  Read-only diagnostic for the AstroNexus Windows portable device package.
  It prints package identity, component versions, required files, config readiness (without
  printing secret values), state-log presence, whether a launcher stop event exists, and the
  tail of the launcher/runner logs. It does not start or stop anything and does not contact
  the cloud.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$binDir = Join-Path $root 'bin'
$nodeExe = Join-Path $root 'node\node.exe'
$dshBin = Join-Path $root 'runtime\node_modules\@deepseek-ai\dsh\lib\bin.js'
$manifestPath = Join-Path $root 'manifest.json'
$configFile = Join-Path $root 'data\config\device.env'
$stateFile = Join-Path $root 'data\state\device.json'
$logsDir = Join-Path $root 'data\logs'
$launcherLog = Join-Path $logsDir 'launcher.log'
$runnerLog = Join-Path $logsDir 'runner.log'
$runnerStderr = Join-Path $logsDir 'runner.stderr.log'

function Write-Section {
    param([string]$Title)
    Write-Host ''
    Write-Host ('== ' + $Title + ' ==')
}

function Show-Value {
    param([string]$Name, [string]$Value)
    Write-Host ('{0}: {1}' -f $Name, $Value)
}

function Get-ProcessEventName {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($root.ToUpperInvariant())
        $hash = $sha.ComputeHash($bytes)
        $hex = -join ($hash | ForEach-Object { $_.ToString('x2') })
        return ('Local\AstroNexusDevicePortable-' + $hex.Substring(0, 16) + '-stop')
    } finally {
        $sha.Dispose()
    }
}

Write-Host 'AstroNexus portable device diagnostic'
Show-Value 'root' $root

Write-Section 'Package'
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
    try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -ErrorAction Stop | ConvertFrom-Json
        Show-Value 'packageVersion' ([string]$manifest.packageVersion)
        Show-Value 'channel' ([string]$manifest.channel)
        Show-Value 'official' ([string]$manifest.official)
        Show-Value 'test' ([string]$manifest.test)
        Show-Value 'release' ([string]$manifest.release)
        Show-Value 'signed' ([string]$manifest.signed)
        Show-Value 'buildId' ([string]$manifest.buildId)
    } catch {
        Write-Host 'manifest.json is unreadable.'
    }
} else {
    Write-Host 'manifest.json is missing.'
}

Write-Section 'Files'
foreach ($relative in @(
    'bin\AstroNexusDevice.exe',
    'bin\start-portable.ps1',
    'node\node.exe',
    'runtime\node_modules\@deepseek-ai\dsh\lib\bin.js',
    'app\runner.mjs',
    'app\profile-worker\package.json',
    'app\device-permission\index.js',
    'app\worker-bundle\package.json',
    'app\worker-bundle\cordis.patch.yml',
    'app\profile-migrate.mjs',
    'data\config\device.env',
    'data\config\device.env.example'
)) {
    $full = Join-Path $root $relative
    Show-Value $relative $(if (Test-Path -LiteralPath $full -PathType Leaf) { 'present' } else { 'MISSING' })
}

Write-Section 'Versions'
if (Test-Path -LiteralPath $nodeExe -PathType Leaf) {
    try { $nodeVersion = (& $nodeExe --version 2>&1 | Out-String).Trim() } catch { $nodeVersion = 'failed' }
    Show-Value 'node' $nodeVersion
} else {
    Show-Value 'node' 'missing'
}
if ((Test-Path -LiteralPath $nodeExe -PathType Leaf) -and (Test-Path -LiteralPath $dshBin -PathType Leaf)) {
    $previousDshHome = $env:DSH_HOME
    try {
        $env:DSH_HOME = Join-Path $root 'data\dsh-home'
        $dshVersion = (& $nodeExe $dshBin --version 2>&1 | Out-String).Trim()
    } catch {
        $dshVersion = 'failed'
    } finally {
        if ($null -eq $previousDshHome) { [System.Environment]::SetEnvironmentVariable('DSH_HOME', $null, 'Process') } else { $env:DSH_HOME = $previousDshHome }
    }
    Show-Value 'dsh' $dshVersion
} else {
    Show-Value 'dsh' 'missing'
}

Write-Section 'Configuration'
$configProblems = New-Object System.Collections.ArrayList
if (-not (Test-Path -LiteralPath $configFile -PathType Leaf)) {
    [void]$configProblems.Add('data\config\device.env is missing')
} else {
    $config = @{}
    try {
        $lines = [System.IO.File]::ReadAllLines($configFile, [System.Text.Encoding]::UTF8)
        for ($index = 0; $index -lt $lines.Length; $index++) {
            $line = $lines[$index].Trim()
            if ($index -eq 0) { $line = $line.TrimStart([char]0xFEFF).Trim() }
            if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
            $equals = $line.IndexOf('=')
            if ($equals -lt 1) { throw ('invalid line ' + ($index + 1)) }
            $name = $line.Substring(0, $equals).Trim()
            if ($name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw ('invalid variable name at line ' + ($index + 1)) }
            $value = $line.Substring($equals + 1).Trim()
            if ($value.Length -ge 2) {
                $first = $value[0]; $last = $value[$value.Length - 1]
                if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) { $value = $value.Substring(1, $value.Length - 2) }
            }
            $config[$name] = $value
        }

        $url = ''
        if ($config.ContainsKey('ASTRO_EXECUTOR_URL')) { $url = [string]$config['ASTRO_EXECUTOR_URL'] }
        if ([string]::IsNullOrWhiteSpace($url)) { [void]$configProblems.Add('ASTRO_EXECUTOR_URL is missing') }
        elseif ($url -match 'cloud\.example') { [void]$configProblems.Add('ASTRO_EXECUTOR_URL still uses the example host') }
        elseif ($url -notmatch '^https?://') { [void]$configProblems.Add('ASTRO_EXECUTOR_URL must start with http:// or https://') }

        $stateReady = $false
        if (Test-Path -LiteralPath $stateFile -PathType Leaf) {
            try {
                $state = Get-Content -LiteralPath $stateFile -Raw -ErrorAction Stop | ConvertFrom-Json
                $stateReady = (-not [string]::IsNullOrWhiteSpace([string]$state.agentId)) -and (-not [string]::IsNullOrWhiteSpace([string]$state.token))
            } catch { $stateReady = $false }
        }
        $pairReady = $config.ContainsKey('ASTRO_PAIR_CODE') -and -not [string]::IsNullOrWhiteSpace([string]$config['ASTRO_PAIR_CODE']) -and ([string]$config['ASTRO_PAIR_CODE'] -notlike 'REPLACE_WITH_*')
        $tokenReady = $config.ContainsKey('ASTRO_TOKEN') -and -not [string]::IsNullOrWhiteSpace([string]$config['ASTRO_TOKEN']) -and ([string]$config['ASTRO_TOKEN'] -notlike 'REPLACE_WITH_*')
        $agentReady = $config.ContainsKey('ASTRO_AGENT_ID') -and -not [string]::IsNullOrWhiteSpace([string]$config['ASTRO_AGENT_ID']) -and ([string]$config['ASTRO_AGENT_ID'] -notlike 'REPLACE_WITH_*')
        if (-not ($stateReady -or $pairReady -or ($tokenReady -and $agentReady))) {
            [void]$configProblems.Add('no usable device credential configured')
        }
    } catch {
        [void]$configProblems.Add('device.env could not be parsed: ' + $_.Exception.Message)
    }
}
Show-Value 'device.env' $(if (Test-Path -LiteralPath $configFile -PathType Leaf) { 'present' } else { 'missing' })
Show-Value 'state file' $(if (Test-Path -LiteralPath $stateFile -PathType Leaf) { 'present' } else { 'not yet created' })
if ($configProblems.Count -eq 0) {
    Write-Host 'configuration: no blocking items found by the static check'
} else {
    Write-Host 'configuration: NOT READY'
    foreach ($problem in $configProblems) { Write-Host ('  - ' + [string]$problem) }
}

Write-Section 'Launcher'
$running = $false
try {
    $stopEvent = [System.Threading.EventWaitHandle]::OpenExisting((Get-ProcessEventName))
    $running = $true
    $stopEvent.Dispose()
} catch {
    $running = $false
}
Show-Value 'stop event present' $(if ($running) { 'yes (a launcher or run-once instance is active)' } else { 'no' })
Show-Value 'launcher.log' $(if (Test-Path -LiteralPath $launcherLog -PathType Leaf) { 'present' } else { 'not yet created' })
Show-Value 'runner.log' $(if (Test-Path -LiteralPath $runnerLog -PathType Leaf) { 'present' } else { 'not yet created' })
Show-Value 'runner.stderr.log' $(if (Test-Path -LiteralPath $runnerStderr -PathType Leaf) { 'present' } else { 'not yet created' })

Write-Section 'Recent launcher.log'
if (Test-Path -LiteralPath $launcherLog -PathType Leaf) {
    Get-Content -LiteralPath $launcherLog -Tail 12 | ForEach-Object { Write-Host ([string]$_) }
} else {
    Write-Host '(none)'
}
Write-Section 'Recent runner.log'
if (Test-Path -LiteralPath $runnerLog -PathType Leaf) {
    Get-Content -LiteralPath $runnerLog -Tail 12 | ForEach-Object { Write-Host ([string]$_) }
} else {
    Write-Host '(none)'
}

Write-Host ''
Write-Host 'This diagnostic did not start or stop the runner and did not contact the cloud.'
