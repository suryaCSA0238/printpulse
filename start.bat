@echo off
title PrintPulse Platform Server
cd /d "%~dp0"
echo Starting PrintPulse Platform (Customer App, Provider App, Admin Dashboard)...
echo Portal Hub: http://localhost:4000/
start "" "http://localhost:4000/"
node server/src/index.js
pause
