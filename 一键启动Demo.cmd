@echo off
set "LAUNCHER=%~dp0launch-demo.ps1"
if not exist "%LAUNCHER%" (
  echo Missing launch-demo.ps1.
  echo Current directory: %~dp0
  echo Please run this file from a complete project copy.
  pause
  exit /b 1
)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%LAUNCHER%"
if errorlevel 1 pause
