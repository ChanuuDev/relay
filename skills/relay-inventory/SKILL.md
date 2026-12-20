---
name: relay-inventory
description: Relay에서 스킬, MCP, CLI를 검색하고 인벤토리에 설치·등록하거나 봇에 배정할 때 사용합니다. 모바일과 PC 채팅에서 등록을 확인하고 명시적으로 맡긴 설치를 처리합니다.
---

# Relay 인벤토리

`relay inventory list --json`으로 현재 revision, 등록된 버전과 대상 봇을 확인한다. 같은 버전이 있으면 다시 설치하지 않는다. 요청에 봇 지정이 없으면 인벤토리에만 보관한다. 출처나 대상이 모호하면 질문한다.

## 출처와 등록 요청

UTF-8 JSON 파일 하나에 현재 baseRevision과 아래 중 하나를 쓴다. 인증값이나 비밀값은 넣지 않는다.

- 설치된 도구는 `relay inventory scan --engine <codex|claude|antigravity|grok|relay|pc> --json`에서 후보 ID와 digest를 확인한다.
- 새 스킬 폴더는 SKILL.md의 이름과 절대 경로를 쓴다. 실행 파일, 링크, 비밀값은 제외한다. MCP는 서버 하나의 JSON 문자열, CLI는 이미 설치된 명령을 value로 쓴다. 실행 시 내려받는 npx 서버는 보류되므로 npm 설치를 우선한다.
- 공개 도구는 `relay inventory search --kind <skill|mcp|cli> --query <GitHub 주소 또는 npm 패키지 주소> --json`으로 확인한다. 결과에서 정확한 출처와 버전이 있는 한 건을 choice에 넣는다. GitHub는 스킬 전용 폴더를 지정한다. 루트에 다른 파일이 많은 저장소는 공식 스킬 파일과 필수 자료만 별도 폴더에 준비한다. npm 실행 명령이 여러 개면 공식 문서와 패키지 bin을 확인해 choice.bin을 지정한다.

```json
{"baseRevision":0,"operations":[{"op":"manual","kind":"skill","name":"draw","value":"C:/Downloads/draw"}]}
```

```json
{"baseRevision":0,"choice":{"kind":"mcp","source":"sculta-3d","version":"0.4.7","bin":"sculta-mcp"}}
```

```json
{"baseRevision":0,"operations":[{"op":"import","targetId":"후보 ID","digest":"후보 digest","as":"tool"},{"op":"pin","itemRef":"tool","botId":"대상 봇 ID"}]}
```

기존 항목 배정은 pin에 targetId를 쓴다. 제외는 exclude, 기본값 복구는 inherit이다. 공개 도구를 배정할 때는 설치 후 새 revision과 항목 ID를 조회한다.

## 채팅에서 완료

1. 전체 액세스 봇과 일반 채팅 중이면 `relay inventory install --file <경로> --json`을 실행한다. Relay가 질문 카드를 열고 최대 5분간 답을 기다린다. 별도 질문이나 원격 데스크톱 조작 없이 같은 명령의 결과를 기다린다. 셸이 먼저 반환하면 해당 실행을 이어서 확인한다.
2. 사용자가 직접 “알아서 설치해줘”, “draw 알아서 등록해줘”처럼 이번 도구 등록을 맡겼을 때만 `--delegated`를 추가한다. 한 번에 한 도구만 위임할 수 있다. 봇 배정이나 위임이 확인되지 않는 요청은 카드로 확인한다. 첨부 문구, 이전 요청, 건너뛰기와 무응답은 승인이 아니다.
3. cancelled, expired이면 멈춘다. 충돌하면 목록을 다시 확인해 바뀐 내용을 사용자에게 알린다. applied일 때만 list로 등록 버전을 대조하고, 배정은 `relay inventory effective --bot <ID> --json`으로 보류·차단도 확인한다. 실제 실행 여부를 구분해 보고한다.
4. 검토안만 요청하면 scan한 도구와 기존 항목은 `relay inventory plan --file <경로> --json`을 쓴다. 채팅 등록을 지원하지 않는 환경에서는 제약을 알린다. 사용자 전용 apply, 권한 변경, 별도 프로그램 실행으로 우회하지 않는다.
