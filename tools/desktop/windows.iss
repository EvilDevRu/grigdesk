[Setup]
AppId=com.grigdesk.desktop
AppName=GrigDesk
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\GrigDesk
DefaultGroupName=GrigDesk
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
OutputDir={#Output}
OutputBaseFilename=GrigDesk-{#Version}-windows-x64-Setup
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
UninstallDisplayName=GrigDesk
Uninstallable=InstallComponents
CreateUninstallRegKey=InstallComponents
CloseApplications=no
RestartApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[CustomMessages]
#include AddBackslash(Stage) + "messages.isl"
en.Client=GrigDesk client
ru.Client=Клиент GrigDesk
en.Server=GrigDesk server
ru.Server=Сервер GrigDesk

[Types]
Name: "local"; Description: "{cm:gd_local}"
Name: "remote"; Description: "{cm:gd_remote}"
Name: "server"; Description: "{cm:gd_server}"

[Components]
Name: "client"; Description: "{cm:Client}"; Types: local remote; Flags: fixed
Name: "server"; Description: "{cm:Server}"; Types: local server; Flags: fixed

[Files]
Source: "{#Stage}\client\*"; DestDir: "{app}\client"; Components: client; \
  Check: InstallComponents; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\backend\*"; DestDir: "{app}\backend"; Components: server; \
  Excludes: "\engine\bin\factory.exe,\engine\lib\delivery_contract.py,\server\factory-engine.json"; \
  Check: InstallComponents; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\backend\engine\bin\factory.exe"; DestDir: "{app}\backend\engine\bin"; \
  Components: server; Check: InstallComponents; Attribs: readonly; \
  Flags: ignoreversion overwritereadonly uninsremovereadonly
Source: "{#Stage}\backend\engine\lib\delivery_contract.py"; DestDir: "{app}\backend\engine\lib"; \
  Components: server; Check: InstallComponents; Attribs: readonly; \
  Flags: ignoreversion overwritereadonly uninsremovereadonly
Source: "{#Stage}\backend\server\factory-engine.json"; DestDir: "{app}\backend\server"; \
  Components: server; Check: InstallComponents; Attribs: readonly; \
  Flags: ignoreversion overwritereadonly uninsremovereadonly
Source: "{#Stage}\LICENSE"; DestDir: "{app}"; Check: InstallComponents; Flags: ignoreversion

[Icons]
Name: "{group}\GrigDesk"; Filename: "{app}\client\GrigDesk.exe"; Components: client; Check: InstallComponents
Name: "{group}\GrigDesk Server"; Filename: "{app}\backend\runtime\node\bin\node.exe"; \
  Parameters: """{app}\backend\server\desktop.cjs"""; WorkingDir: "{app}\backend"; \
  Components: server; Check: InstallComponents

[Run]
Filename: "{app}\client\GrigDesk.exe"; Components: client; Check: InstallComponents; \
  Flags: postinstall nowait skipifsilent

[Code]
#include "maintenance.iss"
