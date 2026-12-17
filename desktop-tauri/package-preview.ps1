param([ValidateSet('debug','release')][string]$Profile = 'debug')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$repo = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$out = Join-Path $repo 'dist\preview'
[void][IO.Directory]::CreateDirectory($out)
$target = Join-Path $out "Relay-Preview-$version-win-x64.zip"
$bin = Join-Path $PSScriptRoot "target\$Profile"
$exe = Join-Path $bin 'relay-preview.exe'
if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -ne $version) { throw 'Rebuild Preview first.' }
$files = [ordered]@{
    'relay-preview.exe' = $exe
    'WebView2Loader.dll' = Join-Path $bin 'WebView2Loader.dll'
    'relay.bundle.exe' = Join-Path $repo 'dist\relay.exe'
    'start-preview.ps1' = Join-Path $PSScriptRoot 'start-preview.ps1'
    'start-preview.cmd' = Join-Path $PSScriptRoot 'start-preview.cmd'
}
$archive = [IO.Compression.ZipFile]::Open($target,'Create')
try {
    foreach ($entry in $files.GetEnumerator()) {
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $entry.Value, $entry.Key, 'Fastest')
    }
} finally { $archive.Dispose() }
Write-Output $target
