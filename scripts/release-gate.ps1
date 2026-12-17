# Decides whether a file may replace the production copy that is installed on this PC.
# Only files listed in a signed production release pass. Local builds and unpublished candidates do not.
function Get-RelayProductionIndex([string]$Path, [string]$KeysPath) {
    if (-not $KeysPath) {
        foreach ($place in @((Join-Path $PSScriptRoot 'release-keys.json'), (Join-Path $PSScriptRoot '..\src\release\keys.json'))) {
            if (Test-Path -LiteralPath $place -PathType Leaf) { $KeysPath = $place; break }
        }
    }
    if (-not $KeysPath) { throw 'Release keys are missing.' }
    $envelope = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $Path).Path) | ConvertFrom-Json
    if ($envelope.schemaVersion -ne 1 -or -not $envelope.payload) { throw 'Unknown release list format.' }
    $payload = [Convert]::FromBase64String($envelope.payload)
    $keys = ([IO.File]::ReadAllText((Resolve-Path -LiteralPath $KeysPath).Path) | ConvertFrom-Json).keys
    $valid = $false
    foreach ($item in $envelope.signatures) {
        $key = $keys | Where-Object { $_.id -ceq $item.key } | Select-Object -First 1
        if (-not $key) { continue }
        $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
        try {
            $parameters = New-Object Security.Cryptography.RSAParameters
            $parameters.Modulus = [Convert]::FromBase64String($key.n)
            $parameters.Exponent = [Convert]::FromBase64String($key.e)
            $rsa.ImportParameters($parameters)
            if ($rsa.VerifyData($payload, 'SHA256', [Convert]::FromBase64String($item.signature))) { $valid = $true }
        } finally { $rsa.PersistKeyInCsp = $false; $rsa.Dispose() }
    }
    if (-not $valid) { throw 'The release list signature does not match.' }
    $index = [Text.Encoding]::UTF8.GetString($payload) | ConvertFrom-Json
    if ($index.schemaVersion -ne 1 -or $index.environment -cne 'production') { throw 'This is not a production release list.' }
    return $index
}

function Assert-RelayProductionFile([string]$File, [string]$Component, [string]$Release, [string]$KeysPath) {
    $hint = 'Production install refused: the installed Relay only changes from Settings > Update, or from a published setup file. Development builds stay in staging (relay stage install).'
    if (-not $Release) { throw $hint }
    $index = Get-RelayProductionIndex $Release $KeysPath
    $stream = [IO.File]::OpenRead($File)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { $hash = ([BitConverter]::ToString($algorithm.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() }
    finally { $algorithm.Dispose(); $stream.Dispose() }
    foreach ($entry in $index.releases) {
        if ($entry.withdrawn) { continue }
        foreach ($record in $entry.components.$Component.files) { if ($record.sha256 -ceq $hash) { return $entry.version } }
    }
    throw $hint
}
