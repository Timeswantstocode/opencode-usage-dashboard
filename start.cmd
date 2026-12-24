@echo off
setlocal
title OpenCode Usage Dashboard
cd /d "%~dp0"

echo ==========================================
echo   OpenCode Usage Dashboard
echo ==========================================
echo.

set "NETWORK=1"
set "NO_ADMIN=0"
set "FORCE_ADMIN=0"
set "ARG_COUNT=0"

:parse_args
if "%~1"=="" goto :args_ok
set /a ARG_COUNT+=1
if %ARG_COUNT% GTR 2 goto :usage
if /i "%~1"=="local" goto :arg_local
if /i "%~1"=="--local" goto :arg_local
if /i "%~1"=="network" goto :arg_network
if /i "%~1"=="--network" goto :arg_network
if /i "%~1"=="no-admin" goto :arg_no_admin
if /i "%~1"=="--no-admin" goto :arg_no_admin
if /i "%~1"=="admin" goto :arg_admin
if /i "%~1"=="--admin" goto :arg_admin
if /i "%~1"=="cpu-temp" goto :arg_admin
goto :usage
:arg_local
set "NETWORK=0"
shift
goto :parse_args
:arg_network
set "NETWORK=1"
shift
goto :parse_args
:arg_no_admin
set "NO_ADMIN=1"
shift
goto :parse_args
:arg_admin
set "FORCE_ADMIN=1"
shift
goto :parse_args
:usage
echo Usage: start.cmd [local] [no-admin]
echo   (no args)   Start on your local network (phone on same Wi-Fi) and set up
echo               accurate CPU temperature (approve the one-time UAC prompt when asked)
echo   local       Only allow this PC (localhost)
echo   no-admin    Skip the accurate CPU temperature helper (rough ACPI fallback)
echo.
echo Options can be combined in any order, for example: start.cmd local no-admin
echo Legacy aliases: network (same as default), admin / cpu-temp (force CPU temp setup)
pause
exit /b 1
:args_ok
if "%NETWORK%"=="1" set "DASHBOARD_NETWORK=1"
if not "%NETWORK%"=="1" set "DASHBOARD_NETWORK="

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

set "PORT=4321"
set "TRIED_ALT=0"

call :is_dashboard_running
if errorlevel 1 goto :not_running
echo.
echo Dashboard is already running.
if not "%NETWORK%"=="1" goto :already_running_open
call :print_lan_urls
call :lan_reachable
if errorlevel 1 echo Warning: the running dashboard only answers on localhost (it may have been started with "local" or an older script). Stop it, then run start.cmd again for phone access.
:already_running_open
echo Opening http://localhost:%PORT% in your browser.
start "" "http://localhost:%PORT%"
endlocal
exit /b 0

:not_running
call :prepare_cpu_temp

call :check_busy
if errorlevel 1 goto :serve
goto :ask_alt

:serve
echo Starting the dashboard on http://localhost:%PORT%
if not "%NETWORK%"=="1" goto :serve_no_lan
call :print_lan_urls
:serve_no_lan
echo The browser opens in a few seconds. Press Ctrl+C to stop.
echo.
rem Give the dev server a few seconds to bind before opening the browser.
start "" /b cmd /c "ping -n 5 127.0.0.1 >nul & start http://localhost:%PORT%"
if not "%NETWORK%"=="1" goto :serve_local
call %RUN% -p %PORT% -H 0.0.0.0
goto :serve_after
:serve_local
call %RUN% -p %PORT% -H 127.0.0.1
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
echo If port 4321 is busy, run: pnpm exec next dev -p 4322 -H 127.0.0.1
pause
endlocal
exit /b 1

:check_busy
rem Returns 0 when something is listening on 4321, 1 when the port is free.
netstat -ano | findstr /R /C:":4321 .*LISTENING" >nul
exit /b %errorlevel%

:prepare_cpu_temp
if "%NO_ADMIN%"=="1" goto :cpu_temp_skipped
set "CPU_TEMP_C="
for /f "delims=" %%t in ('node -e "const fs=require('fs');try{const j=JSON.parse(fs.readFileSync('.data/cpu-temp.json','utf8'));const t=Date.parse(j.updatedAt);const a=Date.now()-t;if(typeof j.packageC==='number'&&j.packageC>0&&Number.isFinite(t)&&a>=-5000&&a<=8000)process.stdout.write(String(j.packageC))}catch(e){}"') do set "CPU_TEMP_C=%%t"
if "%FORCE_ADMIN%"=="1" goto :cpu_temp_setup
if not defined CPU_TEMP_C goto :cpu_temp_setup
echo CPU temperature helper active: %CPU_TEMP_C% C (LibreHardwareMonitor)
exit /b 0
:cpu_temp_skipped
echo Accurate CPU temperature setup skipped (no-admin). The dashboard will use the rough ACPI reading.
exit /b 0
:cpu_temp_setup
echo Setting up accurate CPU temperature (one-time admin prompt: installs LibreHardwareMonitor + signed PawnIO driver)...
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

:print_lan_urls
echo.
echo On your phone on the same Wi-Fi, open one of these:
set "LAN_FOUND=0"
for /f "tokens=1,2 delims=|" %%a in ('node -e "const o=require('os');const v=/vEthernet|WSL|Docker|VirtualBox|VMware|Tailscale|Hyper-V|Loopback|Bluetooth|ZeroTier|WireGuard|^tun|^tap|Npcap/i;const a=[];for(const [n,ls] of Object.entries(o.networkInterfaces()))for(const l of ls||[])if(l.family==='IPv4'&&!l.internal&&!l.address.startsWith('169.254.'))a.push([n,l.address]);const r=a.filter(x=>!v.test(x[0]));for(const [n,ip] of (r.length?r:a))console.log(n+String.fromCharCode(124)+ip)"') do call :print_lan "%%a" "%%b"
if "%LAN_FOUND%"=="0" echo   No LAN IPv4 address found. Check your Wi-Fi connection.
exit /b 0

:is_dashboard_running
rem Returns 0 when port 4321 is serving this dashboard, 1 otherwise.
node -e "(async()=>{try{const r=await fetch('http://127.0.0.1:4321/manifest.webmanifest',{signal:AbortSignal.timeout(6000)});if(r.ok){const j=await r.json();if(j&&j.name==='OpenCode Usage Dashboard')process.exit(0)}}catch(e){}try{const r=await fetch('http://127.0.0.1:4321/',{signal:AbortSignal.timeout(6000)});if(r.ok){const t=await r.text();if(/opencode\. \u2014 Usage Dashboard/.test(t))process.exit(0)}}catch(e){}process.exit(1)})()" >nul 2>nul
exit /b %errorlevel%

:lan_reachable
rem Returns 0 when the dashboard answers on the first LAN IPv4 (or no LAN IPv4 exists), 1 otherwise.
node -e "const o=require('os');const v=/vEthernet|WSL|Docker|VirtualBox|VMware|Tailscale|Hyper-V|Loopback|Bluetooth|ZeroTier|WireGuard|^tun|^tap|Npcap/i;const a=[];for(const [n,ls] of Object.entries(o.networkInterfaces()))for(const l of ls||[])if(l.family==='IPv4'&&!l.internal&&!l.address.startsWith('169.254.'))a.push([n,l.address]);const r=a.filter(x=>!v.test(x[0]));const ip=(r.length?r:a)[0];if(!ip)process.exit(0);fetch('http://'+ip[1]+':4321/manifest.webmanifest',{signal:AbortSignal.timeout(2500)}).then(res=>res.json().then(j=>process.exit(res.ok&&j&&j.name==='OpenCode Usage Dashboard'?0:1))).catch(()=>process.exit(1))" >nul 2>nul
exit /b %errorlevel%

:print_lan
echo   Network: http://%~2:%PORT%  (%~1)
set "LAN_FOUND=1"
exit /b 0
