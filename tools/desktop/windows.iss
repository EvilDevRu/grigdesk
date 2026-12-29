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

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[CustomMessages]
en.Local=Local — client and server
ru.Local=Local — клиент и сервер
en.Remote=Remote — client only
ru.Remote=Remote — только клиент
en.Headless=Server — server only
ru.Headless=Server — только сервер
en.Client=GrigDesk client
ru.Client=Клиент GrigDesk
en.Server=GrigDesk server
ru.Server=Сервер GrigDesk
en.Switch=Uninstall the previous edition or choose a new directory. Your data will be preserved.
ru.Switch=Удалите предыдущую установку или выберите другую папку. Ваши данные сохранятся.

[Types]
Name: "local"; Description: "{cm:Local}"
Name: "remote"; Description: "{cm:Remote}"
Name: "server"; Description: "{cm:Headless}"

[Components]
Name: "client"; Description: "{cm:Client}"; Types: local remote; Flags: fixed
Name: "server"; Description: "{cm:Server}"; Types: local server; Flags: fixed

[Files]
Source: "{#Stage}\client\*"; DestDir: "{app}\client"; Components: client; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\backend\*"; DestDir: "{app}\backend"; Components: server; Excludes: "\engine\bin\factory.exe,\engine\lib\delivery_contract.py,\server\factory-engine.json"; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\backend\engine\bin\factory.exe"; DestDir: "{app}\backend\engine\bin"; Components: server; Attribs: readonly; Flags: ignoreversion overwritereadonly
Source: "{#Stage}\backend\engine\lib\delivery_contract.py"; DestDir: "{app}\backend\engine\lib"; Components: server; Attribs: readonly; Flags: ignoreversion overwritereadonly
Source: "{#Stage}\backend\server\factory-engine.json"; DestDir: "{app}\backend\server"; Components: server; Attribs: readonly; Flags: ignoreversion overwritereadonly
Source: "{#Stage}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\GrigDesk"; Filename: "{app}\client\GrigDesk.exe"; Components: client
Name: "{group}\GrigDesk Server"; Filename: "{app}\backend\runtime\node\bin\node.exe"; Parameters: """{app}\backend\server\desktop.cjs"""; WorkingDir: "{app}\backend"; Components: server

[Run]
Filename: "{app}\client\GrigDesk.exe"; Components: client; Flags: postinstall nowait skipifsilent

[Code]
// Запрещаем оставлять компоненты другого режима при установке поверх прежней.
// Профиль пользователя живёт отдельно от папки программы.
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if (DirExists(ExpandConstant('{app}\backend')) and not WizardIsComponentSelected('server'))
      or (DirExists(ExpandConstant('{app}\client')) and not WizardIsComponentSelected('client')) then
    Result := CustomMessage('Switch');
end;
