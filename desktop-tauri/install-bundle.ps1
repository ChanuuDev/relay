# Runs inside the setup file. Installs the bundled CLI and approves the bundled app before the setup copies it.
$ErrorActionPreference = 'Stop'
$installed = Join-Path $HOME '.local\bin\relay.exe'
$installedApp = Join-Path $env:LOCALAPPDATA 'Programs\RelayTauri\Relay.exe'
$bundle = Join-Path $PSScriptRoot 'relay.exe'
$app = Join-Path $PSScriptRoot 'Relay.app.exe'
function Test-Same([string]$Left, [string]$Right) { (Get-FileHash -LiteralPath $Left).Hash -eq (Get-FileHash -LiteralPath $Right).Hash }

$cliChanges = (Test-Path -LiteralPath $installed) -and !(Test-Same $installed $bundle)
$appChanges = (Test-Path -LiteralPath $installedApp) -and !(Test-Same $installedApp $app)
$release = $env:RELAY_RELEASE_FILE
if ($cliChanges -or $appChanges) {
    # A Relay that is already installed only moves to a published release. The bundled CLI reads the signed list when none was given.
    $hooks = $env:RELAY_SKIP_HOOK_INSTALL
    $env:RELAY_SKIP_HOOK_INSTALL = '1'
    if (!$release) {
        $release = Join-Path $PSScriptRoot 'releases.json'
        & $bundle release fetch --out $release
        if ($LASTEXITCODE -ne 0) { throw 'This setup is not a published release, or the release list could not be read.' }
    }
    $env:RELAY_SKIP_HOOK_INSTALL = $hooks
    . (Join-Path $PSScriptRoot 'release-gate.ps1')
    if ($cliChanges) { $null = Assert-RelayProductionFile $bundle 'cli' $release }
    if ($appChanges) { $null = Assert-RelayProductionFile $app 'app' $release }
}
if ((Test-Path -LiteralPath $installed) -and !$cliChanges) { exit 0 }
if ($cliChanges) {
    $current = & $installed version --json | ConvertFrom-Json
    $candidate = & $bundle version --json | ConvertFrom-Json
    if (!$current.version -or !$candidate.version -or
        [version]$current.version -gt [version]$candidate.version -or
        ($current.version -eq $candidate.version -and [datetimeoffset]$current.builtAt -gt [datetimeoffset]$candidate.builtAt)) {
        throw 'Cannot replace the installed CLI. Obtain a matching or newer Relay setup.'
    }
}
& (Join-Path $PSScriptRoot 'install-cli.ps1') -Force -Release $release
