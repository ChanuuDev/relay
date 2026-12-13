# Hand off desktop replacement before the initiating Relay chat exits.
param(
    [Parameter(Mandatory=$true)][string]$Installer,
    [ValidateRange(1024,65535)][int]$Port = 7474,
    [switch]$Supervisor
)
$ErrorActionPreference = 'Stop'
$setup = (Resolve-Path -LiteralPath $Installer).Path
if ([IO.Path]::GetFileName($setup) -notmatch '^Relay-Setup-(\d+\.\d+\.\d+)\.exe$') { throw 'Unexpected installer name.' }
$version = $Matches[1]
$app = Join-Path $env:LOCALAPPDATA 'Programs\@relaydesktop\Relay.exe'
$bin = Join-Path $env:USERPROFILE '.local\bin'
$journal = Join-Path $bin 'relay-desktop-update.json'
if (!(Test-Path -LiteralPath $app)) { throw 'Desktop is not installed.' }
if (!$Supervisor) {
    $line = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Installer "' + $setup + '" -Port ' + $Port + ' -Supervisor'
    $child = Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList $line -PassThru
    if ($env:RELAY_RUN_ID) { Write-Output "Desktop update handed off to PID $($child.Id)."; exit 0 }
    $null = $child.Handle
    $child.WaitForExit()
    exit $child.ExitCode
}
function Save-DesktopPhase([string]$phase) {
    $state = @{ phase=$phase; version=$version; updatedAt=[DateTime]::UtcNow.ToString('o') }
    [IO.File]::WriteAllText($journal, ($state | ConvertTo-Json))
}
function Test-ActiveRun {
    $workers = Get-CimInstance Win32_Process -Filter "Name='relay.exe' OR Name LIKE 'relay-worker-%.exe'"
    return [bool]($workers | Where-Object {
        $_.ExecutablePath -and ([IO.Path]::GetDirectoryName($_.ExecutablePath) -ieq $bin) -and
        ($_.CommandLine -match '(^|\s)bot-run(\s|$)')
    })
}
$lock = [IO.File]::Open((Join-Path $bin 'relay-desktop-update.lock'),'OpenOrCreate','ReadWrite','None')
try {
    Save-DesktopPhase 'waiting'
    $hash = (Get-FileHash -LiteralPath $setup).Hash
    while (Test-ActiveRun) { Start-Sleep -Seconds 3 }
    if ((Get-FileHash -LiteralPath $setup).Hash -ne $hash) { throw 'Installer changed while waiting.' }
    $cli = Join-Path $bin 'relay.exe'
    $expected = & $cli version --json | ConvertFrom-Json
    if ($expected.version -ne $version) { throw 'Install the matching CLI first.' }
    $url = "http://127.0.0.1:$Port/api/v1/health"
    $health = Invoke-RestMethod -Uri $url -TimeoutSec 8
    if ($health.build -ne $expected.build) { throw 'The selected server does not match the installed CLI.' }
    $apps = @(Get-Process -Name Relay -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $app })
    $visible = [bool]($apps | Where-Object { $_.MainWindowHandle -ne 0 })
    Save-DesktopPhase 'installing'
    try {
        $apps | Stop-Process -Force -ErrorAction SilentlyContinue
        $process = Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
        if ($process.ExitCode -ne 0 -or (Get-Item -LiteralPath $app).VersionInfo.ProductVersion -notin @($version,"$version.0")) { throw 'Desktop replacement failed.' }
    } finally {
        Start-Process -FilePath "relay://web?port=$Port" -WindowStyle Hidden
        if ($apps.Count -and (Test-Path -LiteralPath $app)) {
            if ($visible) { Start-Process -FilePath $app -WindowStyle Hidden }
            else { Start-Process -FilePath $app -ArgumentList '--hidden' -WindowStyle Hidden }
        }
    }
    Save-DesktopPhase 'verifying'
    for ($i = 0; $i -lt 45; $i++) {
        try {
            $health = Invoke-RestMethod -Uri $url -TimeoutSec 3
            if ($health.status -eq 'ok' -and $health.build -eq $expected.build -and $health.appVersion -eq $version) {
                Save-DesktopPhase 'completed'
                Write-Output "Relay desktop $version and web verified."
                exit 0
            }
        } catch { }
        Start-Sleep -Seconds 1
    }
    throw 'Web recovery timed out.'
} catch { Save-DesktopPhase 'failed'; throw }
finally { $lock.Dispose() }
