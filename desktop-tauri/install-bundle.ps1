$ErrorActionPreference = 'Stop'
$installed = Join-Path $HOME '.local\bin\relay.exe'
$bundle = Join-Path $PSScriptRoot 'relay.exe'
if (Test-Path -LiteralPath $installed) {
    if ((Get-FileHash -LiteralPath $installed).Hash -eq (Get-FileHash -LiteralPath $bundle).Hash) { exit 0 }
    $current = & $installed version --json | ConvertFrom-Json
    $candidate = & $bundle version --json | ConvertFrom-Json
    if (!$current.version -or !$candidate.version -or
        [version]$current.version -gt [version]$candidate.version -or
        ($current.version -eq $candidate.version -and [datetimeoffset]$current.builtAt -gt [datetimeoffset]$candidate.builtAt)) {
        throw 'Cannot replace the installed CLI. Obtain a matching or newer Relay setup.'
    }
}
& (Join-Path $PSScriptRoot 'install-cli.ps1') -Force
