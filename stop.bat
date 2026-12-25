@echo off
title Stop SwellDreams

echo Stopping SwellDreams...

REM Switch every pump and device off first: a forced kill gives the server no chance to do it
curl -s -m 10 -X POST http://127.0.0.1:8889/api/emergency-stop >nul 2>&1

REM Kill the server and anything it started (the AI on this computer)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr "LISTENING" ^| findstr ":8889 "') do (
    if not "%%a"=="" taskkill /F /T /PID %%a >nul 2>&1
)

REM Kill window with our specific title
taskkill /FI "WINDOWTITLE eq SwellDreams*" /F >nul 2>&1

REM Kill any node processes on port 8889
echo Checking port 8889...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr "LISTENING" ^| findstr ":8889 "') do (
    if not "%%a"=="" (
        echo Killing server process (PID: %%a)
        taskkill /F /PID %%a >nul 2>&1
    )
)

echo.
echo SwellDreams stopped.
timeout /t 2 >nul
