# Relay 포트 7474를 Hyper-V/WinNAT 동적 예약 범위에서 빼고, 앞으로 예약되지 않도록 관리 제외로 고정한다. 관리자 권한으로 실행된다.
$ErrorActionPreference = 'Continue'
$log = Join-Path $PSScriptRoot 'fix-port-7474.log'
"start $(Get-Date -Format o)" | Out-File $log
net stop winnat 2>&1 | Out-File $log -Append
netsh int ipv4 add excludedportrange protocol=tcp startport=7474 numberofports=1 2>&1 | Out-File $log -Append
net start winnat 2>&1 | Out-File $log -Append
netsh interface ipv4 show excludedportrange protocol=tcp 2>&1 | Out-File $log -Append
"end $(Get-Date -Format o)" | Out-File $log -Append
