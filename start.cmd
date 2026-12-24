@echo off
setlocal
title OpenCode Usage Dashboard
cd /d "%~dp0"

echo ==========================================
echo   OpenCode Usage Dashboard
echo ==========================================
echo.

set "NETWORK=0"
set "CPU_TEMP=0"
if "%~1"=="" goto :args_ok
if not "%~3"=="" goto :usage
if /i "%~1"=="network" goto :arg1_network
if /i "%~1"=="--network" goto :arg1_network
if /i "%~1"=="admin" goto :arg1_admin
if /i "%~1"=="--admin" goto :arg1_admin
if /i "%~1"=="cpu-temp" goto :arg1_admin
goto :usage
:arg1_network
set "NETWORK=1"
set "DASHBOARD_NETWORK=1"
goto :arg2
:arg1_admin
set "CPU_TEMP=1"
:arg2
if "%~2"=="" goto :args_ok
if /i "%~2"=="network" goto :arg2_network
if /i "%~2"=="--network" goto :arg2_network
if /i "%~2"=="admin" goto :arg2_admin
if /i "%~2"=="--admin" goto :arg2_admin
if /i "%~2"=="cpu-temp" goto :arg2_admin
goto :usage
:arg2_network
set "NETWORK=1"
set "DASHBOARD_NETWORK=1"
goto :args_ok
:arg2_admin
set "CPU_TEMP=1"
goto :args_ok
:usage
echo Usage: start.cmd [network] [admin]
echo   network   Also serve on your local network (phone on same Wi-Fi)
echo   admin     Request administrator access (UAC prompt) for accurate CPU temperature
echo             (runs enable-cpu-temp.cmd; downloads LibreHardwareMonitor and installs
echo              the official signed PawnIO driver once)
pause
exit /b 1
:args_ok

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found on PATH.
  echo Install Node 24 or newer from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node --version') do set "NODE_VERSION=%%v"
for /f "tokens=1 delims=." %%a in ("%NODE_VERSION:~1%") do set "NODE_MAJOR=%%a"
if not defined NODE_MAJOR set "NODE_MAJOR=0"
if %NODE_MAJOR% LSS 24 (
  echo Node 24 or newer is required. Found %NODE_VERSION%.
  echo Install a newer Node.js and run this file again.
  pause
  exit /b 1
)
echo Node %NODE_VERSION% found.

set "PKG=pnpm"
set "RUN=pnpm exec next dev"
set "INSTALL=pnpm install --silent"
where pnpm >nul 2>nul
if errorlevel 1 (
  echo pnpm was not found on PATH. Falling back to npm.
  set "PKG=npm"
  set "RUN=npx next dev"
  set "INSTALL=npm install --silent --no-package-lock"
) else (
  echo pnpm found.
)
echo.

if not exist "node_modules" (
  echo Installing dependencies with %PKG%. This can take a minute...
  call %INSTALL%
  if errorlevel 1 (
    echo.
    echo Dependency install failed. Check the output above.
    pause
    exit /b 1
  )
  echo Dependencies installed.
  echo.
)

call :prepare_cpu_temp

set "PORT=4321"
set "TRIED_ALT=0"

call :check_busy
if not errorlevel 1 goto :ask_alt

:serve
echo Starting the dashboard on http://localhost:%PORT%
if not "%NETWORK%"=="1" goto :serve_no_lan
echo.
echo On your phone on the same Wi-Fi, open one of these:
set "LAN_FOUND=0"
for /f "tokens=1,2 delims=|" %%a in ('node -e "const o=require('os');const v=/vEthernet|WSL|Docker|VirtualBox|VMware|Tailscale|Hyper-V|Loopback|Bluetooth|ZeroTier|WireGuard|^tun|^tap|Npcap/i;const a=[];for(const [n,ls] of Object.entries(o.networkInterfaces()))for(const l of ls||[])if(l.family==='IPv4'&&!l.internal&&!l.address.startsWith('169.254.'))a.push([n,l.address]);const r=a.filter(x=>!v.test(x[0]));for(const [n,ip] of (r.length?r:a))console.log(n+String.fromCharCode(124)+ip)"') do call :print_lan "%%a" "%%b"
if "%LAN_FOUND%"=="0" echo   No LAN IPv4 address found. Check your Wi-Fi connection.
:serve_no_lan
echo The browser opens in a few seconds. Press Ctrl+C to stop.
echo.
rem Give the dev server a few seconds to bind before opening the browser.
start "" /b cmd /c "ping -n 5 127.0.0.1 >nul & start http://localhost:%PORT%"
if not "%NETWORK%"=="1" goto :serve_local
call %RUN% -p %PORT% -H 0.0.0.0
goto :serve_after
:serve_local
call %RUN% -p %PORT%
:serve_after
if not errorlevel 1 goto :done
rem A busy port can also surface only after next dev returns; offer 4322 once.
if "%TRIED_ALT%"=="1" goto :failed
call :check_busy
if errorlevel 1 goto :failed
goto :ask_alt

:ask_alt
echo.
echo Port %PORT% is already in use.
set "ANSWER="
set /p "ANSWER=Start on 4322 instead? [Y/N] "
if /i "%ANSWER%"=="Y" goto :use_alt
echo Cancelled.
endlocal
exit /b 0

:use_alt
set "PORT=4322"
set "TRIED_ALT=1"
goto :serve

:done
endlocal
exit /b 0

:failed
echo.
echo The dev server stopped with an error.
echo If port 4321 is busy, run: pnpm exec next dev -p 4322
pause
endlocal
exit /b 1

:check_busy
rem Returns 0 when something is listening on 4321, 1 when the port is free.
netstat -ano | findstr /R /C:":4321 .*LISTENING" >nul
exit /b %errorlevel%

:prepare_cpu_temp
if not "%CPU_TEMP%"=="1" goto :tip_cpu_temp
echo Requesting administrator access for accurate CPU temperature...
if not exist "%~dp0enable-cpu-temp.cmd" (
  echo Warning: enable-cpu-temp.cmd was not found. The dashboard will keep using the approximate ACPI CPU temperature.
  exit /b 0
)
call "%~dp0enable-cpu-temp.cmd" --no-pause
if errorlevel 1 (
  echo.
  echo Warning: CPU temperature setup did not complete. The dashboard will keep using the approximate ACPI CPU temperature.
)
exit /b 0
:tip_cpu_temp
node -e "const fs=require('fs');try{const j=JSON.parse(fs.readFileSync('.data/cpu-temp.json','utf8'));const t=Date.parse(j.updatedAt);process.exit(typeof j.packageC==='number'&&j.packageC>0&&Number.isFinite(t)&&Date.now()-t<8000?0:1)}catch(e){process.exit(1)}" >nul 2>nul
if not errorlevel 1 exit /b 0
echo Tip: accurate CPU temperature needs admin once - run "start.cmd admin" (or network admin) and approve the UAC prompt.
exit /b 0

:print_lan
echo   Network: http://%~2:%PORT%  (%~1)
set "LAN_FOUND=1"
exit /b 0
