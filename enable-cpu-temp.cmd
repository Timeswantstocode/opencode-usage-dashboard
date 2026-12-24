@echo off
setlocal
cd /d "%~dp0"

rem --no-pause skips the final pause so callers such as start.cmd see the exit code.
set "NOPAUSE=0"
set "ARGS="
:parse_args
if "%~1"=="" goto :run
if /i "%~1"=="--no-pause" goto :arg_nopause
set "ARGS=%ARGS% %1"
shift
goto :parse_args
:arg_nopause
set "NOPAUSE=1"
shift
goto :parse_args

:run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\enable-cpu-temp.ps1" %ARGS%
set "RC=%errorlevel%"
if "%RC%"=="0" exit /b 0
if "%NOPAUSE%"=="1" exit /b %RC%
pause
exit /b %RC%
