# Windows 전환 시험 목록

메모 03의 기준은 651f812이고 개발 시작점은 b5076ee입니다. 각 행은 시험 정의이며 통과 여부는 실행 기록에서 별도로 관리합니다.

| ID | 담당 | 확인 방법 | 입력과 기대 결과 |
|---|---|---|---|
| I01 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | config:get — 마법사에서만 설정 조회 |
| I02 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | config:set-port — 점유 시 보존, 재기동 실패 시 전체 창 복원 |
| I03 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | integration:install — 훅·스킬 각각 성공과 오류 전달 |
| I04 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | outbox:flush — 원격만 실행, 완료 뒤 대기열 갱신 |
| I05 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | folder:open — 데이터·로그 외 입력 거절 |
| I06 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | config:save-mode — 저장과 재시작, storage 모드 보호 |
| I07 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | remote:test — 단계별 실패 표시, 기기 등록 중복 없음 |
| I08 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | relay:status — 조회·푸시와 구독 해제, 일반 창에 민감한 상태 미전달 |
| I09 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | relay:restart — 기존 서버와 자체 서버 각각 재연결 |
| I10 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | migrate:run — 미리 보기와 실행 분리, 시간 초과 시 중복 방지 |
| I11 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | config:set-desktop — 세 설정 부분 변경과 다른 키 보존 |
| I12 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | window:open-main — 현재 모드 표시 후 마법사 닫기 |
| I13 | preferences/runtime | 창별 정상·오류·중복·재탐색 IPC | device:default-name — 기본 장치 이름 확인 |
| I14 | bridge | 창별 정상·오류·중복·재탐색 IPC | window:glass — 지원 창에서만 투명 배경 |
| I15 | bridge | 창별 정상·오류·중복·재탐색 IPC | window:appearance — 테마·버튼 색 동기화 |
| I16 | bridge | 창별 정상·오류·중복·재탐색 IPC | desktop:startup — 조회·변경·로그인 재실행 |
| I17 | bridge | 창별 정상·오류·중복·재탐색 IPC | desktop:shell — 모드 전환·설정 열기·전체 창 상태 |
| I18 | bridge | 창별 정상·오류·중복·재탐색 IPC | desktop:reset-windows — 기본 크기로 복원 |
| I19 | bridge | 창별 정상·오류·중복·재탐색 IPC | desktop:notify — 본 창과 독바에서 중복 없는 알림 |
| I20 | bridge | 창별 정상·오류·중복·재탐색 IPC | desktop:open-inbox — 클릭한 항목으로 이동 |
| I21 | bridge | 창별 정상·오류·중복·재탐색 IPC | panel — 설정과 폴더 권한 교차 거부 |
| I22 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:ready — 등록과 새로고침 후 상태 복구 |
| I23 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:shape — 투명 영역 통과와 아이콘 클릭 |
| I24 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:activate — 열기·최소화·복원 |
| I25 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:menu — 대상별 메뉴와 닫기 |
| I26 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:open — 앵커 옆에 폴더 표시 |
| I27 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:arrange — 정렬 저장과 재시작 |
| I28 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:into — 앱과 핀을 그룹으로 이동 |
| I29 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:drop — 파일·폴더·URL과 삽입 위치 검증 |
| I30 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:menu-closed — 메뉴 강조 해제 |
| I31 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:windows — 활성·최소화·스택 상태 반영 |
| I32 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:items — 핀 아이콘·순서 재동기화 |
| I33 | dock | 창별 정상·오류·중복·재탐색 IPC | dock:edge — 자동 숨김 진입과 복귀 |
| P01 | panels | 설정·폴더 창 교차 입력 | 설정 ready — glass와 state 수신 |
| P02 | panels | 설정·폴더 창 교차 입력 | 설정 theme — 버튼 색 갱신 |
| P03 | panels | 설정·폴더 창 교차 입력 | 설정 set — 범위 밖 값 정제 |
| P04 | panels | 설정·폴더 창 교차 입력 | 설정 reset — 기본 설정 복귀 |
| P05 | panels | 설정·폴더 창 교차 입력 | 설정 mode — 양방향 전환 |
| P06 | panels | 설정·폴더 창 교차 입력 | 설정 pick — 파일·폴더 선택과 취소 |
| P07 | panels | 설정·폴더 창 교차 입력 | 설정 drop — 그룹으로 드롭 |
| P08 | panels | 설정·폴더 창 교차 입력 | 설정 group — 생성 후 편집 초점 |
| P09 | panels | 설정·폴더 창 교차 입력 | 설정 rename — 이름 검증과 저장 |
| P10 | panels | 설정·폴더 창 교차 입력 | 설정 remove — 원본 파일 보존 |
| P11 | panels | 설정·폴더 창 교차 입력 | 설정 put — 그룹 안팎 이동 |
| P12 | panels | 설정·폴더 창 교차 입력 | 설정 app — 앱 중복 방지 |
| P13 | panels | 설정·폴더 창 교차 입력 | 설정 ungroup — 하위 항목 복귀 |
| P14 | panels | 설정·폴더 창 교차 입력 | 설정 close — 설정 창만 닫기 |
| P15 | panels | 설정·폴더 창 교차 입력 | 폴더 ready — stack 수신, 오래된 icon 무시 |
| P16 | panels | 설정·폴더 창 교차 입력 | 폴더 fold — fold 애니메이션과 숨김 |
| P17 | panels | 설정·폴더 창 교차 입력 | 폴더 back — 상위 경로 복귀 |
| P18 | panels | 설정·폴더 창 교차 입력 | 폴더 rename — 현재 그룹에 반영 |
| P19 | panels | 설정·폴더 창 교차 입력 | 폴더 explore — 탐색기 열기 |
| P20 | panels | 설정·폴더 창 교차 입력 | 폴더 open — 앱·폴더·파일 분기 |
| P21 | panels | 설정·폴더 창 교차 입력 | 폴더 menu — 메뉴 중 포커스 유지 |
| A01 | windows | 별도 창 열기·재사용·닫기 | sessions — 세션 ID 선택 |
| A02 | windows | 별도 창 열기·재사용·닫기 | activity — 활동 화면 갱신 |
| A03 | windows | 별도 창 열기·재사용·닫기 | office — 화면 재표시 후 상호작용 |
| A04 | windows | 별도 창 열기·재사용·닫기 | notes — 다른 창에서 메모 선택·편집·동기화 |
| A05 | windows | 별도 창 열기·재사용·닫기 | blueprint — 선택·자료 추가·알림·드래그 |
| A06 | windows | 별도 창 열기·재사용·닫기 | chat — 스레드 선택·파일 첨부·응답 스트리밍 |
| A07 | windows | 별도 창 열기·재사용·닫기 | tasks — 대상 작업 열기 |
| A08 | windows | 별도 창 열기·재사용·닫기 | board — 프로젝트·묶음 선택과 카드 이동 |
| A09 | windows | 별도 창 열기·재사용·닫기 | calendar — 일정 선택과 드래그 |
| A10 | windows | 별도 창 열기·재사용·닫기 | files — 경로·선택 항목·파일 삭제 전파 |
| A11 | windows | 별도 창 열기·재사용·닫기 | viewer — 인접 파일 탐색·미저장 취소 |
| A12 | windows | 별도 창 열기·재사용·닫기 | calculator — 기록과 미전송 복구 |
| A13 | windows | 별도 창 열기·재사용·닫기 | settings — 지정 섹션과 시스템 설정 동기화 |
| E01 | dock | desktop/test 동일 시나리오 비교 | dock L99 독바 분리 모드로 켜면 독바만 뜨고, 아이콘으로 앱 창을 열고 줄이고 되살리고 닫는다 |
| E02 | dock | desktop/test 동일 시나리오 비교 | dock L163 독바는 막대만 포인터를 받고 나머지 자리는 뒤 창으로 넘긴다 |
| E03 | dock | desktop/test 동일 시나리오 비교 | dock L216 독바와 통합 화면을 여러 번 오가도 하나만 남고, 트레이로 내려가지 않게 해 두어도 앱이 끝나지 않는다 |
| E04 | dock | desktop/test 동일 시나리오 비교 | dock L238 설정에서 독바를 바꾸고 통합 화면으로 되돌린다 |
| E05 | dock | desktop/test 동일 시나리오 비교 | dock L273 트레이의 「독바 설정」에서 자리·보이기·모양을 바꾸면 독바가 바로 따라간다 |
| E06 | dock | desktop/test 동일 시나리오 비교 | dock L338 독바에 바로 가기와 폴더를 올리고, 폴더를 펼쳐 보고, 담고, 빼도 다시 켤 때까지 남는다 |
| E07 | dock | desktop/test 동일 시나리오 비교 | dock L436 독바를 모르는 옛 서버면 통합 화면에 남고 까닭을 알린다 |
| E08 | dock | desktop/test 동일 시나리오 비교 | dock L453 저장하지 않은 변경이 있어 본 창을 닫지 않기로 하면 독바를 거두고 통합 화면에 남는다 |
| E09 | dock | desktop/test 동일 시나리오 비교 | dock L476 독바를 다른 모니터로 옮기고, 그 모니터를 뽑으면 주 모니터로 돌아왔다가 다시 꽂으면 옮겨 간다 |
| E10 | dock | desktop/test 동일 시나리오 비교 | dock L511 독바 화면이 죽거나 서버가 꺼져도 스스로 돌아오고, 거듭 죽으면 통합 화면으로 연다 |
| E11 | dock | desktop/test 동일 시나리오 비교 | dock L542 독바 분리 모드에서 봇이 일을 마치면 알리고, 알림을 누르면 블루프린트 창이 그 답을 연다 |
| E12 | dock | desktop/test 동일 시나리오 비교 | dock L554 저장하지 않은 변경 때문에 앱을 끝내지 않으면 독바가 다시 뜬다 |
| E13 | windows | desktop/test 동일 시나리오 비교 | popout L55 채팅은 앱 창으로 뜨고, 그 창에서 연 메모도 앱 창으로 떠 채팅 창을 닫아도 남는다 |
| E14 | windows | desktop/test 동일 시나리오 비교 | popout L108 앱 창은 저마다 다른 프로세스에서 돌고, 제 아이콘을 달고, 닫은 자리에 다시 뜬다 |
| E15 | windows | desktop/test 동일 시나리오 비교 | popout L144 앱 창에서 메모를 열면 메모 앱 창이 그 메모를 띄우고, 이미 떠 있으면 다시 불러오지 않고 되살려 그 메모를 고른다 |
| E16 | windows | desktop/test 동일 시나리오 비교 | popout L174 저장하지 않은 변경이 있는 창은 닫을지 묻고, 취소하면 남는다 |
| E17 | windows | desktop/test 동일 시나리오 비교 | popout L197 앱이 만들어질 때 없던 앱도 브라우저가 아니라 앱 창으로 띄운다 |
| E18 | lifecycle | desktop/test 동일 시나리오 비교 | startup L40 봇 설정에서 PC를 켤 때 Relay가 켜지게 하고, 그 값이 앱 설정에 남는다 |
| E19 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L48 첫 실행 → 로컬 저장 → Relay 화면, 본 화면에는 설정 토큰 IPC가 없다 |
| E20 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L77 잘못된 원격 주소·연결 실패는 저장하지 않고 설정 화면에 표시한다 |
| E21 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L89 다른 프로그램이 쓰는 포트로 바꾸면 기존 서버와 설정을 유지한다 |
| E22 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L110 원격 서버가 응답하지 않아도 로컬 화면 서버는 시작한다 |
| E23 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L124 첫 실행의 포트 충돌을 설정 화면에서 복구한다 |
| E24 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L147 원격 연결·기기 등록 → 이전 미리 보기 → 화면에서 서버 세션과 파일 확인 |
| E25 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L199 메뉴바가 제목 표시줄을 대신하고 창 조작·테마·바탕화면 색을 유지한다 |
| E26 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L267 메모를 별도 앱 창으로 띄우고, 다시 누르면 그 창을 앞으로 가져오며, 그 창의 바깥 링크는 기본 브라우저로 연다 |
| E27 | preferences/runtime | desktop/test 동일 시나리오 비교 | wizard L378 로컬 서버가 외부에서 종료되거나 창이 빈 오류 페이지에 멈춰도 다시 열면 자동으로 서버를 살리고 화면을 복구한다 |
| X01 | lifecycle | 격리 Windows 통합 시험 | 새 CLI 보존, 동일 해시, 중단 저널 복구, 시험 중 OS 미등록 |
| X02 | lifecycle | 격리 Windows 통합 시험 | 두 앱 직접 실행 경쟁, 트레이 숨김, 로그인 중복 방지, 잠금 보유자 비정상 종료 |
| X03 | lifecycle | 격리 Windows 통합 시험 | 독립 서버 재사용과 keepServerRunning, 앱 소유 서버만 종료 |
| X04 | lifecycle | 격리 Windows 통합 시험 | 재기동 중 포트 탈취·잘못된 응답·서버 지연·기존 창 재연결 |
| X05 | lifecycle | 격리 Windows 통합 시험 | 임의 외부 주소·잘못된 포트·iframe·다른 창·재탐색 후 이전 세대 요청 차단 |
| X06 | lifecycle | 격리 Windows 통합 시험 | 모든 메뉴 항목의 활성 상태와 단축 동작, 로그 순환·민감값 미노출 |
| X07 | lifecycle | 격리 Windows 통합 시험 | 네 방향 독바와 혼합 DPI·절전 복귀·전체 화면·키보드 접근 |
| X08 | lifecycle | 격리 Windows 통합 시험 | 설정 상한, 핀 재정렬, 바로가기 복제와 삭제, 폴더 탐색·지연 아이콘 |
| X09 | lifecycle | 격리 Windows 통합 시험 | 프로필 이전 재시도·중복 방지·미전송 4종 보존·인증 복구 |
| X10 | lifecycle | 격리 Windows 통합 시험 | 전환 단계별 프로세스 중단·재개, 최신 변경을 남긴 역방향 복귀 |
| X11 | lifecycle | 격리 Windows 통합 시험 | 신규 설치·기존 설치 공존·양방향 제거·실패 복구·버전과 해시 확인 |
| X12 | lifecycle | 격리 Windows 통합 시험 | 웹·구 Electron·신규 앱의 교차 버전, 브라우저 전용 동작과 PWA 복구 |
| X13 | lifecycle | 격리 Windows 통합 시험 | 알림 수신·클릭·닫기, 앱 간 쪽지와 메모 갱신, 파일 삭제 방송 수신 |
| X14 | lifecycle | 격리 Windows 통합 시험 | 실제 Windows 렌더러 PID 3개, 개별 창 중단 시 나머지 입력과 데이터 공유 확인 |
| X15 | lifecycle | 격리 Windows 통합 시험 | 기존 Electron의 앱별 동작과 새 앱의 화면·키보드·접근성 및 오류 안내 대조 |
| X16 | lifecycle | 격리 Windows 통합 시험 | 진행 중 에이전트 답변이 있으면 교체 보류, 종료 후 중복 실행 없이 재개 |
| D01 | preferences | 양방향 전환 후 원본·대상 대조 | 채팅 글·첨부·@경로 입력 직후 400ms 전에 전환해도 마지막 초안이 남고 자동 전송되지 않는다 |
| D02 | preferences | 양방향 전환 후 원본·대상 대조 | 채팅 초안 30일 경계, 60개 초과, 양쪽 수정과 삭제 충돌에서 원본을 보존하고 제외 사유를 남긴다 |
| D03 | preferences | 양방향 전환 후 원본·대상 대조 | 메모 저장 응답이 늦은 사이 최신 수정과 삭제가 들어와도 과거 응답이 새 변경을 지우지 않는다 |
| D04 | preferences | 양방향 전환 후 원본·대상 대조 | 동일한 ID의 tasks 성공·events 실패를 구분해 실패분만 확인한다 |
| D05 | preferences | 양방향 전환 후 원본·대상 대조 | 블루프린트 저장 거절 후 대기열이 비어도 거절 세대를 확인할 때까지 전환을 막는다 |
| D06 | preferences | 양방향 전환 후 원본·대상 대조 | 계산기 add→clear→add와 408·429 응답을 조합해 순서와 서버 결과를 검증한다 |
| D07 | preferences | 양방향 전환 후 원본·대상 대조 | 미전송 4종에 400·401·408·429·500·응답 유실을 각각 적용한다. 거절·재시도·전송 완료를 구분한다 |
| D08 | preferences | 양방향 전환 후 원본·대상 대조 | 파싱 실패·저장 용량 부족·IndexedDB 열기 실패에서 빈 자료로 덮어쓰지 않는다 |
| D09 | preferences | 양방향 전환 후 원본·대상 대조 | 긴 한글 본문과 종료 시 keepalive 미전송, 다른 창의 pagehide 인계를 실제 서버 재조회로 대조한다 |
| D10 | preferences | 양방향 전환 후 원본·대상 대조 | 이전 형식 메모와 백업이 동시에 있어도 삭제된 내용이 복원되거나 이중 등록되지 않는다 |
| D11 | preferences | 양방향 전환 후 원본·대상 대조 | 구 Blob과 새 형식 배경 모두 이름·ID·선택값을 복원하고 부팅 직후 캐시와 실제 설정을 대조한다 |
| D12 | preferences | 양방향 전환 후 원본·대상 대조 | 포트 변경 전후 origin과 계정 교체를 구분하고 미전송 자료·인증정보를 다른 사용자에게 적용하지 않는다 |
| D13 | preferences | 양방향 전환 후 원본·대상 대조 | 설정 허용 목록을 왕복 이전해 앱별 보기, 분할, 건물별 좌석, 글꼴, 최근 자료 참조를 비교한다 |
| D14 | preferences | 양방향 전환 후 원본·대상 대조 | 입력 중단 요청 후 응답하지 않은 창과 외부 편집이 있으면 최신본 확인 전까지 자동 전환을 멈춘다 |
| R01 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 깨진 JSON·범위 초과·필수 원격 설정 누락에서 기본값과 거부를 구별하고 원본을 덮지 않는다 |
| R02 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 포트 1023·1024와 Windows 예약 포트에서 일반 시작과 프로토콜 시작을 대조한다 |
| R03 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | PID만 있고 스키마가 다른 응답, 구버전, 타 프로그램, 동일 포트 다른 데이터 경로에서 소유권을 획득하지 않는다 |
| R04 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 앱 reload와 비정상 종료 후 외부 교체본 인수를 나눠 종료 권한을 확인한다 |
| R05 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 브라우저 복구·3초 재시도·업데이트가 겹칠 때 서버 하나만 기동한다 |
| R06 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 외부 소유 서버의 포트 변경을 자동 실행하지 않는다. 후보 일부 창만 실패해도 이전 권한과 주소를 복구한다 |
| R07 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | storage 표식 누락·PC 데이터 서비스 누락·일반과 채팅 대상 혼합에서 기존 저장소로 무단 회귀하지 않는다 |
| R08 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 최신 config.json에 다른 작업이 저장한 변경을 유지하고 파일 잠금 재시도 실패를 사용자에게 알린다 |
| R09 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 원격 연결 검사 도중 입력을 바꾼 뒤 도착한 이전 성공을 폐기하고 등록 결과를 확인한다 |
| R10 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 모드 저장 후 업로드만 실패해도 완료 처리하지 않는다. 앱 교체 단독 경로에서 migrate 호출은 0회다 |
| R11 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 모의 이전에서 1,001개 이상 세션의 부모 관계, 부분 실패와 재시도 시 중복 여부를 대조한다 |
| R12 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | outbox·outbox-local에 인증 대상 불일치, 잠금, 실패 파일을 넣고 sent=0과 완료를 구별한다 |
| R13 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 실행·승인·결과 전송·예약 대기에서 재연결 후 실행 ID, 승인 응답, 예약 실행과 메시지 수가 중복되지 않는다 |
| R14 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | CLI 교체의 staging·switching·verifying·registering·rollback 단계마다 중단한 뒤 별도 복구 결과를 확인한다 |
| R15 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 앱 설치 waiting·installing·verifying 단계와 사용자 전환 저널이 겹쳐도 양쪽 작업이 동시에 교체하지 않는다 |
| R16 | runtime | 중단·재시작 후 프로세스와 저장값 대조 | 복귀 후 최신 CLI와 기존 앱, 기존 웹과 신규 앱 조합에서 기능 협상과 복귀 안내를 확인한다 |
| W01 | windows | Windows 창·화면·입력 관찰 | command는 통합 화면에서 세션 선택·정보 갱신·명령 복사를 지원하고 독립 창 버튼은 보이지 않는다 |
| W02 | windows | Windows 창·화면·입력 관찰 | youtube는 통합 화면에서 탐색·최근 기록·iframe 초점·외부 열기를 지원하고 프레임은 관리 권한을 얻지 못한다 |
| W03 | windows | Windows 창·화면·입력 관찰 | 동일 대상 열기 두 건 중 하나만 실패해도 다른 요청이 취소되지 않는다. 만료·중복·방송을 대조한다 |
| W04 | windows | Windows 창·화면·입력 관찰 | 중복 window 쿼리·다른 origin·대문자와 미래 앱의 유효 ID를 구분한다 |
| W05 | windows | Windows 창·화면·입력 관찰 | 저장 위치·힌트·중앙 복원 순서, 음수 좌표, 제목 표시줄 경계, 최대화 직후 종료를 확인한다 |
| W06 | windows | Windows 창·화면·입력 관찰 | 네이티브 제목 표시줄 대체 시 PWA 초기화와 충돌 없이 OS 버튼과 웹 버튼이 모두 작동한다 |
| W07 | windows | Windows 창·화면·입력 관찰 | 새 빌드 도착 시 입력·업로드·보류·미저장 뷰어를 보호하고 한 빌드당 불필요한 반복 갱신을 막는다 |
| W08 | windows | Windows 창·화면·입력 관찰 | 독바 10초·기동 30초·본 창 종료 대기 10초 경계에서 늦은 ready와 종료 취소를 대조한다 |
| W09 | windows | Windows 창·화면·입력 관찰 | 독바 초기화에서 모니터 선택을 유지하고 숨김 앱·그룹·신규 앱의 순서가 보존된다 |
| W10 | windows | Windows 창·화면·입력 관찰 | 07의 좌표 예제를 Tauri와 비교하고 작업표시줄을 지나갈 때 호출 전후의 포인터 허용 범위를 확인한다 |
| W11 | windows | Windows 창·화면·입력 관찰 | 확대율 0.49·0.5·3·3.01과 3개 사각형, 빈 영역, 배율 전환 직후를 시험한다 |
| W12 | windows | Windows 창·화면·입력 관찰 | 그룹 해제 결과가 최상위 41개이면 저장을 보류하고 기존 핀과 복사본을 전부 보존한다 |
| W13 | windows | Windows 창·화면·입력 관찰 | 드롭 경계 30/31개 파일, 10/11개 링크, 같은 경로의 다른 그룹, 폴더 바로가기를 검증한다 |
| W14 | windows | Windows 창·화면·입력 관찰 | 목록 교체 실패와 디스크 부족에서 사용자 원본과 관리 복사본이 남고 화면이 마지막 정상 목록으로 돌아온다 |
| W15 | windows | Windows 창·화면·입력 관찰 | 폴더 300/301건, 빠른 재열기, 늦은 아이콘과 잘못된 turn의 열기 요청, 메뉴 중 blur를 대조한다 |
| W16 | windows | Windows 창·화면·입력 관찰 | 두 감시자가 겹치거나 전환 공백에 완료된 결과를 하나의 OS 알림과 정확한 수신함으로 연결한다 |
