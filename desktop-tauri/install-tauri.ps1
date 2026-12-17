param(
    [ValidateSet('debug','release')][string]$Profile = 'release',
    [switch]$Launch,
    [switch]$Hidden,
    # Signed production release list. Replacing an installed app needs it.
    [string]$Release,
    [string]$ReleaseKeys,
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'Programs\RelayTauri')
)
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$bin = Join-Path $PSScriptRoot "target\$Profile"
$srcExe = Join-Path $bin 'relay-preview.exe'
$srcDll = Join-Path $bin 'WebView2Loader.dll'

if (-not (Test-Path -LiteralPath $srcExe)) {
    throw "Tauri binary not found at $srcExe. Build desktop-tauri first."
}
if ((Get-Item -LiteralPath $srcExe).VersionInfo.ProductVersion -ne $version) {
    throw "Tauri binary version does not match package.json ($version). Rebuild first."
}

$installDir = $InstallDirectory
$targetExe = Join-Path $installDir 'Relay.exe'
$targetDll = Join-Path $installDir 'WebView2Loader.dll'

# The installed app belongs to production. Check the release before touching the running app.
if (Test-Path -LiteralPath $targetExe) {
    . (Join-Path $repo 'scripts\release-gate.ps1')
    Write-Output "Published release: $(Assert-RelayProductionFile $srcExe 'app' $Release $ReleaseKeys)"
}

# Stop any running Tauri Relay.exe from the target install directory only (never touch CLI relay.exe).
$running = Get-CimInstance Win32_Process -Filter "Name='Relay.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and ([IO.Path]::GetFullPath($_.ExecutablePath) -ieq [IO.Path]::GetFullPath($targetExe)) }
foreach ($proc in $running) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
}
if ($running) {
    Start-Sleep -Milliseconds 500
}

[void][IO.Directory]::CreateDirectory($installDir)
Copy-Item -LiteralPath $srcExe -Destination $targetExe -Force
if (Test-Path -LiteralPath $srcDll) {
    Copy-Item -LiteralPath $srcDll -Destination $targetDll -Force
}

# Create Start Menu shortcut pointing to Tauri Relay.exe.
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
if (Test-Path -LiteralPath $startMenu) {
    $shortcutPath = Join-Path $startMenu 'Relay.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $targetExe
    $shortcut.WorkingDirectory = $installDir
    $shortcut.IconLocation = "$targetExe,0"
    $shortcut.Description = "Relay Desktop (Tauri)"
    $shortcut.Save()
}

# If Windows auto-start currently points to Electron Relay.exe, switch it to Tauri Relay.exe.
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$existingRun = (Get-ItemProperty -Path $runKey -Name 'Relay' -ErrorAction SilentlyContinue).Relay
if ($existingRun -and ($existingRun -match '@relaydesktop\\Relay\.exe')) {
    Set-ItemProperty -Path $runKey -Name 'Relay' -Value "`"$targetExe`" --hidden"
    Write-Output "Updated Windows startup entry to Tauri Relay.exe"
}

Write-Output "Installed Relay (Tauri) $version to $targetExe"

if ($Launch) {
    if ($Hidden) {
        Start-Process -FilePath $targetExe -ArgumentList '--hidden' -WorkingDirectory $installDir
    } else {
        Start-Process -FilePath $targetExe -WorkingDirectory $installDir
    }
    Write-Output "Launched $targetExe"
}
