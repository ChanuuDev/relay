# 수동 확인용: relay-memo 스킬의 PowerShell 예시를 개발 서버(7791)에 그대로 실행한다(커밋하지 않음).
param([string]$DataDir, [string]$Api = 'http://127.0.0.1:7791')
$ErrorActionPreference = 'Stop'
$relay = { node_modules/.bin/bun run src/index.ts @args --data-dir $DataDir }

# 고치기: 읽은 item에서 본문만 바꾸고 updatedAt을 지금으로
$found = & $relay memo --find a1111111-0000-4000-8000-000000000001 --json | ConvertFrom-Json
$item = $found.item
$item.body += "- PowerShell에서 더한 줄`n"
$item.updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
# 새 메모: 같은 폴더에
$now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$new = [ordered]@{ id = [guid]::NewGuid().ToString(); kind = 'note'; parentId = $item.parentId; title = 'PowerShell 메모'; body = "## 요약`n`n- 한글 본문"; position = $null; createdAt = $now; updatedAt = $now }
$json = @{ upserts = @($item, $new); deletes = @() } | ConvertTo-Json -Depth 5 -Compress
$result = Invoke-RestMethod -Method Post -Uri "$Api/api/v1/notes" -Headers @{ Origin = $Api } -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json))
"revision: $($result.revision)"
$check = & $relay memo --find $new.id --json | ConvertFrom-Json
"new title ok: $($check.item.title -eq 'PowerShell 메모')"
$again = & $relay memo --find a1111111-0000-4000-8000-000000000001 --json | ConvertFrom-Json
"edited ok: $($again.item.body.EndsWith("- PowerShell에서 더한 줄`n"))"
