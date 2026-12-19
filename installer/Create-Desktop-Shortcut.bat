@echo off
setlocal EnableExtensions
title Create ChipCAD Desktop Shortcut
powershell -NoProfile -ExecutionPolicy Bypass -Command "$desk = [Environment]::GetFolderPath('Desktop'); $lnk = Join-Path $desk 'ChipCAD.lnk'; $ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($lnk); $s.TargetPath = '%~dp0Start-ChipCAD.bat'; $s.WorkingDirectory = '%~dp0'; $s.IconLocation = '%~dp0chipcad.ico,0'; $s.WindowStyle = 7; $s.Description = 'Start ChipCAD'; $s.Save(); Write-Host ('Created ' + $lnk)"
if errorlevel 1 (
  echo Could not create the Desktop shortcut.
) else (
  echo Done. Double-click the ChipCAD icon on your Desktop to start ChipCAD.
)
pause
