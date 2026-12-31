; ChipCAD Windows Setup (Inno Setup 6)
; Build:  iscc /DMyAppVersion=0.1.40 installer\chipcad.iss
; Output: installer\output\ChipCAD-Setup-v<version>.exe
; Per-user install into %LOCALAPPDATA%\ChipCAD (no admin / UAC prompt), so the
; in-app GitHub auto-updater can replace chipcad.exe and web\ in place.

#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#ifndef SourceRoot
  #define SourceRoot ".."
#endif

#define MyAppName "ChipCAD"
#define MyAppPublisher "Cormeg / Chip Brown"
#define MyAppURL "https://github.com/chippybrown/chipcad"

[Setup]
AppId={{7C3E9B52-4A61-4D0E-9B8F-C41D0C1A7E28}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
VersionInfoVersion={#MyAppVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription=ChipCAD Setup
DefaultDirName={localappdata}\ChipCAD
DisableDirPage=auto
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile={#SourceRoot}\web\favicon.ico
UninstallDisplayIcon={app}\chipcad.ico
UninstallDisplayName={#MyAppName} {#MyAppVersion}
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
OutputDir=output
OutputBaseFilename=ChipCAD-Setup-v{#MyAppVersion}
CloseApplications=no
RestartApplications=no
ChangesAssociations=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &Desktop shortcut"; GroupDescription: "Shortcuts:"
Name: "startupicon"; Description: "&Start ChipCAD automatically when Windows starts (runs quietly in the background)"; GroupDescription: "Other options:"; Flags: unchecked

[Files]
Source: "{#SourceRoot}\target\release\chipcad.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\web\*"; DestDir: "{app}\web"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#SourceRoot}\web\favicon.ico"; DestDir: "{app}"; DestName: "chipcad.ico"; Flags: ignoreversion
Source: "Start-ChipCAD.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "Create-Desktop-Shortcut.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "ChipCAD-Background.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\README.md"; DestDir: "{app}"; Flags: ignoreversion isreadme
Source: "{#SourceRoot}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\LICENSE-MIT"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\LICENSE-APACHE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\NOTICE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\THIRD_PARTY_NOTICES"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\assets\fonts\OFL.txt"; DestDir: "{app}\assets\fonts"; Flags: ignoreversion

[Icons]
Name: "{group}\ChipCAD"; Filename: "{app}\Start-ChipCAD.bat"; WorkingDir: "{app}"; IconFilename: "{app}\chipcad.ico"; Comment: "Start ChipCAD"
Name: "{group}\Uninstall ChipCAD"; Filename: "{uninstallexe}"; IconFilename: "{app}\chipcad.ico"
Name: "{autodesktop}\ChipCAD"; Filename: "{app}\Start-ChipCAD.bat"; WorkingDir: "{app}"; IconFilename: "{app}\chipcad.ico"; Comment: "Start ChipCAD"; Tasks: desktopicon

[Registry]
; Start with Windows: hidden background server, no browser window on boot.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "ChipCAD"; ValueData: "wscript.exe ""{app}\ChipCAD-Background.vbs"""; Flags: uninsdeletevalue; Tasks: startupicon
; If the user re-runs Setup and unticks the startup box, remove the old entry.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "ChipCAD"; Flags: deletevalue; Tasks: not startupicon; Check: IsUpgrade

[Run]
Filename: "{app}\Start-ChipCAD.bat"; Description: "&Launch ChipCAD"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent shellexec

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM chipcad.exe"; Flags: runhidden; RunOnceId: "StopChipCAD"

[Code]
var
  UpgradeFound: Boolean;

function IsUpgrade: Boolean;
begin
  Result := UpgradeFound;
end;

{ Stop any running chipcad.exe (including an old v0.1.5 copy parked on port 7843)
  so files can be replaced and the new version owns the port. }
procedure StopChipCAD;
var
  ResultCode: Integer;
  I: Integer;
begin
  for I := 1 to 5 do
  begin
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM chipcad.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    if not Exec(ExpandConstant('{sys}\cmd.exe'), '/C tasklist /FI "IMAGENAME eq chipcad.exe" /NH | find /I "chipcad.exe"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      Break;
    if ResultCode <> 0 then
      Break;
    Sleep(500);
  end;
  Sleep(300);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopChipCAD;
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  StopChipCAD;
  Result := True;
end;

procedure InitializeWizard;
var
  Prev: String;
begin
  UpgradeFound := RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{7C3E9B52-4A61-4D0E-9B8F-C41D0C1A7E28}_is1', 'InstallLocation', Prev);
end;
