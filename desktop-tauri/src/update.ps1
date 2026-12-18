# Embedded in the app. The verified installer runs only after the app grants permission and exits.
$ErrorActionPreference = 'Stop'
$parent = Get-Process -Id ([int]$env:RELAY_UPDATE_PARENT)
$cli = Join-Path $HOME '.local\bin\relay.exe'
$app = Join-Path $env:LOCALAPPDATA 'Programs\RelayTauri\Relay.exe'
$folder = Join-Path ([IO.Path]::GetTempPath()) ('relay-setup-' + [guid]::NewGuid().ToString('N'))
$file = Join-Path $folder 'Relay-Setup.exe'
$restart = $false
$installed = $false
$lock = $null
$null = New-Item -ItemType Directory -Path $folder
try {
    $env:RELAY_SKIP_HOOK_INSTALL = '1'
    $expected = & $cli release prepare --release $env:RELAY_UPDATE_RELEASE --out $file --progress | ForEach-Object {
        if ($_ -match '^progress [0-9]+$') {
            [Console]::WriteLine($_)
        } else { $_ }
    } | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$expected.app -or !$expected.cli) { exit 1 }
    $lock = [IO.File]::Open($file, 'Open', 'Read', 'Read')
    if ((Get-FileHash -InputStream $lock -Algorithm SHA256).Hash -ne $expected.hash) { exit 1 }
    [Console]::WriteLine('ready')
    if ([Console]::ReadLine() -cnotmatch '^install (visible|hidden) ([a-z0-9,-]*)$') { exit 0 }
    $restartArgs = @("--restore-apps=$($Matches[2])")
    if ($Matches[1] -eq 'hidden') { $restartArgs += '--hidden' }
    if (!$parent.WaitForExit(30000)) { exit 1 }
    $restart = $true
    Remove-Item Env:RELAY_SKIP_HOOK_INSTALL,Env:RELAY_UPDATE_RELEASE,Env:RELAY_UPDATE_PARENT,Env:RELAY_UPDATE_CANCEL -ErrorAction SilentlyContinue
    # Setup starts a persistent web server. Wait only for Setup itself.
    $setup = Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru
    $setup.WaitForExit()
    $installed = $setup.ExitCode -eq 0 -and (Get-FileHash -LiteralPath $app).Hash -eq $expected.app -and
        (Get-FileHash -LiteralPath $cli).Hash -eq $expected.cli
} finally {
    if ($lock) { $lock.Dispose() }
    Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
    try { [IO.Directory]::Delete($folder, $false) } catch { }
    if ($restart) {
        if (Test-Path -LiteralPath $app) { Start-Process -FilePath $app -ArgumentList $restartArgs }
        if (!$installed) {
            Add-Type -AssemblyName System.Windows.Forms
            [void][Windows.Forms.MessageBox]::Show('업데이트를 완료하지 못했습니다. Relay 설정에서 버전을 다시 확인하세요.', 'Relay')
        }
    }
}
