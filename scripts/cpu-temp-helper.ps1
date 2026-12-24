# Elevated CPU-temperature helper.
# Reads CPU temperature sensors through LibreHardwareMonitor (downloaded once
# into .data\lhm) and its PawnIO kernel driver (downloaded, verified and
# installed silently on first run), and atomically refreshes
# .data\cpu-temp.json about once a second. Launched hidden with administrator
# rights by scripts\enable-cpu-temp.ps1.

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $projectRoot '.data'
$jsonPath = Join-Path $dataDir 'cpu-temp.json'
$tmpPath = Join-Path $dataDir 'cpu-temp.json.tmp'
$logPath = Join-Path $dataDir 'cpu-temp-helper.log'
$pidPath = Join-Path $dataDir 'cpu-temp-helper.pid'
$lhmDir = Join-Path $dataDir 'lhm'
$lhmDll = Join-Path $lhmDir 'LibreHardwareMonitorLib.dll'
$lhmUrl = 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip'
$lhmZipSha256 = '086D9F1B5A99E643EDC2CFAAAC16051685B551E4C5AC0B32A57C58C0E529C001'
$lhmDllSha256 = '6EBC194316536BA61AF5BE24508AD9FCBB2ECC685E716C12E787C79530F66BF0'
$pawnioUrl = 'https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe'
$pawnioSha256 = '1F519A22E47187F70A1379A48CA604981C4FCF694F4E65B734AAA74A9FBA3032'
$pawnioSignerMatch = 'namazso'
$pawnioUninstallKeys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO'
)
$maxLifetimeHours = 24
$sensorRetrySeconds = 25

$null = New-Item -ItemType Directory -Path $dataDir -Force

function Write-Log {
    param([string]$Message)
    $line = '[{0}] {1}' -f [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'), $Message
    try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { }
}

function Get-PawnIOInfo {
    # Looks for the PawnIO uninstall registry key and returns what it found.
    foreach ($key in $pawnioUninstallKeys) {
        try {
            if (-not (Test-Path -LiteralPath $key)) { continue }
            $item = Get-ItemProperty -LiteralPath $key -ErrorAction Stop
            return [pscustomobject]@{
                Installed = $true
                DisplayName = [string]$item.DisplayName
                Version = [string]$item.DisplayVersion
                Key = $key
            }
        } catch { }
    }
    return [pscustomobject]@{ Installed = $false; DisplayName = $null; Version = $null; Key = $null }
}

function Install-PawnIO {
    # Downloads the pinned PawnIO installer, verifies its signature and SHA256,
    # runs it silently and removes the installer. Throws on any failure.
    param([string]$Reason)
    Write-Log "PawnIO install needed ($Reason); downloading $pawnioUrl"
    $installer = Join-Path $lhmDir 'PawnIO_setup.exe'
    $null = New-Item -ItemType Directory -Path $lhmDir -Force
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $pawnioUrl -OutFile $installer -UseBasicParsing
        $sha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
        $signature = Get-AuthenticodeSignature -LiteralPath $installer
        $subject = if ($null -ne $signature.SignerCertificate) { [string]$signature.SignerCertificate.Subject } else { '' }
        if ($sha256 -ne $pawnioSha256) {
            throw "PawnIO installer SHA256 mismatch (got $sha256, expected $pawnioSha256)"
        }
        if ($signature.Status -ne 'Valid') {
            throw "PawnIO installer signature status is $($signature.Status) (expected Valid)"
        }
        if ($subject -notmatch $pawnioSignerMatch) {
            throw "PawnIO installer signer subject '$subject' does not match '$pawnioSignerMatch'"
        }
        Write-Log "PawnIO installer verified: signature Valid, subject '$subject', SHA256 $sha256"
        $proc = Start-Process -FilePath $installer -ArgumentList '-install', '-silent' -Wait -PassThru
        $code = $proc.ExitCode
        if ($code -eq 0) {
            Write-Log 'PawnIO installed (exit 0)'
        } elseif ($code -eq 3010) {
            Write-Log 'PawnIO installed (exit 3010, reboot pending)'
        } else {
            throw "PawnIO installer exited with code $code"
        }
    } finally {
        if (Test-Path -LiteralPath $installer) { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue }
    }
}

function Get-CpuTemps {
    # Updates the monitor and returns CPU temperature sensors with a plausible
    # value (0 < t <= 150). "Distance to TjMax" sensors are reported as
    # temperatures by LHM but are margins, not temperatures, so they are skipped.
    param($Computer)
    foreach ($hw in $Computer.Hardware) {
        $hw.Update()
        foreach ($sub in $hw.SubHardware) { $sub.Update() }
        if ($hw.HardwareType -ne [LibreHardwareMonitor.Hardware.HardwareType]::Cpu) { continue }
        foreach ($sensor in $hw.Sensors) {
            if ($sensor.SensorType -ne [LibreHardwareMonitor.Hardware.SensorType]::Temperature) { continue }
            if ($null -eq $sensor.Value) { continue }
            if ($sensor.Name -match 'Distance') { continue }
            $value = [double]$sensor.Value
            if ([double]::IsNaN($value) -or [double]::IsInfinity($value)) { continue }
            if ($value -le 0 -or $value -gt 150) { continue }
            [pscustomobject]@{ Name = [string]$sensor.Name; Value = $value }
        }
    }
}

# Keep the helper log bounded: start fresh once it grows past 1 MB.
try {
    if ((Test-Path -LiteralPath $logPath -PathType Leaf) -and ((Get-Item -LiteralPath $logPath).Length -gt 1MB)) {
        Remove-Item -LiteralPath $logPath -Force -ErrorAction Stop
    }
} catch { }

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Log 'not running as administrator'
    exit 1
}

# Stop any earlier helper instance so only one process writes cpu-temp.json.
# Match this script's full path in the command line (powershell.exe or pwsh.exe),
# then fall back to the PID file in case the old command line cannot be read.
# If an old instance cannot be stopped, exit instead of running two writers.
$stalePids = @()
$scriptPathPattern = [regex]::Escape($PSCommandPath)
try {
    $stalePids += @(Get-CimInstance -ClassName Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction Stop |
        Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match $scriptPathPattern } |
        ForEach-Object { [int]$_.ProcessId })
} catch {
    Write-Log "could not enumerate powershell processes: $($_.Exception.Message)"
}
if (Test-Path -LiteralPath $pidPath) {
    try {
        $recordedPid = 0
        if ([int]::TryParse(([string](Get-Content -LiteralPath $pidPath -Raw -ErrorAction Stop)).Trim(), [ref]$recordedPid) -and $recordedPid -ne $PID) {
            $recordedProc = Get-Process -Id $recordedPid -ErrorAction SilentlyContinue
            if ($null -ne $recordedProc -and ($recordedProc.ProcessName -eq 'powershell' -or $recordedProc.ProcessName -eq 'pwsh')) {
                # Only trust the PID file when the process started shortly before it was written.
                $ageAtWrite = ((Get-Item -LiteralPath $pidPath).LastWriteTime - $recordedProc.StartTime).TotalSeconds
                if ($ageAtWrite -ge -5 -and $ageAtWrite -le 120) { $stalePids += $recordedPid }
            }
        }
    } catch { }
}
$stopFailed = $false
foreach ($stalePid in ($stalePids | Select-Object -Unique)) {
    try {
        Stop-Process -Id $stalePid -Force -ErrorAction Stop
    } catch {
        # Already gone is fine; anything still alive is a real failure.
        if ($null -ne (Get-Process -Id $stalePid -ErrorAction SilentlyContinue)) {
            Write-Log "could not stop previous helper (pid $stalePid): $($_.Exception.Message)"
            $stopFailed = $true
            continue
        }
    }
    # Stop-Process returns before Windows finishes tearing the process down, so
    # poll for it to disappear before deciding the kill failed.
    $gone = $false
    for ($i = 0; $i -lt 20; $i++) {
        if ($null -eq (Get-Process -Id $stalePid -ErrorAction SilentlyContinue)) { $gone = $true; break }
        Start-Sleep -Milliseconds 250
    }
    if ($gone) {
        Write-Log "stopped previous helper (pid $stalePid)"
    } else {
        Write-Log "could not stop previous helper (pid $stalePid): process is still running after Stop-Process"
        $stopFailed = $true
    }
}
if ($stopFailed) {
    Write-Log 'another helper instance could not be stopped; exiting to avoid two writers'
    exit 1
}

$computer = $null
$exitCode = 0
try {
    try { Set-Content -LiteralPath $pidPath -Value $PID -Encoding ASCII } catch { Write-Log "could not write pid file: $($_.Exception.Message)" }

    if (-not (Test-Path -LiteralPath $lhmDll -PathType Leaf)) {
        Write-Log 'LibreHardwareMonitorLib.dll missing; downloading LibreHardwareMonitor v0.9.6'
        try {
            $null = New-Item -ItemType Directory -Path $lhmDir -Force
            $zipPath = Join-Path $lhmDir 'lhm.zip'
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -Uri $lhmUrl -OutFile $zipPath -UseBasicParsing
            $zipSha = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
            if ($zipSha -ne $lhmZipSha256) {
                throw "download SHA256 mismatch (got $zipSha, expected $lhmZipSha256)"
            }
            Write-Log "LibreHardwareMonitor zip verified (SHA256 $zipSha)"
            Expand-Archive -LiteralPath $zipPath -DestinationPath $lhmDir -Force
            Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
            if (-not (Test-Path -LiteralPath $lhmDll -PathType Leaf)) {
                throw 'LibreHardwareMonitorLib.dll not found after extracting the archive'
            }
            Write-Log 'LibreHardwareMonitor v0.9.6 downloaded and extracted'
        } catch {
            Remove-Item -LiteralPath (Join-Path $lhmDir 'lhm.zip') -Force -ErrorAction SilentlyContinue
            throw "failed to download/extract LibreHardwareMonitor: $($_.Exception.Message)"
        }
    }
    $dllSha = (Get-FileHash -LiteralPath $lhmDll -Algorithm SHA256).Hash
    if ($dllSha -ne $lhmDllSha256) {
        Remove-Item -LiteralPath $lhmDll -Force -ErrorAction SilentlyContinue
        throw "LibreHardwareMonitorLib.dll SHA256 mismatch (got $dllSha, expected $lhmDllSha256); removed file, run again to re-download"
    }

    try {
        Add-Type -Path $lhmDll
    } catch {
        throw "failed to load LibreHardwareMonitorLib.dll: $($_.Exception.Message)"
    }

    # Since LibreHardwareMonitor 0.9.5 the CPU sensors need the signed PawnIO
    # kernel driver; without it every sensor value is null.
    $pawnio = Get-PawnIOInfo
    $installedThisRun = $false
    if ($pawnio.Installed) {
        Write-Log "PawnIO detected: $($pawnio.DisplayName) $($pawnio.Version) ($($pawnio.Key))"
    } else {
        Write-Log 'PawnIO not detected in uninstall registry keys'
        try {
            Install-PawnIO -Reason 'not installed'
        } catch {
            throw "PawnIO setup failed: $($_.Exception.Message)"
        }
        $installedThisRun = $true
        $pawnio = Get-PawnIOInfo
        if ($pawnio.Installed) {
            Write-Log "PawnIO detected after install: $($pawnio.DisplayName) $($pawnio.Version)"
        } else {
            Write-Log 'PawnIO uninstall registry key not visible after install; sensor retries will show whether the driver loaded'
        }
    }

    $computer = New-Object LibreHardwareMonitor.Hardware.Computer
    $computer.IsCpuEnabled = $true
    $computer.Open()
    Write-Log "helper started (pid $PID); CPU hardware monitor opened"

    # First sensor pass with a short retry window (the PawnIO service can need a
    # moment after install). If PawnIO looked installed but yields nothing,
    # reinstall it once and reopen the monitor so LHM picks up the driver.
    $startupDeadline = [DateTime]::UtcNow.AddSeconds($sensorRetrySeconds)
    $firstPass = $true
    $temps = @()
    while ($true) {
        try {
            $temps = @(Get-CpuTemps -Computer $computer)
        } catch {
            Write-Log "sensor read error during startup: $($_.Exception.Message)"
            $temps = @()
        }
        if ($temps.Count -gt 0) {
            Write-Log "CPU temperature sensors returning values ($($temps.Count) sensors)"
            break
        }
        if ($firstPass) {
            $firstPass = $false
            Write-Log 'no temperature values on first sensor pass'
            $diag = Get-PawnIOInfo
            if ($diag.Installed -and -not $installedThisRun) {
                try {
                    Install-PawnIO -Reason 'no temperature values on first sensor pass'
                    $computer.Close()
                    $computer = New-Object LibreHardwareMonitor.Hardware.Computer
                    $computer.IsCpuEnabled = $true
                    $computer.Open()
                    $startupDeadline = [DateTime]::UtcNow.AddSeconds($sensorRetrySeconds)
                    continue
                } catch {
                    Write-Log "PawnIO reinstall failed: $($_.Exception.Message); continuing with sensor retries"
                }
            } elseif ($installedThisRun) {
                Write-Log 'no temperature values right after PawnIO install; waiting for the driver to respond'
            } else {
                Write-Log 'PawnIO not available; continuing with sensor retries'
            }
        }
        if ([DateTime]::UtcNow -ge $startupDeadline) { break }
        Start-Sleep -Seconds 1
    }
    if ($temps.Count -eq 0) {
        throw "no CPU temperature values after PawnIO setup and $sensorRetrySeconds s retry window; check PawnIO is installed and running, Memory Integrity (HVCI) / vulnerable-driver blocklist is not blocking the PawnIO driver, and this CPU is supported by LibreHardwareMonitor"
    }

    $deadline = [DateTime]::UtcNow.AddHours($maxLifetimeHours)
    $wroteFirst = $false
    $loggedPackage = $false
    $lastError = $null
    $lastErrorAt = [DateTime]::MinValue

    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $temps = @(Get-CpuTemps -Computer $computer)

            $packageC = $null
            foreach ($want in @('CPU Package', 'Tctl/Tdie', 'Tdie', 'Package', 'Tjunction', 'CPU Temp')) {
                $hit = $temps | Where-Object { $_.Name -like "*$want*" } | Select-Object -First 1
                if ($hit) { $packageC = [Math]::Round($hit.Value, 1); break }
            }

            $maxCoreC = $null
            $coreMax = $temps | Where-Object { $_.Name -ieq 'Core Max' } | Select-Object -First 1
            if ($coreMax) {
                $maxCoreC = [Math]::Round($coreMax.Value, 1)
            } else {
                $cores = @($temps | Where-Object { $_.Name -match '(?i)Core|P-Core|E-Core' })
                if ($cores.Count -gt 0) {
                    $maxCoreC = [Math]::Round([double]($cores | Measure-Object -Property Value -Maximum).Maximum, 1)
                }
            }

            $payload = [pscustomobject][ordered]@{
                packageC = $packageC
                maxCoreC = $maxCoreC
                source = 'lhm'
                updatedAt = [DateTime]::UtcNow.ToString('o')
            }
            $json = $payload | ConvertTo-Json -Compress
            [System.IO.File]::WriteAllText($tmpPath, $json, [System.Text.UTF8Encoding]::new($false))
            Move-Item -LiteralPath $tmpPath -Destination $jsonPath -Force

            if (-not $wroteFirst) {
                $wroteFirst = $true
                if ($null -ne $packageC) {
                    Write-Log "first reading written: packageC=$packageC maxCoreC=$maxCoreC ($($temps.Count) temperature sensors)"
                    $loggedPackage = $true
                } else {
                    Write-Log "first reading written WITHOUT a CPU package temperature: maxCoreC=$maxCoreC ($($temps.Count) temperature sensors)"
                }
            }
            if (-not $loggedPackage -and $null -ne $packageC) {
                Write-Log "first package temperature reading: packageC=$packageC maxCoreC=$maxCoreC"
                $loggedPackage = $true
            }
            $lastError = $null
        } catch {
            $message = $_.Exception.Message
            $now = [DateTime]::UtcNow
            if ($message -ne $lastError -or ($now - $lastErrorAt).TotalSeconds -ge 60) {
                Write-Log "sensor update error: $message"
                $lastError = $message
                $lastErrorAt = $now
            }
        }
        Start-Sleep -Seconds 1
    }
    Write-Log "max lifetime ($maxLifetimeHours h) reached; exiting"
} catch {
    Write-Log "fatal error: $($_.Exception.Message)"
    $exitCode = 1
} finally {
    if ($null -ne $computer) {
        try { $computer.Close() } catch { Write-Log "error closing hardware monitor: $($_.Exception.Message)" }
    }
    try {
        if ((Test-Path -LiteralPath $pidPath) -and ((Get-Content -LiteralPath $pidPath -Raw).Trim() -eq [string]$PID)) {
            Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
        }
    } catch { }
}
exit $exitCode
