@echo off
REM ================================================================
REM   Lubas -- Start the server
REM   in its own window
REM
REM   Pre-flight (this window, blocking):
REM     1. Start the Lubas web server in a new window
REM     2. Wait for server to be ready (~10s)
REM   (Server handles Dhan token: refreshes via TOTP on startup if
REM    expired, and again on any 401 via the 401 handler. TFA reads
REM    the live token from /api/broker/token on every reconnect.)
REM
REM   TFA, SEA and blast-paper are no longer started (removed 2026-12-15).
REM
REM   Usage:
REM     startup\start-all.bat
REM     startup\start-all.bat --log-level DEBUG
REM ================================================================

setlocal EnableDelayedExpansion

REM --- Go to project root ---
set "ROOT=%~dp0..\"
cd /d "%ROOT%"

REM --- Collect any extra args (e.g. --log-level DEBUG) ---
set EXTRA_ARGS=
:args_loop
if not "%~1"=="" (
    set "EXTRA_ARGS=!EXTRA_ARGS! %~1"
    shift
    goto args_loop
)

REM --- Detect Python ---
call "%~dp0_detect-python.bat"
if errorlevel 1 (
    echo.
    echo   ERROR: Python not found.
    echo   Install Python 3.11+ from https://www.python.org/downloads/
    if not defined LUBAS_HEADLESS pause
    exit /b 1
)

set PYTHONIOENCODING=utf-8

REM --- Duplicate-fire guard ---
REM AtLogOn triggers can fire twice on a logon hiccup; a manual re-trigger can
REM also collide with an auto-start. A second start-all.bat would spawn another
REM 4 TFAs on top of the existing fleet, instantly blowing the Dhan 5-WS budget
REM on both accounts. The lock file's mtime is the source of truth.
set "LOCK_FILE=%ROOT%data\.lubas-startup.lock"
if not exist "%ROOT%data" mkdir "%ROOT%data" >nul 2>&1
if exist "%LOCK_FILE%" (
    powershell -NoProfile -Command "if (((Get-Date) - (Get-Item '%LOCK_FILE%').LastWriteTime).TotalSeconds -lt 300) { exit 0 } else { exit 1 }"
    if !errorlevel! equ 0 (
        echo.
        echo   ABORT: another start-all.bat fired in the last 5 minutes.
        echo   Lock file: %LOCK_FILE%
        echo   If this is intentional, delete the lock file and re-run.
        echo.
        if not defined LUBAS_HEADLESS pause
        exit /b 2
    )
)
echo %date% %time% > "%LOCK_FILE%"

echo.
echo ============================================================
echo   Lubas -- Pre-flight checks
echo ============================================================
echo.

REM --- Resolve port (.env PORT or default 3000) ---
set SERVER_PORT=3000
for /f "tokens=2 delims==" %%V in ('findstr /i "^PORT=" "%ROOT%.env" 2^>nul') do set "SERVER_PORT=%%V"

REM ── Step 1: Start the web server (ALWAYS fresh per 2026-05-21 requirement) ──
REM Inverts the previous "reuse if responding" idempotency: per user direction
REM the API must restart fresh at 08:55 IST even if an overnight survivor is
REM still running. Expected case is "API not running" (it's killed at 23:30
REM IST when MCX session closes via TFA's session-close hook + _stop-api-
REM graceful.ps1, and an 08:00-08:15 self-loop shutdown also takes it down).
REM This handles the defensive fallback when something kept it alive.
curl -s -o nul -w "%%{http_code}" http://localhost:!SERVER_PORT!/health 2>nul | findstr /x "200" >nul 2>&1
if !errorlevel! equ 0 (
    echo [PRE-FLIGHT 1/2] API already on port !SERVER_PORT! -- killing for fresh start.
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_stop-api-graceful.ps1" -Quiet >nul 2>&1
    REM Belt-and-suspenders: nuke any leftover Lubas-Server window even if
    REM the graceful stop missed something.
    taskkill /FI "WINDOWTITLE eq Lubas-Server*" /T /F >nul 2>&1
    REM Brief wait so the port frees up before we re-bind.
    timeout /t 2 >nul
)

echo [PRE-FLIGHT 1/2] Starting Lubas web server...
start "Lubas-Server" cmd /k "chcp 65001 >nul && cd /d "%ROOT%" && call startup\start-api.bat"

REM --- Poll /health until server responds (max 60s, 2s intervals) ---
echo   Waiting for server on http://localhost:!SERVER_PORT!/health ...
set /a HEALTH_ATTEMPTS=0
:health_poll
set /a HEALTH_ATTEMPTS+=1
if !HEALTH_ATTEMPTS! gtr 30 (
    echo.
    echo   ERROR: Server did not become ready within 60s.
    REM Clear the lock so a retry isn't blocked for 5 minutes -- this run is
    REM dead, the next attempt should proceed unimpeded.
    del "%LOCK_FILE%" 2>nul
    if defined LUBAS_HEADLESS (
        REM No one watching: kill the orphan server window so we don't leave
        REM a zombie cmd on the desktop until next midnight shutdown.
        taskkill /FI "WINDOWTITLE eq Lubas-Server*" /T >nul 2>&1
    ) else (
        echo   Check the Lubas-Server window for errors.
        echo.
        pause
    )
    exit /b 1
)
curl -s -o nul -w "%%{http_code}" http://localhost:!SERVER_PORT!/health 2>nul | findstr /x "200" >nul 2>&1
if !errorlevel! neq 0 (
    timeout /t 2 /nobreak >nul
    goto health_poll
)
echo   Server is ready ^(attempt !HEALTH_ATTEMPTS!^).
echo   ^(Dhan token refresh is handled by server startup ^& 401 handler.^)

:health_done

echo.
REM TFA recorders REMOVED (Partha 2026-12-15): TFA / AI not used and the
REM secondary Dhan account they ran on is turned off. start-tfa.bat deleted.

REM SEA + blast-paper runners REMOVED (Partha 2026-12-15): they only read TFA
REM output, and TFA / AI features are no longer used. Start All = server only.

echo.
echo ============================================================
echo   Server started ^(no TFA / SEA / blast-paper^).
echo   Close the server window to stop.
echo ============================================================
echo.

REM Emit lifecycle event for the central log + Telegram (yow-partha).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_emit-lifecycle.ps1" -Event start -Result starting -Process start-all -TfaCount 0 -Detail "Server only (no TFA / SEA / blast-paper)" >nul 2>&1
