Unicode true
RequestExecutionLevel user
Name "Relay"
; SOURCE holds relay.exe and the install scripts of one build, OUT receives the setup. Both are separate for every candidate.
!ifndef SOURCE
  !error "SOURCE is required"
!endif
!ifndef OUT
  !error "OUT is required"
!endif
OutFile "${OUT}\Relay-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\RelayTauri"
Icon "icons\icon.ico"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Relay"
VIAddVersionKey "FileDescription" "Relay Desktop Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Relay"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\RelayTauri"

; Check installed files before changing either the CLI or the desktop app.
!macro CheckWritable name
  IfFileExists "$INSTDIR\${name}" 0 +5
  ClearErrors
  FileOpen $0 "$INSTDIR\${name}" a
  IfErrors busy
  FileClose $0
!macroend

Section
  SetShellVarContext current
  !insertmacro CheckWritable "Relay.exe"
  !insertmacro CheckWritable "WebView2Loader.dll"
  !insertmacro CheckWritable "Uninstall.exe"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "${SOURCE}\relay.exe"
  File "${SOURCE}\install-cli.ps1"
  File "${SOURCE}\release-gate.ps1"
  File "${SOURCE}\release-keys.json"
  File "install-bundle.ps1"
  ; The bundle script checks the app against the published release before it replaces an installed one.
  File /oname=Relay.app.exe "target\release\relay-preview.exe"
  ; A PowerShell 7 module path inherited from the launching terminal hides Get-FileHash from Windows PowerShell.
  System::Call 'Kernel32::SetEnvironmentVariableW(w "PSModulePath", p 0)'
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-bundle.ps1"'
  Pop $0
  StrCmp $0 0 ready
  MessageBox MB_OK|MB_ICONSTOP "Relay was not changed. This setup is not a published release, a newer version is installed, or an update is in progress." /SD IDOK
  Abort
busy:
  MessageBox MB_OK|MB_ICONSTOP "Exit Relay before updating." /SD IDOK
  Abort
ready:
  SetOutPath "$INSTDIR"
  File /oname=Relay.exe "target\release\relay-preview.exe"
  File "target\release\WebView2Loader.dll"
  CreateShortcut "$SMPROGRAMS\Relay.lnk" "$INSTDIR\Relay.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${ARP}" "DisplayName" "Relay"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\Relay.exe"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  !insertmacro CheckWritable "Relay.exe"
  !insertmacro CheckWritable "WebView2Loader.dll"
  ClearErrors
  Delete "$INSTDIR\Relay.exe"
  IfErrors busy
  Delete "$INSTDIR\WebView2Loader.dll"
  IfErrors 0 cleanup
busy:
  MessageBox MB_OK|MB_ICONSTOP "Exit Relay before uninstalling." /SD IDOK
  Abort
cleanup:
  Delete "$SMPROGRAMS\Relay.lnk"
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Relay"
  StrCmp $0 '"$INSTDIR\Relay.exe" --hidden' 0 +2
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Relay"
  DeleteRegKey HKCU "${ARP}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
