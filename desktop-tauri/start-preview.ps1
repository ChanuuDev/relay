param([switch]$Login, [switch]$PrepareOnly)
$ErrorActionPreference = 'Stop'
$package = $PSScriptRoot
$preview = Join-Path $package 'relay-preview.exe'
$bundle = Join-Path $package 'relay.bundle.exe'
$idFile = Join-Path $package 'trial-id.txt'
if (!(Test-Path -LiteralPath $idFile)) {
    if ($Login) { exit 0 }
    $id = [guid]::NewGuid().ToString('N')
    $stream = [IO.File]::Open($idFile, 'CreateNew', 'Write', 'None')
    try { $stream.Write([Text.Encoding]::ASCII.GetBytes($id), 0, 32) } finally { $stream.Dispose() }
}
$id = [IO.File]::ReadAllText($idFile)
if ($id -cnotmatch '\A[a-f0-9]{32}\z') { throw 'Invalid trial ID.' }
$root = Join-Path ([IO.Path]::GetTempPath()) "relay-trial-$id"
$data = Join-Path $root 'data'
$config = Join-Path $data 'config.json'
if ($Login -and !(Test-Path -LiteralPath $config)) { exit 0 }
foreach ($path in @($root, $data, (Join-Path $root 'home'))) {
    $folder = [IO.Directory]::CreateDirectory($path)
    if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid trial directory.' }
}
# Only the child processes inherit this environment. Do not load a user Relay profile.
foreach ($key in [Environment]::GetEnvironmentVariables().Keys) {
    if ($key -match '^(RELAY_|WEBVIEW2_|CODEX_|CLAUDE_|GROK_|ANTIGRAVITY_)') {
        [Environment]::SetEnvironmentVariable($key, $null, 'Process')
    }
}
$env:RELAY_DATA_DIR = $data
$env:RELAY_USER_HOME = Join-Path $root 'home'
$env:CODEX_HOME = Join-Path $env:RELAY_USER_HOME '.codex'
$env:RELAY_SKIP_HOOK_INSTALL = '1'
$env:RELAY_TRIAL_PROFILE = Join-Path $root 'preview-webview'
$env:RELAY_TRIAL_PORTABLE = '1'
if (Test-Path -LiteralPath $config) {
    $saved = [IO.File]::ReadAllText($config) | ConvertFrom-Json
    $port = [int]$saved.webPort
    if ($saved.mode -ne 'local' -or $port -lt 1024 -or $port -gt 65535) { throw 'Invalid local trial config.' }
} else {
    $socket = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $socket.Start()
    try { $port = $socket.LocalEndpoint.Port } finally { $socket.Stop() }
}
$env:RELAY_TRIAL_PORT = "$port"
$cli = Join-Path $root 'relay.exe'
if (!(Test-Path -LiteralPath $cli)) {
    if ($Login) { exit 0 }
    $copy = Join-Path $root 'relay.bundle.exe'
    if (!(Test-Path -LiteralPath $copy)) { [IO.File]::Copy($bundle, $copy) }
    $install = Start-Process -FilePath $preview -ArgumentList '--trial-install' -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw 'Isolated CLI installation failed.' }
}
if ((Get-FileHash -LiteralPath $cli).Hash -ne (Get-FileHash -LiteralPath $bundle).Hash) {
    throw 'The isolated CLI does not match this Preview package.'
}
if ($PrepareOnly) { exit 0 }
if (!(Test-Path -LiteralPath $config)) { $env:RELAY_TRIAL_SETUP = '1' }
if ($Login) {
    Start-Process -FilePath $preview -ArgumentList '--trial-login' -WorkingDirectory $root -WindowStyle Hidden
} else {
    Start-Process -FilePath $preview -WorkingDirectory $root
}
