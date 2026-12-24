@echo off
setlocal
cd /d "%~dp0"

rem Absolute project paths, resolved at run time from this script's location.
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "SHORTCUT_ROOT=%ROOT%"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; try { $root = $env:SHORTCUT_ROOT; $desktop = [Environment]::GetFolderPath('Desktop'); if (-not $desktop) { throw 'Could not resolve the Desktop folder.' }; $lnk = Join-Path $desktop 'OpenCode Dashboard.lnk'; $target = Join-Path $root 'start.cmd'; $icon = Join-Path $root 'assets\opencode-dashboard.ico'; if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw ('start.cmd not found: ' + $target) }; if (-not (Test-Path -LiteralPath $icon -PathType Leaf)) { throw ('Icon not found: ' + $icon) }; $shell = New-Object -ComObject WScript.Shell; $sc = $shell.CreateShortcut($lnk); $sc.TargetPath = $target; $sc.WorkingDirectory = $root; $sc.IconLocation = $icon + ',0'; $sc.Description = 'Start the OpenCode Usage Dashboard'; $sc.WindowStyle = 1; $sc.Save(); Write-Output ('Shortcut created: ' + $lnk); Write-Output ('Target:           ' + $target); Write-Output ('Icon:             ' + $icon + ',0') } catch { [Console]::Error.WriteLine('Error: ' + $_.Exception.Message); exit 1 }"
set "RC=%errorlevel%"
if "%RC%"=="0" exit /b 0
echo.
echo Failed to create the desktop shortcut.
pause
exit /b %RC%
