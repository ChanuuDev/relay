# Run in a separate PowerShell process. Build the release and installer files first.
param([string]$PreviousCli, [string]$PreviousApp)
$ErrorActionPreference = 'Stop'
$compiler = if ($env:MAKENSIS) { $env:MAKENSIS } else { 'makensis.exe' }
$version = (Get-Content -Raw (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json).version
$id = 'relay-setup-' + [guid]::NewGuid().ToString('N')
$root = Join-Path ([IO.Path]::GetTempPath()) $id
if ($root -match '[$"]') { throw 'Unsupported temporary path' }
$registry = "Software\$id"
$key = "HKCU:\$registry"
$app = Join-Path $root 'Relay App'
$exe = Join-Path $app 'Relay.exe'
$setup = Join-Path $root 'Relay-Trial.exe'
$homeDir = Join-Path $root 'User Profile'
$bin = Join-Path $homeDir '.local\bin'
$cli = Join-Path $bin 'relay.exe'
$shortcut = Join-Path $root 'Relay.lnk'
$release = Join-Path $PSScriptRoot 'target\release'
$repo = Split-Path $PSScriptRoot
$package = Join-Path $repo "dist\candidates\$version-$((git -C $repo rev-parse HEAD).Substring(0, 12))"
$bundle = Join-Path $package 'relay.exe'
$payload = Join-Path $root 'package'
$list = Join-Path $root 'releases.json'
function Assert-Trial($ok, $message) { if (!$ok) { throw $message } }
function Invoke-SetupTrial([string]$file, [bool]$success) {
    $p = Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    Assert-Trial (($p.ExitCode -eq 0) -eq $success) "Unexpected exit $($p.ExitCode) from $file"
}
function Assert-SameFile($first, $second) {
    Assert-Trial ((Get-FileHash -LiteralPath $first).Hash -eq (Get-FileHash -LiteralPath $second).Hash) "File mismatch: $first"
}
Assert-Trial (!(Test-Path -LiteralPath $key) -and !(Test-Path -LiteralPath $root)) 'Trial collision'
if ($PreviousApp) { $PreviousApp = (Resolve-Path -LiteralPath $PreviousApp).Path }
if ($PreviousCli) { $PreviousCli = (Resolve-Path -LiteralPath $PreviousCli).Path }
[void][IO.Directory]::CreateDirectory($homeDir)
$env:RELAY_USER_HOME = $homeDir
$env:RELAY_DATA_DIR = Join-Path $homeDir '.relay'
$env:RELAY_HOOK_BIN_DIR = $bin
$env:RELAY_SKIP_HOOK_INSTALL = '1'
$env:CODEX_HOME = Join-Path $homeDir '.codex'
$env:GROK_HOME = Join-Path $homeDir '.grok'
[void][IO.Directory]::CreateDirectory($env:RELAY_DATA_DIR)
$marker = Join-Path $env:RELAY_DATA_DIR 'config.json'
[IO.File]::WriteAllText($marker, '{"schemaVersion":2,"retentionDays":37}')
$original = (Get-FileHash $marker).Hash

Push-Location $PSScriptRoot
try {
    # Redirect shell integration to unique test-only destinations before compiling.
    $source = Get-Content -Raw setup.nsi
    $source = $source.Replace('${OUT}\Relay-Setup-${VERSION}.exe', $setup).
        Replace('$LOCALAPPDATA\Programs\RelayTauri', $app).
        Replace('$SMPROGRAMS\Relay.lnk', $shortcut).
        Replace('Software\Microsoft\Windows\CurrentVersion\Uninstall\RelayTauri', "$registry\App").
        Replace('Software\Microsoft\Windows\CurrentVersion\Run', "$registry\Run").
        Replace('File "install-bundle.ps1"', "File `"$root\install-bundle.ps1`"")
    Assert-Trial ($source -notmatch 'LOCALAPPDATA|SMPROGRAMS|CurrentVersion|File "install-bundle.ps1"|\$\{OUT\}\\Relay-Setup') 'Unisolated NSIS destination'
    if ($PreviousApp) {
        # Pause only the isolated trial installer between the DLL and app swaps.
        $swap = '  System::Call ''Kernel32::MoveFileExW(w "$INSTDIR\Relay.next.exe"'
        Assert-Trial ($source.Contains($swap)) 'App swap not found'
        $gate = @('  IfFileExists "$INSTDIR\pause-update" 0 resume_trial',
            '  FileOpen $0 "$INSTDIR\before-swap" w', '  FileClose $0',
            '  Sleep 60000', 'resume_trial:', '') -join [Environment]::NewLine
        $source = $source.Replace($swap, $gate + $swap)
    }
    $helper = (Get-Content -Raw install-bundle.ps1).Replace('$HOME ', '$env:RELAY_USER_HOME ').
        Replace('(Join-Path $env:LOCALAPPDATA ''Programs\RelayTauri\Relay.exe'')', "'$exe'").
        Replace('Join-Path $env:LOCALAPPDATA ''Programs\RelayTauri\Relay.exe''', "'$exe'").
        Replace("'install-cli.ps1') -Force", "'install-cli.ps1') -Force -NoPath -NoProtocol -InstallDirectory (Split-Path -Parent " + '$installed) -ProductionDirectory (Split-Path -Parent $installed)')
    Assert-Trial ($helper.Contains('-NoPath -NoProtocol -InstallDirectory') -and !$helper.Contains('$HOME') -and !$helper.Contains('LOCALAPPDATA')) 'Unisolated CLI'
    Set-Content -LiteralPath "$root\install-bundle.ps1" -Value $helper -Encoding UTF8
    Set-Content -LiteralPath "$root\trial.nsi" -Value $source -Encoding UTF8
    # The trial signs its own list with a throwaway key, so it never needs the real one.
    [void][IO.Directory]::CreateDirectory($payload)
    Copy-Item -Path "$package\*" -Destination $payload
    & node (Join-Path $PSScriptRoot 'trial-release.mjs') $list "$payload\release-keys.json" $version $bundle "$release\relay-preview.exe"
    Assert-Trial ($LASTEXITCODE -eq 0) 'Trial release list failed'
    & $compiler /V2 /NOCD "/DVERSION=$version" "/DSOURCE=$payload" "/DOUT=$root" "$root\trial.nsi"
    Assert-Trial ($LASTEXITCODE -eq 0) 'NSIS build failed'
    Invoke-SetupTrial $setup $true
    Assert-SameFile $exe "$release\relay-preview.exe"
    Assert-SameFile "$app\WebView2Loader.dll" "$release\WebView2Loader.dll"
    Assert-SameFile $cli $bundle
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    Assert-Trial ($link.TargetPath -eq $exe) 'Wrong shortcut'
    Assert-Trial ((Get-ItemProperty -LiteralPath "$key\App").DisplayVersion -eq $version) 'Wrong version'
    Write-Output "Fresh Tauri $version, CLI, DLL, shortcut and registry OK"

    if ($PreviousCli) { Copy-Item -LiteralPath $PreviousCli -Destination $cli -Force }
    $before = (Get-FileHash $cli).Hash
    foreach ($path in @($exe, "$app\WebView2Loader.dll", "$app\Uninstall.exe")) {
        Write-Output "Checking locked $([IO.Path]::GetFileName($path))"
        $lock = [IO.File]::Open($path, 'Open', 'Read', 'Read')
        try {
            Invoke-SetupTrial $setup $false
            if ($path -ne "$app\Uninstall.exe") {
                # Run in place to observe the uninstaller's own exit code.
                $p = Start-Process -FilePath "$app\Uninstall.exe" -ArgumentList "/S _?=$app" -WindowStyle Hidden -Wait -PassThru
                Assert-Trial ($p.ExitCode -ne 0) 'Uninstall should have stopped'
                Assert-Trial ((Test-Path -LiteralPath $shortcut) -and (Test-Path -LiteralPath "$key\App")) 'Lost shell integration'
            }
        } finally { $lock.Dispose() }
        Assert-Trial ((Get-FileHash $cli).Hash -eq $before) "Locked update changed CLI: $path"
        Assert-SameFile $exe "$release\relay-preview.exe"
        Assert-SameFile "$app\WebView2Loader.dll" "$release\WebView2Loader.dll"
    }
    if ($PreviousCli) {
        # Without a signed list, or with a list that does not name this file, the installed copy stays.
        Invoke-SetupTrial $setup $false
        $env:RELAY_RELEASE_FILE = "$list.other"
        Invoke-SetupTrial $setup $false
        Assert-Trial ((Get-FileHash $cli).Hash -eq $before) 'Unpublished setup changed the CLI'
        Write-Output 'Unpublished setup refused OK'
    }
    $env:RELAY_RELEASE_FILE = $list
    if ($PreviousApp) {
        Assert-Trial ((Get-FileHash $PreviousApp).Hash -ne (Get-FileHash $exe).Hash) 'Expected a different previous app'
        Copy-Item -LiteralPath $PreviousApp -Destination $exe -Force
        [void](New-Item -ItemType File -Path "$app\pause-update")
        $trial = Start-Process -FilePath $setup -ArgumentList '/S' -WindowStyle Hidden -PassThru
        try {
            for ($i = 0; $i -lt 600 -and !$trial.HasExited; $i++) {
                if (Test-Path -LiteralPath "$app\before-swap") { break }
                Start-Sleep -Milliseconds 100
            }
            Assert-Trial (!$trial.HasExited -and (Test-Path -LiteralPath "$app\before-swap")) 'Did not reach app swap'
        } finally {
            if (!$trial.HasExited) { $trial.Kill() }
            $trial.WaitForExit()
        }
        Assert-SameFile $exe $PreviousApp
        Assert-SameFile "$app\Relay.next.exe" "$release\relay-preview.exe"
        Assert-Trial ((Get-FileHash $marker).Hash -eq $original) 'Interruption changed user data'
        Remove-Item -LiteralPath "$app\pause-update", "$app\before-swap"
        Write-Output 'Interrupted before app swap, previous app and profile retained OK'
    }
    Invoke-SetupTrial $setup $true
    Assert-SameFile $cli $bundle
    Assert-SameFile $exe "$release\relay-preview.exe"
    Assert-SameFile "$app\WebView2Loader.dll" "$release\WebView2Loader.dll"
    Assert-Trial (!(Test-Path -LiteralPath "$app\Relay.next.exe")) 'Incomplete app swap'
    Write-Output 'Locked update refused before CLI replacement, retry OK'

    [void](New-Item -Path "$key\Run" -Force)
    Set-ItemProperty -LiteralPath "$key\Run" -Name Relay -Value ('"' + $exe + '" --hidden')
    Invoke-SetupTrial "$app\Uninstall.exe" $true
    for ($i=0; $i -lt 100 -and (Test-Path -LiteralPath $exe); $i++) { Start-Sleep -Milliseconds 100 }
    foreach ($path in @($exe, "$app\WebView2Loader.dll", $shortcut, "$key\App")) {
        Assert-Trial (!(Test-Path -LiteralPath $path)) "Not removed: $path"
    }
    Assert-Trial (!(Get-ItemProperty -LiteralPath "$key\Run").Relay) 'Autostart remains'
    Assert-SameFile $cli $bundle
    Assert-Trial ((Get-FileHash $marker).Hash -eq $original) 'User data changed'
    Write-Output 'Uninstall removed shell integration, CLI and profile retained OK'
} finally {
    Pop-Location
    if ($id -match '^relay-setup-[0-9a-f]{32}$' -and $key -eq "HKCU:\Software\$id" -and (Test-Path -LiteralPath $key)) {
        Remove-Item -LiteralPath $key -Recurse -Force
    }
    if ((Resolve-Path -LiteralPath $root).Path -eq (Join-Path ([IO.Path]::GetTempPath()) $id) -and $id -match '^relay-setup-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
