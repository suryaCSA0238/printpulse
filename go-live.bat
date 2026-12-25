@echo off
title PrintPulse Live Server + Public HTTPS
cd /d "%~dp0"
echo Starting PrintPulse Platform on port 4000...
start "PrintPulse Server" node server/src/index.js
timeout /t 2 /nobreak >nul
echo Starting Public HTTPS Tunnel...
start "PrintPulse HTTPS Tunnel" tools\cloudflared.exe tunnel --url http://localhost:4000 --no-autoupdate
echo.
echo Both windows are open! Copy the https://*.trycloudflare.com URL from the Tunnel window.
pause
