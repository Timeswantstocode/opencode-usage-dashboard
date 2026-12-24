# Non-elevated launcher for the CPU-temperature helper.
# Prints the current reading if a fresh, valid one exists; otherwise asks
# Windows for administrator rights (UAC) and starts scripts\cpu-temp-helper.ps1
# hidden. On first run the helper downloads LibreHardwareMonitor and the signed
# PawnIO driver. Use -NoElevate to run the helper in this console for debugging.

param(
    [switch]$NoElevate
)

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $projectRoot '.data'
$jsonPath = Join-Path $dataDir 'cpu-temp.json'
$logPath = Join-Path $dataDir 'cpu-temp-helper.log'
$pidPath = Join-Path $dataDir 'cpu-temp-helper.pid'
$helperPath = Join-Path $PSScriptRoot 'cpu-temp-helper.ps1'
$freshSeconds = 6
$waitSeconds = 60
$logTailLines = 8

function Get-CurrentReading {
    # Returns the parsed cpu-temp.json when updated within $freshSeconds, else $null.
    if (-not (Test-Path -LiteralPath $jsonPath -PathType Leaf)) { return $null }
    try {
        $data = Get-Content -LiteralPath $jsonPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if (-not $data.updatedAt) { return $null }
        $updated = [DateTimeOffset]::Parse([string]$data.updatedAt, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind)
        $age = ([DateTimeOffset]::UtcNow - $updated).TotalSeconds
        if ($age -lt 0 -or $age -gt $freshSeconds) { return $null }
        return $data
    } catch {
        return $null
    }
}

function Show-LogTail {
    if (Test-Path -LiteralPath $logPath -PathType Leaf) {
        Write-Host "Last $logTailLines lines of $logPath :"
        Get-Content -LiteralPath $logPath -Tail $logTailLines -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $_" }
    } else {
        Write-Host "No helper log at $logPath"
    }
}

# Fast path: a helper is already publishing real readings. A fresh file with a
# missing or zero package temperature means the running helper is broken (for
# example an older helper without PawnIO), so continue and restart it elevated.
$current = Get-CurrentReading
if ($null -ne $current) {
    if ($null -ne $current.packageC -and [double]$current.packageC -gt 0) {
        Write-Host "CPU package temperature: $($current.packageC) °C"
        exit 0
    }
    Write-Host 'Helper is running but reports no CPU temperature; restarting it with PawnIO setup...'
}

Write-Host 'Accurate CPU temperature needs administrator access (LibreHardwareMonitor reads the CPU package sensor).'
Write-Host 'The first run downloads LibreHardwareMonitor (~6.6 MB) and the signed PawnIO driver (official namazso/PawnIO.Setup release, ~3.4 MB, signature and SHA256 verified, installed silently as administrator).'
Write-Host 'Requesting administrator access - approve the Windows UAC prompt...'

if ($NoElevate) {
    # Debug path: run the helper in this console. Without admin rights the helper logs
    # "not running as administrator" and exits 1.
    & $helperPath
    $helperExit = $LASTEXITCODE
    if ($helperExit -ne 0) {
        Write-Host "CPU temperature helper failed (exit code $helperExit)." -ForegroundColor Red
        Show-LogTail
        exit 1
    }
    exit 0
}

try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ErrorAction Stop -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $helperPath + '"'))
} catch {
    Write-Host 'Administrator access was not granted (the UAC prompt was cancelled or failed).' -ForegroundColor Red
    Write-Host "Details: $($_.Exception.Message)"
    exit 1
}

# Wait for the elevated helper to finish setup (downloads, PawnIO install, sensor
# retries) and publish a fresh reading with a real CPU package temperature.
$deadline = [DateTime]::UtcNow.AddSeconds($waitSeconds)
$reading = $null
while ([DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $candidate = Get-CurrentReading
    if ($null -ne $candidate -and $null -ne $candidate.packageC -and [double]$candidate.packageC -gt 0) {
        $reading = $candidate
        break
    }
}

if ($null -eq $reading) {
    $latest = Get-CurrentReading
    if ($null -ne $latest -and $null -ne $latest.packageC -and [double]$latest.packageC -gt 0) {
        $reading = $latest
    } elseif ($null -ne $latest) {
        Write-Host "The CPU temperature helper is running, but the CPU package sensor still returned no value after the restart. See $logPath (last lines below)." -ForegroundColor Red
        Write-Host 'Run enable-cpu-temp again to retry (it will restart the helper).'
        Show-LogTail
        exit 1
    } else {
        Write-Host "Timed out after $waitSeconds s waiting for a valid CPU temperature in $jsonPath. See $logPath (last lines below)." -ForegroundColor Red
        Show-LogTail
        exit 1
    }
}

Write-Host "CPU package temperature: $($reading.packageC) °C (accurate, LibreHardwareMonitor)"
exit 0
