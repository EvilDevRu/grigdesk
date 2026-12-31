// Находим только установленный для этого пользователя комплект GrigDesk.
// Запись Inno Setup есть и у выпусков без страницы обслуживания.
const
  ProductKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\com.grigdesk.desktop_is1';
  UpdateAction = 0;
  RepairAction = 1;
  ChangeAction = 2;
  UninstallAction = 3;
  PurgeAction = 4;
  SharingViolation = 32;
  SharingRetries = 8;
var
  Actions: TInputOptionWizardPage;
  Confirmation: TInputQueryWizardPage;
  InstalledDir, InstalledVersion, InstalledMode, Uninstaller: String;
  FinishedRemoval, PartialRemoval: Boolean;

function FileAttributes(Name: String): Cardinal;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function WriteAttributes(Name: String; Attributes: Cardinal): Boolean;
  external 'SetFileAttributesW@kernel32.dll stdcall';
function OpenProgram(Name: String; Access, Share: Cardinal; Security: Integer;
  Disposition, Flags: Cardinal; Template: THandle): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function CloseProgram(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';
function ProfilePath(Window: HWND; Folder: Integer; Token: THandle; Flags: Cardinal; Path: String): Integer;
  external 'SHGetFolderPathW@shell32.dll stdcall';

function TextOf(Key: String): String;
begin
  Result := CustomMessage('gd_' + Key);
end;

// После штатного удаления пропускаем все записи Setup, включая создание
// деинсталлятора. Это позволяет завершить мастер с успешным кодом возврата.
function InstallComponents: Boolean;
begin
  Result := not FinishedRemoval;
end;

function GetCustomSetupExitCode: Integer;
begin
  Result := 0;
  if PartialRemoval then
    Result := 10;
end;

// Не переходим по junction и другим перенаправлениям в пути установки
// или профиля. Удаление недоступно и при неопределённом пути.
function PlainPath(Name: String): Boolean;
var
  Parent: String;
  Attr: Cardinal;
begin
  Result := False;
  if (Length(Name) < 4) or (Copy(Name, 2, 2) <> ':\') or
    (CompareText(ExpandFileName(Name), Name) <> 0) then
    Exit;
  while Length(Name) > 3 do begin
    Attr := FileAttributes(Name);
    if (Attr <> $FFFFFFFF) and ((Attr and $400) <> 0) then
      Exit;
    Parent := ExtractFileDir(Name);
    if Parent = Name then
      Exit;
    Name := Parent;
  end;
  Result := True;
end;

// Запущенное окно или Node удерживают исполняемый файл. Просим завершить
// работу вручную даже в тихом режиме, не закрывая чужие процессы.
function ProgramIdle(Name: String; var Shared: Boolean): Boolean;
var
  Handle: THandle;
begin
  Shared := False;
  Result := PlainPath(Name);
  if not Result or not FileExists(Name) then
    Exit;

  Handle := OpenProgram(Name, $40000000, 0, 0, 3, 0, 0);
  Result := Handle <> THandle(-1);
  if Result then
    CloseProgram(Handle)
  else
    Shared := DLLGetLastError = SharingViolation;
end;

// После закрытия окна другой процесс может ещё читать файл. Повторяем только
// проверку занятости, каждый раз заново проверяя пути обоих компонентов.
function Idle: Boolean;
var
  Attempt: Integer;
  Shared: Boolean;
begin
  for Attempt := 0 to SharingRetries do begin
    Result := ProgramIdle(InstalledDir + '\client\GrigDesk.exe', Shared);
    if Result then
      Result := ProgramIdle(InstalledDir + '\backend\runtime\node\bin\node.exe', Shared);

    if Result or not Shared or (Attempt = SharingRetries) then
      Exit;
    if Attempt = 0 then
      Log('GrigDesk: waiting for file sharing');
    Sleep(250);
  end;
end;

// Режим читаем из перечня компонентов. Даже при потере файла клиента
// восстановление вернёт исходный состав, включая установки старых выпусков.
function ReadInstallation: Boolean;
var
  Components, Command, Name: String;
begin
  Result := False;
  if not RegQueryStringValue(HKCU64, ProductKey, 'Inno Setup: App Path', InstalledDir) or
    not RegQueryStringValue(HKCU64, ProductKey, 'Inno Setup: Selected Components', Components) or
    not RegQueryStringValue(HKCU64, ProductKey, 'DisplayVersion', InstalledVersion) or
    not RegQueryStringValue(HKCU64, ProductKey, 'UninstallString', Command) then
    Exit;
  if Components = 'client,server' then
    InstalledMode := 'local'
  else if Components = 'client' then
    InstalledMode := 'remote'
  else if Components = 'server' then
    InstalledMode := 'server'
  else
    Exit;

  Uninstaller := RemoveQuotes(Command);
  Name := ExtractFileName(Uninstaller);
  Result := (CompareText(ExtractFileDir(Uninstaller), InstalledDir) = 0) and
    (Length(Name) = 12) and (Copy(Name, 1, 5) = 'unins') and
    (StrToIntDef(Copy(Name, 6, 3), -1) >= 0) and (Copy(Name, 9, 4) = '.exe') and
    PlainPath(Uninstaller) and FileExists(Uninstaller) and
    PlainPath(ChangeFileExt(Uninstaller, '.dat')) and FileExists(ChangeFileExt(Uninstaller, '.dat'));
end;

function Existing: Boolean;
begin
  Result := (InstalledDir <> '') and (CompareText(WizardDirValue, InstalledDir) = 0);
end;

// В старых выпусках журнал Inno не снимает атрибут readonly при удалении.
// Меняем только три штатных файла серверной поставки, без прохода по ссылкам.
function AllowLegacyRemoval(Relative: String): Boolean;
var
  Name: String;
  Attr: Cardinal;
begin
  Name := InstalledDir + '\backend\' + Relative;
  Result := PlainPath(Name);
  if Result and FileExists(Name) then begin
    Attr := FileAttributes(Name);
    if (Attr and 1) <> 0 then
      Result := WriteAttributes(Name, Attr and $FFFFFFFE);
  end;
end;

// Штатный деинсталлятор знает исходный журнал файлов, ярлыки и ключи реестра.
// Папка программы может содержать файлы пользователя, поэтому её целиком не удаляем.
function RemoveProgram: Boolean;
var
  Code, Attempts: Integer;
  PreviousDir, PreviousMode, PreviousVersion, PreviousExe, Digest: String;
begin
  PreviousDir := InstalledDir;
  PreviousMode := InstalledMode;
  PreviousVersion := InstalledVersion;
  PreviousExe := Uninstaller;
  Result := ReadInstallation and (InstalledDir = PreviousDir) and (InstalledMode = PreviousMode) and
    (InstalledVersion = PreviousVersion) and (Uninstaller = PreviousExe) and Existing and Idle;
  if Result and (InstalledMode <> 'remote') then
    Result := AllowLegacyRemoval('engine\bin\factory.exe') and
      AllowLegacyRemoval('engine\lib\delivery_contract.py') and
      AllowLegacyRemoval('server\factory-engine.json');
  if not Result then
    Exit;
  Digest := GetSHA256OfFile(Uninstaller);
  Result := Exec(Uninstaller, '/VERYSILENT /NORESTART /SUPPRESSMSGBOXES', ExpandConstant('{tmp}'),
    SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0) and not RegKeyExists(HKCU64, ProductKey);
  // Самоудаление завершается отдельным процессом. Если он ещё работает,
  // Inno при смене режима должен сам выбрать другое имя нового uninsNNN.exe.
  if Result and FileExists(Uninstaller) then begin
    Attempts := 0;
    while FileExists(Uninstaller) and (Attempts < 30) do begin
      Sleep(100);
      Attempts := Attempts + 1;
    end;
    if (Actions.SelectedValueIndex <> ChangeAction) and FileExists(Uninstaller) and
      PlainPath(Uninstaller) and (GetSHA256OfFile(Uninstaller) = Digest) then
      DeleteFile(Uninstaller);
    RemoveDir(InstalledDir);
  end;
end;

// Для профиля берём путь текущего пользователя у Windows (CSIDL_PROFILE).
// Подмена переменной USERPROFILE не должна менять цель удаления.
function ServerFolder: String;
var
  Path: String;
begin
  Result := '';
  Path := StringOfChar(#0, 260);
  if ProfilePath(0, $28, 0, 0, Path) = 0 then
    Result := AddBackslash(Copy(Path, 1, Pos(#0, Path) - 1)) + '.grigdesk';
end;

function ClientFolder: String;
begin
  Result := ExpandConstant('{userappdata}\GrigDesk\GrigDesk Qt');
end;

// Пользовательские переменные GRIGDESK_HOME не указывают, какие папки
// принадлежат именно этой установке. Показываем только стандартные пути.
function ProfileList: String;
begin
  Result := '';
  if InstalledMode <> 'remote' then
    Result := ServerFolder;
  if InstalledMode <> 'server' then begin
    if Result <> '' then
      Result := Result + #13#10;
    Result := Result + ClientFolder + #13#10 + 'HKCU\Software\GrigDesk\GrigDesk Qt';
  end;
end;

// Не очищаем папку второго компонента при удалении отдельного клиента или сервера.
// Пользовательский каталог с другим содержимым не принимаем за профиль сервера.
function SafeProfiles: Boolean;
var
  Folder: String;
begin
  Result := (InstalledMode = 'server') or PlainPath(ClientFolder);
  if not Result or (InstalledMode = 'remote') then
    Exit;
  Folder := ServerFolder;
  Result := PlainPath(Folder) and not FileExists(Folder) and (not DirExists(Folder) or
    (DirExists(Folder + '\state') and PlainPath(Folder + '\state')) or
    (DirExists(Folder + '\chats') and PlainPath(Folder + '\chats')));
end;

// Обе папки ещё раз сверяем после завершения деинсталлятора. Вложенные
// точки перенаправления DelTree удаляет без рекурсивного обхода цели.
function RemoveProfiles: Boolean;
var
  Key: String;
begin
  Key := 'Software\GrigDesk\GrigDesk Qt';
  Result := SafeProfiles;
  if Result and (InstalledMode <> 'remote') and DirExists(ServerFolder) then
    Result := DelTree(ServerFolder, True, True, True);
  if Result and (InstalledMode <> 'server') then
    Result := (not DirExists(ClientFolder) or DelTree(ClientFolder, True, True, True)) and
      (not RegKeyExists(HKCU64, Key) or RegDeleteKeyIncludingSubkeys(HKCU64, Key));
end;

// Удаление требует отдельного диалога, а очистка ещё и ввода DELETE.
// Тихая переустановка никогда не выбирает удаление профилей.
procedure ConfirmRemoval(Purge: Boolean);
var
  Prompt: String;
begin
  if WizardSilent or not Existing then
    Exit;
  Prompt := TextOf('removeConfirm') + #13#10 + InstalledDir;
  if Purge then begin
    if Confirmation.Values[0] <> 'DELETE' then begin
      MsgBox(TextOf('notConfirmed'), mbError, MB_OK);
      Exit;
    end;
    Confirmation.Values[0] := '';
    if not SafeProfiles then begin
      MsgBox(TextOf('unsafeProfile'), mbError, MB_OK);
      Exit;
    end;
    Prompt := TextOf('purge') + '?' + #13#10 + InstalledDir + #13#10 + ProfileList;
  end;
  if MsgBox(Prompt, mbConfirmation, MB_YESNO or MB_DEFBUTTON2) <> IDYES then
    Exit;
  if not Idle then begin
    MsgBox(TextOf('busy'), mbError, MB_OK);
    Exit;
  end;
  if not RemoveProgram then begin
    MsgBox(TextOf('failed'), mbError, MB_OK);
    Exit;
  end;

  FinishedRemoval := True;
  // Inno создаёт папку приложения даже без выбранных файлов. При завершении
  // удаления используем уже существующую временную папку самого мастера.
  WizardForm.DirEdit.Text := ExpandConstant('{tmp}');
  if not Purge then
    MsgBox(TextOf('removed'), mbInformation, MB_OK)
  else if RemoveProfiles then
    MsgBox(TextOf('purged'), mbInformation, MB_OK)
  else begin
    PartialRemoval := True;
    MsgBox(TextOf('partialPurge') + #13#10 + ProfileList, mbError, MB_OK);
  end;
end;

// При повторном запуске предлагаем обслуживание сразу после выбора папки.
// Отдельная страница подтверждения появляется только для полной очистки.
procedure InitializeWizard;
var
  Summary: String;
begin
  if not ReadInstallation then
    InstalledDir := '';
  Summary := TextOf('selectOperation');
  if InstalledDir <> '' then
    Summary := 'GrigDesk ' + InstalledVersion + ' · ' + TextOf(InstalledMode) + #13#10 + Summary;

  Actions := CreateInputOptionPage(wpSelectDir, TextOf('manage'), TextOf('closeFirst'),
    Summary, True, False);
  Actions.Add(TextOf('update'));
  Actions.Add(TextOf('repair'));
  Actions.Add(TextOf('change'));
  Actions.Add(TextOf('uninstall'));
  Actions.Add(TextOf('purge'));
  Actions.SelectedValueIndex := UpdateAction;
  if WizardSilent and (ExpandConstant('{param:MANAGE|}') = 'change') then
    Actions.SelectedValueIndex := ChangeAction
  else if WizardSilent and (ExpandConstant('{param:MANAGE|}') = 'repair') then
    Actions.SelectedValueIndex := RepairAction;
  Confirmation := CreateInputQueryPage(Actions.ID, TextOf('purge'), TextOf('profileShared'),
    TextOf('nativePurge') + #13#10 + ProfileList + #13#10#13#10 + TextOf('purgeConfirm'));
  Confirmation.Add('DELETE', False);
end;

// Для обновления и ремонта проставляем оба флага явно, чтобы последнее
// посещение страницы выбора компонентов не изменило состав при возврате назад.
procedure SelectInstalled;
begin
  if InstalledMode = 'local' then
    WizardSelectComponents('client,server')
  else if InstalledMode = 'remote' then
    WizardSelectComponents('client,!server')
  else
    WizardSelectComponents('!client,server');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := FinishedRemoval;
  if FinishedRemoval then
    Exit;
  if PageID = Actions.ID then
    Result := not Existing or WizardSilent
  else if PageID = Confirmation.ID then
    Result := not Existing or (Actions.SelectedValueIndex <> PurgeAction) or WizardSilent
  else if (PageID = wpSelectComponents) and Existing then
    Result := Actions.SelectedValueIndex <> ChangeAction;
end;

// Отмена и возврат не должны выполнять установку после удаления.
// Смена режима проходит через стандартный экран выбора компонентов.
function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if not Existing then
    Exit;
  if CurPageID = Actions.ID then begin
    if Actions.SelectedValueIndex = UninstallAction then begin
      ConfirmRemoval(False);
      Result := FinishedRemoval;
    end else if Actions.SelectedValueIndex = PurgeAction then
      Confirmation.Values[0] := ''
    else if Actions.SelectedValueIndex <> ChangeAction then
      SelectInstalled;
  end else if CurPageID = Confirmation.ID then begin
    ConfirmRemoval(True);
    Result := FinishedRemoval;
  end;
end;

// Для смены режима сначала штатно удаляем прежние компоненты. При отказе
// пользователя или занятом файле к копированию нового набора не переходим.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Current, Candidate: Int64;
  Same: Boolean;
  Requested: String;
begin
  Result := '';
  if FinishedRemoval then
    Exit;
  Requested := ExpandConstant('{param:MANAGE|}');
  if (Requested <> '') and (not WizardSilent or not Existing or
    ((Requested <> 'update') and (Requested <> 'repair') and (Requested <> 'change'))) then begin
    Result := TextOf('invalid');
    Exit;
  end;
  if WizardSilent and (Requested = 'change') and (ExpandConstant('{param:TYPE|}') = '') then begin
    Result := TextOf('invalid');
    Exit;
  end;
  if not Existing then begin
    if DirExists(ExpandConstant('{app}\backend')) or DirExists(ExpandConstant('{app}\client')) then
      Result := TextOf('unknownFiles');
    Exit;
  end;

  if not Idle then begin
    Result := TextOf('busy');
    Exit;
  end;
  if not StrToVersion(InstalledVersion, Current) or not StrToVersion('{#Version}', Candidate) or
    (Current > Candidate) then begin
    Result := TextOf('olderRelease');
    Exit;
  end;
  if (Actions.SelectedValueIndex <> UpdateAction) and (Current <> Candidate) then begin
    Result := TextOf('matchingRelease');
    Exit;
  end;
  if Actions.SelectedValueIndex <> ChangeAction then begin
    SelectInstalled;
    Exit;
  end;

  Same := (WizardIsComponentSelected('client') = (InstalledMode <> 'server')) and
    (WizardIsComponentSelected('server') = (InstalledMode <> 'remote'));
  if Same then begin
    Result := TextOf('sameMode');
    Exit;
  end;
  if not WizardSilent and
    (MsgBox(TextOf('modeChangeNotice'), mbConfirmation, MB_OKCANCEL) = IDCancel) then begin
    Result := TextOf('cancel');
    Exit;
  end;
  if not RemoveProgram then
    Result := TextOf('failed');
end;
