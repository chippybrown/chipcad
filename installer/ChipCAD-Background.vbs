' Starts the ChipCAD server hidden in the background (used by "Start with Windows").
' No browser window opens; open ChipCAD from the Desktop or Start Menu shortcut.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = appDir
sh.Run """" & appDir & "\chipcad.exe"" --port 7843 --no-open --web-dir """ & appDir & "\web""", 0, False
