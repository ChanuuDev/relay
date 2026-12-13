# Never use taskkill /IM Relay.exe: the CLI and the desktop share that name.
!macro customCheckAppRunning
  System::Call 'kernel32::SetEnvironmentVariable(t "RELAY_INSTALL_APP", t "$INSTDIR\Relay.exe")'
  nsExec::Exec '"$PowerShellPath" -NoProfile -NonInteractive -Command "try { Get-Process -Name Relay -ErrorAction SilentlyContinue | Where-Object { $$_.Path -ieq $$env:RELAY_INSTALL_APP } | Stop-Process -Force -ErrorAction Stop; exit 0 } catch { exit 1 }"'
  Pop $0
  StrCmp $0 0 +2
    Abort
!macroend
