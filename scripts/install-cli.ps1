param(
    [string]$InstallDirectory = (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.local\bin'),
    [string]$ExecutablePath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\relay.exe'),
    [switch]$NoPath,
    [switch]$NoProtocol,
    [string]$ProtocolKey = 'HKCU:\Software\Classes\relay',
    [switch]$Force,
    [switch]$Supervisor,
    # Signed production release list. Replacing the copy in the production directory needs it.
    [string]$Release,
    [string]$ReleaseKeys,
    [string]$ProductionDirectory = (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.local\bin')
)

$ErrorActionPreference = 'Stop'
if (-not [IO.Path]::IsPathRooted($InstallDirectory)) { throw 'InstallDirectory must be absolute.' }
if ($InstallDirectory.IndexOfAny([char[]]';"') -ge 0) { throw 'InstallDirectory cannot contain PATH separators or quotes.' }
$installRoot = [IO.Path]::GetFullPath($InstallDirectory)
$source = (Resolve-Path -LiteralPath $ExecutablePath).Path
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw 'Build dist/relay.exe before installing.' }
$target = Join-Path $installRoot 'relay.exe'

function Get-ExecutableHash([string]$FilePath) {
    $stream = [IO.File]::OpenRead($FilePath)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToBase64String($algorithm.ComputeHash($stream)) }
    finally { $algorithm.Dispose(); $stream.Dispose() }
}

# Never replace a linked executable or write through a linked installation directory.
foreach ($file in @('relay.exe','relay-update.json','relay-update.json.tmp','relay-update.lock','relay.previous.exe','relay.candidate.exe')) {
    $path = Join-Path $installRoot $file
    if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Linked update file.' }
}
$cursor = $installRoot
while ($cursor) {
    if ((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Linked installation target not supported: $cursor"
    }
    $cursor = Split-Path -Parent $cursor
}

# A running relay.exe cannot be overwritten, but it can be renamed. Replaced copies keep this suffix until their process exits.
function Remove-StaleCopies([string]$Directory) {
    Get-ChildItem -LiteralPath $Directory -Filter 'relay-worker-*.exe' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^relay-worker-[0-9]+\.exe$' } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
    Get-ChildItem -LiteralPath $Directory -Filter 'relay.exe.*.old' -File -ErrorAction SilentlyContinue |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
}
# Web servers started from the installed executable; they are restarted from the new one with `relay web --reload`.
function Get-WebServers([string]$Executable) {
    @(Get-CimInstance Win32_Process -Filter "Name='relay.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $Executable) -and ($_.CommandLine -match '(^|\s)web(\s|$)') })
}
function Format-Argument([string]$Value) {
    if ($Value -match '[\s"]') { return '"' + $Value.Replace('"', '\"') + '"' }
    return $Value
}

$copyNeeded = $true
$servers = @()
if (Test-Path -LiteralPath $target) {
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw "Target is not a file: $target" }
    $copyNeeded = (Get-ExecutableHash $source) -ne (Get-ExecutableHash $target)
    if ($copyNeeded -and -not $Force) { throw "Existing executable differs. Use -Force to replace it: $target" }
}
$journal = Join-Path $installRoot 'relay-update.json'
$previous = Join-Path $installRoot 'relay.previous.exe'
function Save-Phase([string]$phase) {
    $json = @{ phase=$phase; servers=$servers; updatedAt=[DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText("$journal.tmp", $json)
    Move-Item -LiteralPath "$journal.tmp" -Destination $journal -Force
}
# Agent runs live outside the server and the restarted server picks them up again, so 'busy' alone does not hold an update.
# Servers that do not report Relay-Restart are held as before.
function Test-Held($response) {
    $activity = $response.Headers['Relay-Activity']
    return [bool]($activity -and $activity -ne 'idle' -and $response.Headers['Relay-Restart'] -ne 'safe')
}
function Restart-Servers($expected) {
    foreach ($server in $servers) {
        if (!$expected) {
            # Rollback may launch an older CLI that does not understand Relay-Activity.
            $current = $null
            try {
                $current = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$($server.port)/api/v1/health" -TimeoutSec 8 -MaximumRedirection 0
            } catch {
                if ($_.Exception.Status -ne [Net.WebExceptionStatus]::ConnectFailure) { throw }
            }
            if ($current -and (Test-Held $current)) {
                throw 'Rollback deferred while the server has active work.'
            }
        }
        $line = 'web --reload --port ' + [int]$server.port + ' --data-dir ' + (Format-Argument $server.directory)
        $env:RELAY_RELOAD_UPDATING = '1'
        try { $process = Start-Process -FilePath $target -ArgumentList $line -WindowStyle Hidden -PassThru }
        finally { Remove-Item Env:RELAY_RELOAD_UPDATING -ErrorAction SilentlyContinue }
        $null = $process.Handle
        if (-not $process.WaitForExit(150000)) { $process.Kill(); throw 'Web server restart timed out.' }
        if ($process.ExitCode -ne 0) { throw 'Web server restart failed.' }
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$($server.port)/api/v1/health" -TimeoutSec 8 -MaximumRedirection 0
        $health = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json
        # The setup file is 32-bit and so is its PowerShell, where Get-Process cannot read the path of the 64-bit server.
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$response.Headers['Relay-Pid'])"
        if ($owner.ExecutablePath -ine $target -or $health.status -ne 'ok' -or $health.dataDirectory -ine $server.directory -or
            ($expected -and ($health.appVersion -ne $expected.version -or ($expected.build -and $health.build -ne $expected.build)))) {
            throw 'Unexpected web server identity or build.'
        }
        Write-Output "Web server restarted: relay $line"
    }
}
$pending = $false
if (Test-Path -LiteralPath $journal) {
    $prior = [IO.File]::ReadAllText($journal) | ConvertFrom-Json
    $pending = $prior.phase -in 'switching','verifying','rollback','failed'
}
# An interrupted update may always roll back. Everything else that changes the production copy must be a published file.
if (!$pending -and $copyNeeded -and (Test-Path -LiteralPath $target) -and ($installRoot -ieq [IO.Path]::GetFullPath($ProductionDirectory))) {
    $gate = Join-Path $PSScriptRoot 'release-gate.ps1'
    if (-not (Test-Path -LiteralPath $gate -PathType Leaf)) { throw 'Production install refused: release-gate.ps1 is missing.' }
    . $gate
    Write-Output "Published release: $(Assert-RelayProductionFile $source 'cli' $Release $ReleaseKeys)"
}
if (!$Supervisor -and ($pending -or ($copyNeeded -and (Test-Path -LiteralPath $target)))) {
    # The child owns the deployment. Its lifetime and output do not depend on the calling agent.
    $options = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$PSCommandPath,'-InstallDirectory',$installRoot,'-ExecutablePath',$source,'-Force','-Supervisor','-ProtocolKey',$ProtocolKey)
    if ($NoPath) { $options += '-NoPath' }
    if ($NoProtocol) { $options += '-NoProtocol' }
    # The child checks the same release again right before it replaces the file.
    if ($Release) { $options += @('-Release', (Resolve-Path -LiteralPath $Release).Path) }
    if ($ReleaseKeys) { $options += @('-ReleaseKeys', (Resolve-Path -LiteralPath $ReleaseKeys).Path) }
    $options += @('-ProductionDirectory', $ProductionDirectory)
    $line = ($options | ForEach-Object { Format-Argument $_ }) -join ' '
    $process = Start-Process -FilePath 'powershell.exe' -ArgumentList $line -WindowStyle Hidden -PassThru
    $null = $process.Handle
    $process.WaitForExit()
    if ($process.ExitCode -eq 23) { throw 'Relay has active work or its state is unknown. Retry after the current reply finishes.' }
    if ($process.ExitCode -ne 0) { throw 'Independent update failed. Check relay-update.json.' }
    $result = [IO.File]::ReadAllText($journal) | ConvertFrom-Json
    Write-Output 'Replaced the running executable'
    foreach ($server in $result.servers) { Write-Output "Web server restarted: relay web --reload --port $($server.port) --data-dir (preserved)" }
    exit 0
}
if ($Supervisor) {
    $lock = [IO.File]::Open((Join-Path $installRoot 'relay-update.lock'),'OpenOrCreate','ReadWrite','None')
    $rollback = $false
    try {
        if ($pending) {
            if (!(Test-Path -LiteralPath $previous -PathType Leaf)) { throw 'Rollback binary missing.' }
            $servers = @($prior.servers)
            $rollback = $true
            throw 'Interrupted update.'
        }
        Remove-StaleCopies $installRoot
        $servers = @(foreach ($old in (Get-WebServers $target)) {
            $port = 7474
            if ($old.CommandLine -match '--port[= ]+(\d+)') { $port = [int]$Matches[1] }
            $res = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/api/v1/health" -TimeoutSec 8 -MaximumRedirection 0
            if ([int]$res.Headers['Relay-Pid'] -ne $old.ProcessId) { throw 'Unexpected server PID.' }
            if (Test-Held $res) {
                exit 23
            }
            $body = [Text.Encoding]::UTF8.GetString($res.RawContentStream.ToArray()) | ConvertFrom-Json
            [pscustomobject]@{ port=$port; directory=$body.dataDirectory }
        })
        Save-Phase 'staging'
        $candidate = Join-Path $installRoot 'relay.candidate.exe'
        Copy-Item -LiteralPath $source -Destination $candidate -Force
        if ((Get-ExecutableHash $source) -ne (Get-ExecutableHash $candidate)) { throw 'Staging failed.' }
        if ($servers.Count -or (Get-Item -LiteralPath $target).Length -gt 1MB) {
            $expected = & $candidate version --json | ConvertFrom-Json
            if (!$expected.version) { throw 'Invalid candidate build.' }
        }
        Copy-Item -LiteralPath $target -Destination $previous -Force
        Save-Phase 'switching'
        $rollback = $true
        Move-Item -LiteralPath $target -Destination "$target.$PID.old"
        Move-Item -LiteralPath $candidate -Destination $target
        Save-Phase 'verifying'
        Restart-Servers $expected
        Save-Phase 'registering'
        $rollback = $false
        Remove-StaleCopies $installRoot
    } catch {
        if ($rollback) {
            try {
                Save-Phase 'rollback'
                if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination "$target.$PID.failed.old" }
                Copy-Item -LiteralPath $previous -Destination $target
                Restart-Servers $null
                Save-Phase 'rolled-back'
                if ($pending) { exit 0 }
            } catch { Save-Phase 'failed' }
        }
        throw
    } finally { if ($rollback -or $pending) { $lock.Dispose() } }
} elseif ($copyNeeded) {
    [IO.Directory]::CreateDirectory($installRoot) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target
}

function Test-PathEntry([string]$PathValue, [string]$Directory) {
    $expected = $Directory.Replace('/', '\').TrimEnd('\')
    foreach ($entry in ($PathValue -split ';')) {
        $expanded = [Environment]::ExpandEnvironmentVariables($entry.Trim().Trim('"')).Replace('/', '\').TrimEnd('\')
        if ($expanded -ieq $expected) { return $true }
    }
    return $false
}

if (-not $NoPath) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not (Test-PathEntry $userPath $installRoot)) {
        $updatedPath = if ([string]::IsNullOrEmpty($userPath)) { $installRoot } else { $userPath.TrimEnd(';') + ';' + $installRoot }
        [Environment]::SetEnvironmentVariable('Path', $updatedPath, 'User')
    }
    if (-not (Test-PathEntry $env:Path $installRoot)) { $env:Path = $env:Path.TrimEnd(';') + ';' + $installRoot }
}
Write-Output "Installed: $target"
# The installed app (PWA) opens relay://web?port=N when it cannot reach the server; Windows hands the link to relay.exe, which starts a background server.
# wscript runs it without a console window; FriendlyAppName makes the browser ask to open "Relay" instead of naming the script host.
function Register-Protocol([string]$Key, [string]$Executable, [string]$Directory) {
    $launcher = Join-Path $Directory 'relay-url.vbs'
    $script = @(
        "' Relay: hands a relay:// link from the browser to relay.exe without opening a console window.",
        'If WScript.Arguments.Count < 1 Then WScript.Quit 0',
        'Dim link: link = WScript.Arguments(0)',
        'If LCase(Left(link, 8)) <> "relay://" Or InStr(link, """") > 0 Then WScript.Quit 0',
        ('CreateObject("WScript.Shell").Run """{0}"" open-url """ & link & """", 0, False' -f $Executable)
    )
    [IO.File]::WriteAllLines($launcher, $script)
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $command = if (Test-Path -LiteralPath $wscript) { '"{0}" //B //Nologo "{1}" "%1"' -f $wscript, $launcher } else { '"{0}" open-url "%1"' -f $Executable }
    foreach ($sub in @('', 'DefaultIcon', 'shell\open\command', 'Application')) {
        $path = if ($sub) { Join-Path $Key $sub } else { $Key }
        if (-not (Test-Path -LiteralPath $path)) { New-Item -Path $path -Force | Out-Null }
    }
    Set-ItemProperty -LiteralPath $Key -Name '(default)' -Value 'URL:Relay'
    Set-ItemProperty -LiteralPath $Key -Name 'URL Protocol' -Value ''
    Set-ItemProperty -LiteralPath (Join-Path $Key 'DefaultIcon') -Name '(default)' -Value ('"{0}",0' -f $Executable)
    Set-ItemProperty -LiteralPath (Join-Path $Key 'shell\open') -Name 'FriendlyAppName' -Value 'Relay'
    Set-ItemProperty -LiteralPath (Join-Path $Key 'shell\open\command') -Name '(default)' -Value $command
    Set-ItemProperty -LiteralPath (Join-Path $Key 'Application') -Name 'ApplicationName' -Value 'Relay'
    return $command
}
if (-not $NoProtocol) {
    try { Write-Output "Protocol registered: relay:// -> $(Register-Protocol $ProtocolKey $target $installRoot)" }
    catch { Write-Output "Protocol registration skipped: $($_.Exception.Message)" }
}
try {
    $hook = & $target install-hooks
    if ($LASTEXITCODE -eq 0) { Write-Output $hook }
    else { Write-Output 'Hook registration skipped. Run: relay install-hooks' }
} catch {
    Write-Output 'Hook registration skipped. Run: relay install-hooks'
}
# The skill goes to each agent's user skill folder as a real copy; -Force also refreshes a copy whose content changed.
try {
    $skillArguments = @('install-skills')
    if ($Force) { $skillArguments += '--force' }
    $skill = & $target @skillArguments
    if ($LASTEXITCODE -eq 0) { Write-Output $skill }
    else { Write-Output 'Skill installation skipped. Run: relay install-skills' }
} catch {
    Write-Output 'Skill installation skipped. Run: relay install-skills'
}
if ($Supervisor) { Save-Phase 'completed'; $lock.Dispose() }
if ($NoPath) { Write-Output 'PATH was not changed.' }
else { Write-Output 'Ready: relay --codex. Reopen other terminals if the command is not found.' }
