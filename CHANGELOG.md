# 변경 이력 (Changelog)

Relay의 버전은 [SemVer](https://semver.org/lang/ko/) (`MAJOR.MINOR.PATCH`)를 따릅니다. 모든 워크스페이스 패키지(`relay-session-continuity`, `@relay/core`, `@relay/server`, `@relay/desktop`)는 단일 버전으로 동기화됩니다.

## 1.8.0 (2026-12-03)

- 블루프린트 계층형 조립 개편: 메모·폴더 드래그·추가 시 `참고 컨텍스트` 강제 연결을 제거하고, **주제 박스**(가상 폴더)와 노드 위 직접 드롭·인스펙터 `상위 연결 변경/해제`로 폴더처럼 계층 재구성
- 계층형 ID 참조 트리 컴파일 기본화(`A / └ A-1 (id) / └ A-2 (id) /  └ A-2-1 (id)`): 전체 본문 대신 구조·지시사항·Relay ID를 봇에 전달해 에이전트가 `relay memo --find <ID>`로 찾아가며 파악하도록 개편(`--full`·`본문 포함` 모드 지원)

## 1.7.1 (2026-12-02)

- 백그라운드 `relay.exe`가 Orca CLI·Git·클립보드 등 하위 프로세스를 호출할 때 Windows Terminal 창이 `0x800700e8` 오류와 함께 깜빡이며 뜨던 문제 수정(`Bun.spawn`·`Bun.spawnSync`에 `windowsHide: true` 적용)

## 1.7.0 (2026-12-02)

- 독립 Dock 앱 **블루프린트(Relay Blueprint)** 추가: 노드 기반 메모·폴더·세션·지시문 조립, 다중 봇 어댑터(Orca·Webhook), 전용 봇 목록 화면, `relay blueprint` CLI 및 `relay-blueprint` 스킬(DB v12)
- 블루프린트 UX 고도화: 좌우 패널 드래그 리사이즈, 계층형 폴더·메모 트리 및 검색·드래그, 자유 중간 노드 체이닝·연결선 중간 삽입, 캔버스 노드 직접 인라인 편집
- 모노레포 버전 동기화·검증 스크립트(`version:bump`·`version:check`), 설치 파일 구버전 자동 정리, `AGENTS.md` 버전 관리 지침 추가

## 1.6.0 (2026-11-30)

- 메모 의미 검색 도입: 임베딩 벡터 색인·의미 카드, `relay embed` CLI 및 `relay-embedding` 스킬(DB v11), 하이브리드 검색 순위 보정
- 메모 멀티 탭, 본문 내 찾기, 목록 모두 접기·위치 찾기, 검색 화면 「뜻이 가까운 메모」 세로 경계 드래그 조절

## 1.5.0 (2026-11-25)

- 메모 지식 그래프 보기(Louvain 주제 묶음·미니맵·검색) 및 `relay graph` CLI·`relay-graph` 스킬 추가(DB v10)
- 메모 별도 창(팝아웃·Dock 우클릭 새 창) 지원

## 1.4.0 (2026-11-20)

- Gemini(Antigravity) 프로바이더 및 아이콘 추가

## 1.3.0 (2026-11-11)

- 일정 관리 앱 4종(Tasks·업무 칸반·캘린더·잔디) 및 활동 기록 API 추가(DB v9)
- 대한민국 법정 공휴일·대체공휴일·선거일 및 공공 특일 API 연동
- 메모 표 열 너비 자동 배분 및 줄간격 선택(110~400%, 기본 200%)

## 1.2.0 (2026-11-06)

- 브라우저 모드(일반 브라우저 원격 접속) 및 파일 탐색기 PC 파일 중계 지원

## 1.1.0 (2026-11-06)

- 메모 이미지 첨부(DB v8), GitHub Markdown 풀 렌더링, 탐색기 텍스트·마크다운 파일 드래그 및 붙여넣기
- `relay memo` CLI 및 `relay-memo` 스킬 추가, 설치형 앱의 동봉 `relay.exe` 빌드 시각 비교 갱신

## 1.0.0 (2026-11-05)

- Windows 설치형 Electron 앱·단독 CLI·원격 서버 정식 판(세션·메모·파일 탐색기·뷰어·계산기·오피스·펫·YouTube)
