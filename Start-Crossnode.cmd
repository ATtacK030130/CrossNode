@echo off
cd /d "%~dp0"
if not exist "dist\native\crossnode-desktop.exe" (
  echo Build Crossnode first: npm run build:native ^&^& npm run build:workbench ^&^& npm run build:desktop
  pause
  exit /b 1
)
start "" "%SystemRoot%\System32\wscript.exe" //nologo "%~dp0Start-Crossnode.vbs"
