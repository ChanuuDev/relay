import type { LauncherId } from "../src/web/lib/app-config";

/* 기능 대응표: 데스크톱에서 할 수 있는 일마다 모바일에서 하는 길과, 그 길을 실제로 눌러 보는 시험을 적는다(설계 2.1절).
   tests/mobile-parity.test.ts가 코드에서 앱의 동작과 메뉴 항목을 모두 뽑아 이 표와 견준다. 새 동작이나 메뉴를 만들고 여기에 적지 않으면 검증이 멈춘다.

   call  그 일을 하는 스토어의 동작. 모바일도 같은 동작을 부르며 따로 만든 사본이 없다.
   menu  `구성요소:항목`. 우클릭 메뉴의 항목.
   proof 시험 ID(모바일 시험의 제목 앞머리) → 그 시험에 실제로 있는 글. */

export type Parity = {
  id: string; name: string; desktop: string; mobile: string;
  /** 미리 있어야 하는 것: 입력과 권한 */
  needs: string;
  /** 끝난 모습과 안 될 때 */
  ends: string;
  call?: string[]; menu?: string[]; proof: Record<string, string>;
};

export const PARITY: Record<LauncherId | "shell", Parity[]> = {
  shell: [
    { id: "shell.open", name: "앱 열기", desktop: "독의 아이콘", mobile: "홈 바로가기와 왼쪽 패널 하단의 전체 앱", needs: "없음", ends: "보던 앱은 자리와 적던 글이 남는다", call: ["useDesktop.open", "useDesktop.focus"], menu: ["dock:open"], proof: { home: "바로가기 편집", shell: "전체 앱", keep: "읽던 자리" } },
    { id: "shell.back", name: "앞서 보던 것으로", desktop: "창 고르기·브라우저 뒤로", mobile: "뒤로 가기: 확인창 → 패널 → 앞 항목 → 앞 앱", needs: "없음", ends: "지워진 항목이면 그 앱의 목록이 보인다", call: ["useUI.syncLocation"], proof: { back: "사라진 항목으로 돌아가면", panels: "Escape" } },
    { id: "shell.menu", name: "우클릭 메뉴", desktop: "마우스 오른쪽 단추", mobile: "길게 누르기(0.56초)와 「더 보기」", needs: "없음", ends: "같은 항목이 나오고, 손을 떼도 그 줄이 눌리지 않는다", proof: { hold: "touchEnd", "menus notes-window": "toEqual", "menus files-window": "toEqual", "menus blueprint-canvas": "toEqual" } },
    { id: "shell.about", name: "Relay 정보", desktop: "메뉴 막대의 Relay 메뉴", mobile: "설정의 「연결과 저장소」", needs: "없음", ends: "버전과 연결 상태가 보인다", menu: ["menu-bar:about"], proof: { settings: "RELAY v" } },
    { id: "shell.settings", name: "설정 열기", desktop: "메뉴 막대·독", mobile: "홈 오른쪽 위나 왼쪽 패널 하단의 「설정」", needs: "없음", ends: "설정 화면", menu: ["menu-bar:settings"], proof: { shell: "설정" } },
    { id: "shell.recent", name: "최근 작업과 연결 자료", desktop: "각 앱 목록에서 원본 열기", mobile: "홈의 이어서 하기와 검색", needs: "열어 본 원본", ends: "원본을 열 때만 방문 기록을 갱신한다", proof: { carousel: "연결 1", "carousel-motion": "다음 작업", resume: "12 / 12", "home-chat": "대화 이어가기" } },
    { id: "shell.palette", name: "두 테마의 색상", desktop: "모양 설정", mobile: "설정의 주색과 강조색", needs: "없음", ends: "버튼은 흰 글자, 링크는 테마별 주색을 쓴다", proof: { palette: "backgroundColor" } },
    { id: "shell.brand", name: "Relay 로고", desktop: "메뉴 막대의 Relay 표시", mobile: "홈 제목의 B4 Azure 로고", needs: "없음", ends: "좁으면 워드마크로 바뀌고 검색·새로 만들기과 겹치지 않는다. 화면 읽기 도구는 Relay로 한 번만 읽는다", proof: { brand: "b4-horizontal" } },
    { id: "shell.install", name: "앱으로 설치", desktop: "메뉴 막대", mobile: "설정의 「앱 설치 및 표시」", needs: "설치할 수 있는 브라우저. 안 되면 손으로 하는 길을 안내한다", ends: "취소해도 하던 일로 돌아간다. 설치했으면 실행 상태를 보인다", call: ["useInstall.install"], menu: ["menu-bar:install"], proof: { install: "설치" } },
    { id: "shell.view", name: "보기 방식", desktop: "설정의 「보기 방식」", mobile: "설정의 「앱 설치 및 표시」", needs: "없음", ends: "데스크톱의 창 배치는 바뀌지 않는다", call: ["useViewMode.setMode"], proof: { mode: "settings-view", turn: "screenOrientation" } },
    { id: "shell.full", name: "전체화면", desktop: "브라우저의 F11", mobile: "설정과 블루프린트의 「전체화면 보기」", needs: "전체화면을 여는 브라우저", ends: "못 켜면 까닭을 알린다", proof: { fullscreen: "전체화면" } },
    { id: "shell.resume", name: "새 버전과 끊긴 연결", desktop: "스스로 새로 고침", mobile: "같다. 보내는 중이거나 쓰다 만 글이 있으면 기다린다", needs: "없음", ends: "쓰던 글과 첨부가 남는다. 서버가 꺼져도 화면은 열린다", proof: { resume: "서버가 꺼져도", lost: "setOffline" } },
    { id: "shell.fit", name: "좁은 화면과 큰 글자", desktop: "창 크기, 설정의 「글자 크기」", mobile: "320·360·390·430px, 가로 회전, 글자 12~18px", needs: "없음", ends: "가로로 넘치는 화면과 패널이 없다", proof: { widths: "measure", large: "18", turn: "screenOrientation" } },
    { id: "shell.keyboard", name: "화면 키보드", desktop: "쓰지 않음", mobile: "입력창과 보내기가 키보드 위로 올라온다", needs: "화면 키보드가 있는 기기", ends: "긴 글은 입력창 안에서 구르고 마지막 줄이 보인다", proof: { keyboard: "data-keyboard" } },
    { id: "shell.solid", name: "투명도 줄이기와 느린 기기", desktop: "운영체제 설정", mobile: "운영체제 설정이나 설정의 「투명도 줄이기」", needs: "없음", ends: "흐림 없이 불투명한 면으로 바뀐다", proof: { solid: "prefers-reduced-transparency", slow: "setCPUThrottlingRate" } },
    { id: "shell.absent", name: "빈 자료와 지워진 참조", desktop: "빈 화면 안내, 「찾을 수 없는 …」", mobile: "같다", needs: "없음", ends: "다음에 할 일을 보이고, 남은 첨부는 그대로 열린다", proof: { empty: "만들기", gone: "찾을 수 없는 메모" } },
  ],

  chat: [
    { id: "chat.new", name: "새 채팅", desktop: "봇 줄의 「새 채팅」", mobile: "탭 오른쪽 「새 대화」에서 스페이스나 봇을 고르거나 목록에서 바로 연다", needs: "스페이스 또는 봇", ends: "첫 말을 보내면 대화가 저장된다", call: ["useChat.draft"], proof: { chat: "Relay와 새 채팅", "chat-new": "모바일 작업에서 무엇을 할까요?", "chat-single": "새 대화 닫기" } },
    { id: "chat.open", name: "대화 고르기·검색·봇 접기", desktop: "왼쪽 목록", mobile: "왼쪽 패널의 최근 대화·스페이스·봇 목록 탭과 검색", needs: "없음", ends: "찾는 대화가 없으면 그렇게 알린다", call: ["useChat.select", "useChat.toggle", "useChat.loadTargets"], proof: { chat: "대화 검색", "chat-new": "스페이스 검색", "chat-status": "생각 중...", keep: "읽던 자리" } },
    { id: "chat.send", name: "말 보내기와 답하는 중에 더하기", desktop: "Enter", mobile: "보내기 단추(자판의 줄바꿈은 줄을 바꾼다)", needs: "보낼 말이나 첨부", ends: "실패하면 쓰던 글이 남는다", call: ["useChat.send", "useChat.failed", "useComposer.settle"], proof: { chat: "보낼 말", "composer-tone": "보낼 말", "chat-work": "말 더하기", "chat-queue": "대기열에 보내기", "chat-steer": "말 더하기" } },
    { id: "chat.stop", name: "멈추기와 다시 보내기", desktop: "입력창의 ■, 오류 줄", mobile: "같은 단추", needs: "답하는 중", ends: "멈춘 답은 차분한 줄로 남고 다시 보낼 수 있다", call: ["useChat.stop", "useChat.retry"], proof: { "chat-work": "답 멈추기", "chat-route": "다시 보내기" } },
    { id: "chat.format", name: "서식과 줄바꿈", desktop: "`코드`·-·1.·>를 치면 바로 보인다", mobile: "같다. 「도구 더 보기」에 서식 단추가 있다", needs: "없음", ends: "보낸 글은 Markdown 원문이다", proof: { chat: ".cf-code" } },
    { id: "chat.command", name: "명령·스킬·MCP·파일 넣기", desktop: "/ 와 @", mobile: "/ 와 @, 입력창의 단추", needs: "봇의 작업 폴더", ends: "꺼진 MCP 서버는 켜고 쓴다", call: ["useChatCommands.load", "useChatCommands.enable", "useComposer.toggle"], proof: { "chat-text": "/goal", "chat-mcp": "켜고 쓰기" } },
    { id: "chat.memo", name: "답변의 메모 링크", desktop: "제목 클릭 또는 Enter", mobile: "제목 탭", needs: "접근 가능한 메모나 폴더", ends: "원본을 열고 채팅으로 돌아가면 초안이 남는다", proof: { "reply-links": "답장 초안", "reply-keyboard": "입력한 말" } },
    { id: "chat.pinch", name: "이미지 확대", desktop: "뷰어 확대 도구", mobile: "사진 안에서 두 손가락으로 확대", needs: "열 수 있는 사진", ends: "사진만 커지고 화면 배율이 유지된다", proof: { "chat-pinch": "zoom(page", "viewer-pinch": "zoom(page" } },
    { id: "chat.attach", name: "파일·메모·태스크 첨부", desktop: "＋, 끌어 놓기, 붙여넣기", mobile: "＋와 「도구 더 보기」", needs: "없음", ends: "올리는 중과 실패가 칩에 보이고 하나씩 뺄 수 있다", call: ["useChat.upload", "useComposer.add", "useComposer.upload"], proof: { "chat-work": "메모 찾기", "chat-text": "빼기" } },
    { id: "chat.image", name: "그림 크게 보기와 다운로드", desktop: "그림을 누르면 크게 보고, 오른쪽 클릭 팝오버로 다운로드한다", mobile: "그림을 눌러 크게 보고, 상세화면의 다운로드 단추로 저장한다", needs: "없음", ends: "닫기·뒤로 가기로 닫고, 다운로드로 기기에 저장한다", call: ["useLightbox.show", "useLightbox.close", "useImageMenu.open", "useImageMenu.close"], proof: { "chat-text": "다운로드" } },
    { id: "chat.copy", name: "답 복사", desktop: "답의 복사 단추", mobile: "같은 단추", needs: "없음", ends: "Markdown 원문이 복사된다", proof: { "chat-text": "답 복사" } },
    { id: "chat.pin", name: "말 고정", desktop: "말 옆의 핀", mobile: "같은 단추와 오른쪽의 「고정한 말」", needs: "답이 끝난 대화", ends: "에이전트를 바꿀 때 먼저 담긴다", call: ["useChat.pin"], proof: { chat: "고정한 말", "chat-scope": "고정 풀기" } },
    { id: "chat.model", name: "모델과 생각 강도", desktop: "입력창 아래", mobile: "모델은 입력창, 강도는 「도구 더 보기」", needs: "그 에이전트가 주는 목록", ends: "다음 말부터 쓴다", call: ["useChat.setModel", "useChat.setEffort", "useNativeBots.loadModels"], proof: { "chat-route": "도구 더 보기" } },
    { id: "chat.agent", name: "에이전트 바꾸기와 넘길 내용", desktop: "입력창의 에이전트 단추", mobile: "아래에서 올라오는 시트", needs: "설치된 에이전트 둘 이상", ends: "보내기 전에 넘길 글을 보이고, 취소하면 쓰던 글이 남는다", call: ["useRoute.choose", "useRoute.reset", "useRoute.start", "useRoute.retry", "useRoute.setScope", "useRoute.confirm", "useRoute.cancel", "useChat.preview", "useChat.submit"], proof: { "chat-route": "이어서 맡길까요", "chat-scope": "넘기지 않음" } },
    { id: "chat.space", name: "스페이스 만들기·설정·지우기", desktop: "왼쪽 목록의 「새 스페이스」와 스페이스 줄의 설정", mobile: "왼쪽 패널의 「스페이스」 탭과 화면을 채우는 같은 창", needs: "채팅을 PostgreSQL에 둔 PC", ends: "지우면 안의 대화는 미분류로 돌아가고 한 번 묻는다", call: ["useSpaces.create", "useSpaces.update", "useSpaces.remove", "useSpaces.show", "useSpaces.refresh"], proof: { "chat-space": "새 스페이스" } },
    { id: "chat.space-bot", name: "봇 배치와 질문마다 봇 고르기", desktop: "입력창의 봇 단추와 그 목록의 「봇 배치」", mobile: "아래에서 올라오는 시트와 오른쪽의 「봇 배치」", needs: "배치한 봇 하나", ends: "고르기만 해서는 보내지 않고, 다른 봇에게 넘길 때는 넘길 글을 먼저 보인다", call: ["useChat.openSpace", "useSpaces.loadTargets"], proof: { "chat-space": "배치 저장" } },
    { id: "chat.space-move", name: "대화를 스페이스로 옮기기", desktop: "제목 막대의 「스페이스로 옮기기」", mobile: "오른쪽의 「대화 설정」", needs: "사용자가 Relay 봇과 직접 연 대화", ends: "옮기면 다음 질문은 새 세션에서 시작한다", call: ["useSpaces.move"], proof: { "chat-space": "스페이스로 옮기기" } },
    { id: "chat.answer", name: "하려는 일 허락·거절", desktop: "답 안의 물음 카드", mobile: "같은 카드. 단추는 44px 이상", needs: "묻는 봇", ends: "거절하면 하지 않고 답을 잇는다", call: ["useChat.answer"], proof: { "chat-route": "거절" } },
    { id: "chat.question", name: "봇의 질문에 답하기", desktop: "답 안의 질문 카드: 선택지 고르기·직접 입력·건너뛰기", mobile: "같은 카드. 선택지와 단추는 44px 이상", needs: "질문을 화면에서 받는 봇의 일반 채팅(예약과 전달에는 뜨지 않는다)", ends: "답하면 봇이 이어 가고, 건너뛰거나 시간이 지나면 지금 아는 것으로 잇는다", proof: { "chat-question": "건너뛰기" } },
    { id: "chat.allow", name: "거부된 명령 허락", desktop: "답 아래의 「이 명령 허락」", mobile: "같은 단추", needs: "봇의 원래 에이전트가 한 답", ends: "봇 설정의 허락한 명령에 남는다", call: ["useNativeBots.allow"], proof: { "chat-denied": "허락함" } },
    { id: "chat.check", name: "끝을 모르는 답 확인", desktop: "「결과를 확인해 주세요」 카드", mobile: "같은 카드", needs: "없음", ends: "확인하기 전에는 보낼 수 없고 저절로 다시 돌지 않는다", call: ["useChat.resolve"], proof: { "chat-check": "확인했습니다" } },
    { id: "chat.manage", name: "이름 바꾸기·지우기", desktop: "제목 막대", mobile: "오른쪽의 「대화 관리」", needs: "저장된 대화", ends: "지우기는 한 번 묻는다", call: ["useChat.rename", "useChat.remove"], proof: { chat: "대화 지우기" } },
    { id: "chat.elsewhere", name: "Orca에서 열기", desktop: "제목 막대", mobile: "오른쪽의 「대화 관리」", needs: "Orca의 대화이고 이 PC의 화면일 때", ends: "못 열면 까닭을 알린다", call: ["useChat.openInBot"], proof: { "chat-orca": "Orca에서 열기" } },
    { id: "chat.bot", name: "봇 만들기·고치기·지우기", desktop: "봇 설정 창", mobile: "화면을 채우는 같은 창", needs: "설치된 에이전트 하나", ends: "지우기는 한 번 묻는다", call: ["useBotDialog.open", "useBotDialog.close", "useNativeBots.create", "useNativeBots.update", "useNativeBots.remove", "useNativeBots.loadUsage"], proof: { "chat-bot": "봇 지우기" } },
    { id: "chat.skills", name: "봇에 스킬 배정", desktop: "봇 설정 창의 「스킬」", mobile: "같은 탭", needs: "스킬 보관함의 스킬 하나", ends: "켜고 끄면 바로 적용되고 다음 차례부터 쓰인다", call: ["useNativeBots.assignSkills"], proof: { "bots-skill": "weekly-report" } },
    { id: "chat.soul", name: "봇의 성격과 기억", desktop: "봇 설정 창의 탭", mobile: "같은 탭", needs: "없음", ends: "저장한 글은 다음 말부터 쓰인다", call: ["useNativeBots.readSoul", "useNativeBots.writeSoul", "useNativeBots.memory", "useNativeBots.readMemory", "useNativeBots.writeMemory", "useNativeBots.removeMemory"], proof: { "chat-bot": "고정 영역", "chat-schedule": "기억 파일" } },
    { id: "chat.schedule", name: "예약", desktop: "봇 설정 창의 「예약」", mobile: "같은 탭", needs: "켜진 봇", ends: "실패하면 그 예약에 까닭이 보인다", call: ["useNativeBots.schedules", "useNativeBots.createSchedule", "useNativeBots.updateSchedule", "useNativeBots.runSchedule", "useNativeBots.removeSchedule"], proof: { "chat-bot": "새 예약", "chat-schedule": "지금 실행" } },
  ],

  messenger: [
    { id: "messenger.open", name: "대화방 고르기", desktop: "왼쪽 목록", mobile: "본문의 목록과 왼쪽 패널", needs: "없음", ends: "지워진 방이면 목록으로 돌아간다", call: ["useMessenger.refresh", "useMessenger.load", "useMessenger.select", "useMessenger.say"], proof: { messenger: "대화방 목록" } },
    { id: "messenger.room", name: "대화방 만들기·설정·지우기", desktop: "목록의 +와 머리 줄의 톱니", mobile: "목록의 +와 주제 띠의 톱니", needs: "Relay 봇 하나. 스페이스를 고르면 그 스페이스에 배치된 봇", ends: "스페이스를 바꾸면 빠지는 봇을 먼저 보이고, 지우기는 한 번 묻는다", call: ["useMessenger.show", "useMessenger.create", "useMessenger.update", "useMessenger.remove"], proof: { messenger: "대화방 만들기" } },
    { id: "messenger.say", name: "방에 말하기와 봇 지목", desktop: "입력창과 「이 말을 받을 봇」, 글의 @이름", mobile: "같은 입력창", needs: "매니저나 지목한 봇", ends: "대기 봇에게 보내거나 이름을 불러 직접 대화하고 같은 주제에서 이어 말한다", call: ["useMessenger.send"], proof: { messenger: "이 말을 받을 봇" } },
    { id: "messenger.agenda", name: "주제 열기와 끝내기", desktop: "대화 위의 주제 띠", mobile: "같은 띠", needs: "없음", ends: "끝낸 주제의 결과가 대화에 남고 다음 말은 새 주제로 열린다", call: ["useMessenger.openAgenda", "useMessenger.closeAgenda"], proof: { messenger: "주제 종료" } },
    { id: "messenger.run", name: "답 멈추기와 허락·질문의 답", desktop: "답의 「멈추기」와 물음 카드", mobile: "같은 단추와 카드", needs: "답하는 중인 봇", ends: "멈춘 답은 지금까지 한 일을 남긴다", call: ["useMessenger.stop", "useMessenger.answer", "useMessenger.resolve"], proof: { "messenger-stop": "멈추기" } },
    { id: "messenger.rules", name: "공통 지침·결정사항", desktop: "머리 줄의 문서 단추", mobile: "주제 띠의 문서 단추와 화면을 채우는 같은 창", needs: "없음", ends: "방의 모든 봇이 다음 차례에 받는다. 스페이스를 바꾸면 넘긴 것만 건네고, 빼기는 한 번 묻는다", call: ["useMessenger.addRule", "useMessenger.updateRule", "useMessenger.removeRule"], proof: { "messenger-rules": "공통 지침 적기" } },
    { id: "messenger.links", name: "Task·메모·일정의 관련 주제와 담당 봇", desktop: "Task 상세·일정 창의 「관련 주제」, 메모 막대의 단추", mobile: "오른쪽 패널의 「관련 주제」", needs: "대화방 하나", ends: "풀어도 자료와 다른 주제의 연결은 남고, 대화방이 없는 저장소에서는 보이지 않는다", call: ["useAgendaLinks.refresh", "useAgendaLinks.link", "useAgendaLinks.unlink"], proof: { "messenger-links": "주제에 잇기" } },
    { id: "messenger.plans", name: "대화방 예약과 봇끼리의 호출 보기", desktop: "머리 줄의 달력 단추, 대화의 호출 줄", mobile: "주제 띠의 달력 단추, 같은 호출 줄", needs: "말을 받을 수 있는 봇이 있는 방", ends: "예약이 돌면 방에 예약이 시킨 말과 답이 남고, 방의 위치가 바뀌면 확인하기 전에는 돌지 않는다", proof: { "messenger-plans": "대화방 예약" } },
  ],

  inventory: [
    { id: "inventory.manage", name: "Inventory 도구 관리", desktop: "독의 Inventory 창", mobile: "전체 앱 또는 홈 바로가기", needs: "Inventory를 지원하는 연결 PC", ends: "선택한 도구를 인벤토리에 복사한다", proof: { inventory: "인벤토리에 복사" } },
  ],
  bots: [
    { id: "bots.open", name: "봇과 스킬 보관함 고르기", desktop: "왼쪽 목록", mobile: "본문의 목록과 왼쪽 패널", needs: "없음", ends: "봇이 없으면 만드는 길을 보이고, 지워진 봇이면 목록으로 돌아간다", call: ["useBotsApp.show", "useBotsApp.guard"], proof: { bots: "스킬 보관함" } },
    { id: "bots.edit", name: "봇 만들기·고치기·끄기·지우기", desktop: "오른쪽의 설정 탭", mobile: "본문의 같은 탭", needs: "설치된 에이전트 하나", ends: "지우기는 한 번 묻는다", proof: { bots: "봇 지우기" } },
    { id: "bots.soul", name: "성격의 고정·자율 영역", desktop: "「성격」 탭의 두 칸", mobile: "같은 두 칸", needs: "없음", ends: "그 사이 봇이 고쳤으면 덮어쓰지 않고 알린다", proof: { bots: "자율 영역" } },
    { id: "bots.memory", name: "기억의 범위와 넘기기", desktop: "기억 탭의 「기억의 범위」", mobile: "같은 칸과 단추", needs: "프로젝트 폴더를 정했거나 대화방에서 일한 봇", ends: "복사해서 넘기므로 앞 범위의 글은 남는다. 같은 이름의 다른 글이 있으면 덮어쓰지 않는다", call: ["useNativeBots.memoryScopes", "useNativeBots.copyMemory"], proof: { "bots-memory": "넘길 범위" } },
    { id: "bots.history", name: "성격·기억의 변경 이력과 되돌리기", desktop: "「변경 이력」", mobile: "같은 단추. 판 목록이 글 위에 놓인다", needs: "고친 적이 있는 글", ends: "되돌린 것도 이력에 남는다", call: ["useNativeBots.soulHistory", "useNativeBots.soulRevision", "useNativeBots.restoreSoul", "useNativeBots.memoryHistory", "useNativeBots.memoryRevision", "useNativeBots.restoreMemory"], proof: { "bots-skill": "이 판으로 되돌리기" } },
    { id: "bots.materials", name: "봇에게 보이지 않을 자료와 고치기·지우기 권한", desktop: "「자료」 탭", mobile: "같은 탭", needs: "없음", ends: "고르면 바로 저장하고 봇의 다음 relay 명령부터 쓰인다. 「모든 봇」에서 막은 것은 봇마다 풀 수 없다", proof: { "bots-materials": "자료 제외" } },
    { id: "bots.connectors", name: "봇에 줄 연결 계정과 허용할 일", desktop: "「계정」 탭", mobile: "같은 탭", needs: "설정에서 연결한 계정", ends: "고르면 바로 저장하고 다음 차례부터 쓰인다. 계정이 없으면 설정으로 가는 길을 보인다", call: ["useConnectors.grant"], proof: { connectors: "업무 조회 허용" } },
    { id: "bots.skill", name: "스킬 만들기·고치기·지우기", desktop: "스킬 보관함", mobile: "왼쪽 패널의 「스킬 보관함」", needs: "영문 소문자·숫자·하이픈 이름", ends: "지우면 배정한 봇에서도 빠진다", call: ["useNativeBots.loadSkills", "useNativeBots.readSkill", "useNativeBots.saveSkill", "useNativeBots.removeSkill"], proof: { "bots-skill": "스킬 만들기" } },
  ],

  notes: [
    { id: "notes.open", name: "메모 고르기·검색·폴더", desktop: "왼쪽 목록", mobile: "메모 홈·상위 폴더·전체 검색", needs: "없음", ends: "찾는 글이 없으면 그렇게 알린다", call: ["useNotes.select"], menu: ["notes-window:open", "notes-window:locate"], proof: { home: "상위 폴더", notes: "메모 검색", "notes-more": "상위 폴더", "menus notes-window": "주간 회의" } },
    { id: "notes.write", name: "메모 쓰기", desktop: "편집기", mobile: "같은 편집기. 서식 줄은 화면 아래에 있다", needs: "없음", ends: "쓰는 대로 저장된다", call: ["useNotes.createNote", "useNotes.update"], menu: ["notes-window:note"], proof: { notes: "휴대폰에서 적습니다", "notes-import": "이 폴더에 새 메모" } },
    { id: "notes.folder", name: "폴더 만들기·이름 바꾸기", desktop: "도구 줄, 우클릭", mobile: "메모 목록 아래의 도구 줄, 길게 누르기", needs: "없음", ends: "이름이 비면 앞의 이름이 남는다", call: ["useNotes.createFolder", "useNotes.startRename", "useNotes.rename"], menu: ["notes-window:folder", "notes-window:rename"], proof: { "notes-more": "현장 기록", "notes-import": "이 폴더에 새 폴더" } },
    { id: "notes.move", name: "옮기기와 차례", desktop: "끌어 놓기", mobile: "「다른 폴더로 이동」·「한 칸 위로/아래로」", needs: "없음", ends: "폴더는 제 안으로 옮길 수 없다", call: ["useNotes.move", "useNotes.place"], menu: ["notes-window:move", "notes-window:move-root", "notes-window:move-${folder.id}", "notes-window:up", "notes-window:down"], proof: { notes: "다른 폴더로 이동", "notes-more": "한 칸 아래로" } },
    { id: "notes.remove", name: "지우기와 되돌리기", desktop: "우클릭, 휴지통 단추", mobile: "길게 누르기, 오른쪽의 「삭제」", needs: "없음", ends: "바로 되돌릴 수 있다", call: ["useNotes.remove", "useNotes.undoRemove", "useNotes.dismissTrash"], menu: ["notes-window:delete"], proof: { notes: "실행 취소" } },
    { id: "notes.tabs", name: "열어 둔 메모", desktop: "탭 줄", mobile: "왼쪽의 「열어 둔 메모」", needs: "없음", ends: "닫아도 메모는 남는다", call: ["useNotes.closeTabs", "useNotes.moveTab"], menu: ["notes-window:close", "notes-window:close-others", "notes-window:close-right", "notes-window:close-all"], proof: { "notes-more": "다른 탭 닫기", "notes-import": "한 칸 아래로", "menus notes-window": "열어 둔 메모" } },
    { id: "notes.files", name: "파일 올리기", desktop: "끌어 놓기, 도구 줄", mobile: "메모 목록 아래의 「파일 올리기」", needs: "없음", ends: "못 올린 파일은 까닭을 알린다", menu: ["notes-window:upload"], proof: { "notes-more": "파일 올리기" } },
    { id: "notes.transfer", name: "내보내기·가져오기", desktop: "⋯ 메뉴", mobile: "왼쪽의 「내보내기·가져오기」", needs: "Relay가 내보낸 파일", ends: "더한 것·고친 것·그대로인 것의 수를 알린다", menu: ["notes-window:export", "notes-window:import"], proof: { "notes-view": "모든 메모 내보내기", "notes-import": "가져오기 완료" } },
    { id: "notes.mode", name: "서식·Markdown·줄간격·찾기", desktop: "편집기 위의 도구", mobile: "오른쪽의 「보기」", needs: "열린 메모", ends: "고른 보기는 다음에도 그대로다", call: ["useNoteMode.setMode", "useNoteLeading.setLeading", "useNoteAlert.say", "useNoteAlert.clear"], proof: { "notes-view": "본문에서 찾기" } },
    { id: "notes.graph", name: "그래프", desktop: "그래프 창", mobile: "같은 그래프. 손가락으로 옮기고 넓힌다", needs: "메모 하나 이상", ends: "메모가 없으면 빈 안내", call: ["useNoteGraph.setOpen", "useNoteGraph.setView", "useNoteGraph.set", "useNoteGraph.setLink", "useNoteGraph.reset"], proof: { "notes-view": "그래프 보기", "notes-graph": "보일 연결과 점" } },
    { id: "notes.link", name: "ID 복사와 이어진 항목", desktop: "우클릭, 본문 아래의 이어진 메모", mobile: "길게 누르기, 오른쪽의 「연결된 항목」", needs: "없음", ends: "지워진 항목은 열 수 없다고 보인다", menu: ["notes-window:copy-id"], proof: { "notes-more": "메모 ID 복사", notes: "연결된 항목" } },
    { id: "notes.blueprint", name: "블루프린트에 넣기", desktop: "우클릭", mobile: "길게 누르기, 오른쪽", needs: "열린 설계도. 없으면 새로 만든다", ends: "설계도의 빈자리에 노드가 놓인다", call: ["useBlueprints.addItemToBlueprint"], menu: ["notes-window:add-bp"], proof: { "notes-import": "블루프린트에 노드 추가" } },
  ],

  sessions: [
    { id: "sessions.find", name: "검색과 상세 필터", desktop: "왼쪽의 검색과 필터", mobile: "왼쪽 패널", needs: "없음", ends: "찾은 것이 없으면 그렇게 알린다", call: ["useUI.setDraft", "useUI.setAdvanced"], proof: { "sessions-more": "상세 필터" } },
    { id: "sessions.read", name: "요약·기록·흐름 읽기", desktop: "오른쪽 본문과 탭", mobile: "본문 한 장과 오른쪽 패널", needs: "없음", ends: "지워진 세션이면 목록으로 돌아간다", call: ["useUI.setTab"], proof: { sessions: "history-entry" } },
    { id: "sessions.status", name: "작업 상태", desktop: "우클릭, 상태 단추", mobile: "오른쪽의 「작업 상태」", needs: "없음", ends: "실패하면 앞의 상태로 되돌아간다", menu: ["session-actions:status-${status}"], proof: { sessions: "작업 상태" } },
    { id: "sessions.manage", name: "고정·종료·종료 취소·지우기", desktop: "우클릭", mobile: "오른쪽의 「세션 관리」, 길게 누르기", needs: "없음", ends: "지우기는 한 번 묻는다", menu: ["session-actions:pin", "session-actions:end", "session-actions:reopen", "session-actions:delete"], proof: { "sessions-more": "종료 처리", "menus session-actions": "세션 관리" } },
    { id: "sessions.copy", name: "컨텍스트·인계 문서·명령·ID 복사", desktop: "본문의 복사 단추", mobile: "오른쪽의 복사 줄", needs: "없음", ends: "복사했다고 알린다", menu: ["session-actions:copy"], proof: { sessions: "세션 컨텍스트 복사", "sessions-more": "인계 문서 복사" } },
    { id: "sessions.chat", name: "채팅에서 이어보기", desktop: "본문의 단추", mobile: "본문의 단추", needs: "봇 하나", ends: "세션이 첨부된 새 채팅이 열리고 보내지는 않는다", proof: { sessions: "채팅에서 이어보기" } },
  ],

  tasks: [
    { id: "tasks.find", name: "찾기와 거르기", desktop: "위의 검색과 필터", mobile: "위의 세 탭과 왼쪽 패널", needs: "없음", ends: "걸러도 완료율의 분모는 그대로다", proof: { tasks: "프로젝트", "tasks-more": "태스크 검색" } },
    { id: "tasks.add", name: "더하기", desktop: "새 Task 칸", mobile: "아래의 새 태스크 칸", needs: "제목", ends: "보던 프로젝트에 들어간다", call: ["usePlanner.createTask"], proof: { tasks: "손가락으로 더한 일" } },
    { id: "tasks.done", name: "끝내기와 되돌리기", desktop: "체크", mobile: "체크(줄을 여는 자리와 따로다)", needs: "없음", ends: "완료율이 바로 바뀐다", call: ["usePlanner.setTaskStatus"], proof: { tasks: "완료 취소" } },
    { id: "tasks.edit", name: "제목·내용·담당·프로젝트·메모 첨부", desktop: "상세 창", mobile: "오른쪽 패널의 같은 칸", needs: "없음", ends: "쓰는 대로 저장된다", call: ["usePlanner.selectTask", "usePlanner.updateTask"], proof: { tasks: "Codex", "tasks-more": "메모 첨부" } },
    { id: "tasks.copy", name: "ID와 지시문 복사", desktop: "상세 창", mobile: "오른쪽 패널", needs: "없음", ends: "복사했다고 알린다", proof: { "tasks-more": "ID 복사" } },
    { id: "tasks.remove", name: "지우기와 되돌리기", desktop: "상세 창", mobile: "오른쪽 패널", needs: "없음", ends: "바로 되돌릴 수 있다", call: ["usePlanner.removeTask", "usePlanner.undoRemove", "usePlanner.dismissTrash"], proof: { "tasks-more": "실행 취소" } },
  ],

  calendar: [
    { id: "calendar.look", name: "날짜 옮기기", desktop: "달력", mobile: "한 주 줄과 왼쪽의 한 달", needs: "없음", ends: "고른 날의 시간표가 보인다", call: ["useCalendarView.go", "useCalendarView.look", "useCalendarView.pick"], proof: { calendar: "m-month", "calendar-more": "다음 달" } },
    { id: "calendar.add", name: "일정 만들기", desktop: "날짜를 두 번 누른다", mobile: "「새 일정」", needs: "제목", ends: "끝이 시작보다 앞서면 저장하지 않는다", call: ["usePlanner.createEvent"], proof: { calendar: "새 일정" } },
    { id: "calendar.edit", name: "고치기·색·첨부·날짜 옮기기", desktop: "일정 창, 끌어 놓기", mobile: "오른쪽의 「고치기」와 「날짜 옮기기」", needs: "없음", ends: "길이는 그대로 두고 날만 옮긴다", call: ["usePlanner.updateEvent"], proof: { calendar: "날짜 옮기기", "calendar-more": "색" } },
    { id: "calendar.remove", name: "지우기와 되돌리기", desktop: "일정 창", mobile: "오른쪽의 「삭제」", needs: "없음", ends: "바로 되돌릴 수 있다", call: ["usePlanner.removeEvent"], proof: { calendar: "실행 취소" } },
    { id: "calendar.linked", name: "첨부한 메모·태스크 열기", desktop: "일정의 첨부", mobile: "오른쪽의 첨부 줄", needs: "첨부", ends: "지워진 첨부는 그렇게 보인다", proof: { "calendar-more": "모바일 설계안" } },
  ],

  board: [
    { id: "board.scope", name: "프로젝트와 업무 묶음으로 좁히기", desktop: "위의 고르기", mobile: "왼쪽 패널", needs: "없음", ends: "사라진 묶음을 보고 있었으면 전체로 돌아간다", call: ["usePlanner.setBoardScope"], proof: { "board-more": "운영", "board-done": "업무 묶음" } },
    { id: "board.move", name: "칸과 차례 옮기기", desktop: "끌어 놓기, 우클릭", mobile: "카드의 상태 고르기, 「더 보기」", needs: "없음", ends: "완료율이 바로 바뀐다", call: ["usePlanner.placeTask"], menu: ["board-window:up", "board-window:down", "board-window:move-${target}"], proof: { board: "한 칸 위로", "board-more": "진행 중 칸으로" } },
    { id: "board.add", name: "칸에 더하기", desktop: "칸 아래의 칸", mobile: "아래의 입력 칸", needs: "제목", ends: "보던 칸과 프로젝트에 들어간다", proof: { "board-more": "점검표 만들기" } },
    { id: "board.unboard", name: "보드에서 내리기와 인벤토리", desktop: "우클릭, 인벤토리 서랍", mobile: "「더 보기」, 인벤토리 탭", needs: "없음", ends: "태스크는 남는다", call: ["usePlanner.unboardTask", "usePlanner.clearDone"], menu: ["board-window:unboard"], proof: { "board-more": "인벤토리 검색", "board-done": "완료 비우기" } },
    { id: "board.open", name: "카드 열기·태스크에서 열기·ID 복사·지우기", desktop: "카드, 우클릭", mobile: "카드, 「더 보기」", needs: "없음", ends: "지운 것은 되돌릴 수 있다", menu: ["board-window:open", "board-window:tasks", "board-window:copy", "board-window:delete"], proof: { board: "Task 제목", "board-more": "태스크에서 열기", "menus board-window": "더 보기" } },
  ],

  blueprint: [
    { id: "blueprint.files", name: "설계도 만들기·고르기·이름 바꾸기·지우기", desktop: "왼쪽 목록", mobile: "왼쪽 패널과 「더보기」", needs: "없음", ends: "지우기는 한 번 묻는다", call: ["useBlueprints.createBlueprint", "useBlueprints.selectBlueprint", "useBlueprints.updateBlueprintMeta", "useBlueprints.removeBlueprint"], menu: ["blueprint-parts:rename", "blueprint-parts:delete"], proof: { blueprint: "손가락 설계도", "blueprint-more": "relay-mobile" } },
    { id: "blueprint.view", name: "옮기고 넓히기·화면에 맞추기", desktop: "휠, 끌기", mobile: "한 손가락으로 옮기고 두 손가락으로 넓힌다", needs: "없음", ends: "그래프와 저장된 값은 바뀌지 않는다", call: ["useBlueprints.setViewport"], menu: ["blueprint-canvas:fit", "blueprint-canvas:out-fit"], proof: { blueprint: "그래프는 그대로", "blueprint-same": "같은 자리" } },
    { id: "blueprint.select", name: "노드와 연결선 고르기", desktop: "누른다", mobile: "누른다. 두 번 누르면 다가간다", needs: "없음", ends: "오른쪽이 고른 것의 상세가 된다", call: ["useBlueprints.selectNode", "useBlueprints.selectEdge", "useBlueprints.setInspectorTab"], menu: ["blueprint-canvas:open-note"], proof: { blueprint: "메모에서 열기", "blueprint-more": "연결 출처" } },
    { id: "blueprint.add", name: "노드 더하기", desktop: "팔레트, 우클릭", mobile: "왼쪽의 「노드 추가」, 길게 누르기", needs: "열린 설계도", ends: "다른 노드를 덮지 않는 빈자리에 놓인다", call: ["useBlueprints.addNode"], menu: ["blueprint-canvas:add-group", "blueprint-canvas:add-blank-ctx", "blueprint-canvas:add-prompt", "blueprint-canvas:add-note", "blueprint-canvas:add-folder", "blueprint-canvas:add-session", "blueprint-canvas:out-add-group", "blueprint-canvas:out-add-ctx", "blueprint-canvas:grp-add-ctx", "blueprint-canvas:grp-add-sub", "blueprint-canvas:grp-add-prompt", "blueprint-canvas:grp-add-note"], proof: { "blueprint-more": "노드 추가", "menus blueprint-canvas": "desktop(" } },
    { id: "blueprint.pick", name: "메모·세션 골라 넣기", desktop: "고르기 창", mobile: "화면을 채우는 같은 창", needs: "메모나 세션", ends: "고른 만큼 노드가 되어 이어진다", menu: ["blueprint-canvas:pick-must", "blueprint-canvas:pick-sessions", "blueprint-canvas:pick-context", "blueprint-canvas:out-pick-must", "blueprint-canvas:out-pick-sessions", "blueprint-canvas:out-pick-context", "blueprint-canvas:pick-sess-node", "blueprint-canvas:grp-pick"], proof: { "blueprint-pick": "작업 세션 선택", "menus blueprint-canvas": "desktop(" } },
    { id: "blueprint.edit", name: "노드 고치기", desktop: "노드 안, 속성", mobile: "다가가서 노드 안, 오른쪽 패널", needs: "없음", ends: "쓰는 대로 저장된다", call: ["useBlueprints.updateNodeData"], proof: { blueprint: "손가락으로 확인해 줘", "blueprint-more": "표로 정리한다" } },
    { id: "blueprint.move", name: "노드 옮기기와 정렬", desktop: "끌기", mobile: "고른 노드의 이동 손잡이", needs: "없음", ends: "손을 뗄 때 한 번 저장하고, 둘째 손가락이 닿으면 없던 일이 된다", call: ["useBlueprints.moveNode", "useBlueprints.snapshotUndo", "useBlueprints.autoLayout"], menu: ["blueprint-canvas:layout", "blueprint-canvas:out-layout"], proof: { blueprint: "이동 손잡이", "blueprint-more": "자동 정렬" } },
    { id: "blueprint.connect", name: "잇기·끊기·끼워 넣기·차례", desktop: "포트 끌기, 우클릭", mobile: "포트를 차례로 누르거나 끈다, 오른쪽 패널", needs: "이을 수 있는 포트", ends: "이을 수 없으면 까닭을 알린다", call: ["useBlueprints.connectEdge", "useBlueprints.removeEdge", "useBlueprints.retargetNodeOutput", "useBlueprints.reorderEdge", "useBlueprints.insertNodeOnEdge"], menu: ["blueprint-canvas:ins-group", "blueprint-canvas:ins-ctx", "blueprint-canvas:ins-prompt", "blueprint-canvas:ins-note", "blueprint-canvas:del-edge", "blueprint-canvas:to-grp-${g.id}", "blueprint-canvas:to-out-sessions", "blueprint-canvas:to-out-must", "blueprint-canvas:to-out-ctx", "blueprint-canvas:disconnect-out", "blueprint-canvas:${port.side}-${port.nodeId}-${port.portId}"], proof: { blueprint: "포트는 차례로", "blueprint-order": "하위 항목 순서", "blueprint-more": "연결 끊기" } },
    { id: "blueprint.undo", name: "노드 지우기와 실행 취소", desktop: "Delete, Ctrl+Z", mobile: "「노드 더보기」, 캔버스의 「실행 취소」", needs: "없음", ends: "한 번에 한 걸음 되돌린다", call: ["useBlueprints.removeNode", "useBlueprints.undo"], menu: ["blueprint-canvas:del-node"], proof: { blueprint: "실행 취소", "blueprint-more": "블루프린트에서 삭제" } },
    { id: "blueprint.copy", name: "참조 링크와 CLI 명령 복사", desktop: "제목 막대", mobile: "오른쪽의 「설계도 도구」", needs: "없음", ends: "복사했다고 알린다", proof: { "blueprint-more": "CLI 명령 복사" } },
    { id: "blueprint.deliver", name: "미리보기와 봇에게 전달", desktop: "아래의 전달 막대", mobile: "「출력 미리보기」와 오른쪽의 「조립 · 봇 전달」", needs: "켜진 봇", ends: "보내기 전에 한 번 묻고, 거듭 눌러도 한 번만 보낸다", call: ["useBlueprints.setSelectedBotId", "useBlueprints.pickBotForDelivery", "useBlueprints.deliverBlueprint", "useBlueprints.fetchDeliveries"], proof: { "blueprint-send": "미리보기는 아무것도 보내지 않고" } },
    { id: "blueprint.reply", name: "전달한 일에 회신하고 채팅 열기", desktop: "전달 기록", mobile: "오른쪽의 전달 기록", needs: "보낸 전달", ends: "못 열면 까닭을 알린다", call: ["useBlueprints.replyDelivery", "useBlueprints.openDeliveryChat"], proof: { "blueprint-send": "간단 회신", "blueprint-chat": "채팅" } },
    { id: "blueprint.inbox", name: "수신함", desktop: "수신함 보기", mobile: "왼쪽의 「수신함」과 본문", needs: "없음", ends: "뒤로 가면 보던 설계도로 돌아온다", call: ["useBlueprints.setView", "useBlueprints.fetchInbox", "useBlueprints.selectInboxMessage", "useBlueprints.openInboxMessage", "useBlueprints.markInboxRead", "useBlueprints.deleteInboxMessage", "useBlueprints.dismissInboxToast"], proof: { "blueprint-inbox": "수신함", "blueprint-bots": "모두 읽음 처리", "blueprint-chat": "inbox-toast" } },
    { id: "blueprint.bots", name: "봇 목록", desktop: "봇 목록 보기", mobile: "왼쪽의 「봇 목록」과 본문", needs: "없음", ends: "지우기는 한 번 묻는다", call: ["useBlueprints.fetchBots", "useBlueprints.saveBotProfile", "useBlueprints.deleteBotProfile"], proof: { "blueprint-send": "Webhook 봇 등록", "blueprint-bots": "변경 저장" } },
  ],

  files: [
    { id: "files.go", name: "폴더 다니기", desktop: "두 번 누르기, 위의 화살표, 주소", mobile: "한 번 누르기, 「위로」, 뒤로 가기, 경로 입력", needs: "읽을 수 있는 위치", ends: "읽지 못하면 까닭과 상위 폴더로 가는 길을 보인다", call: ["useFiles.go", "useFiles.back", "useFiles.forward"], menu: ["files-window:open", "files-window:refresh"], proof: { files: "하위 폴더", "files-more": "앞서 보던 폴더" } },
    { id: "files.pick", name: "고르기와 여러 개 고르기", desktop: "누르기, Ctrl·Shift, 끌어서 묶기", mobile: "누르기, 길게 눌러 「여러 개 고르기」, 오른쪽의 「모두 고르기」", needs: "없음", ends: "고른 수가 오른쪽에 보인다", call: ["useFiles.select", "useFiles.toggle", "useFiles.selectMany"], menu: ["files-window:check", "files-window:clear"], proof: { files: "여러 개 고르기", "files-open": "모두 고르기" } },
    { id: "files.clipboard", name: "잘라내기·복사·붙여넣기", desktop: "Ctrl+X·C·V, 우클릭", mobile: "길게 누르기", needs: "쓸 수 있는 위치", ends: "이름이 겹치면 새 이름으로 둔다", call: ["useFiles.setClipboard"], menu: ["files-window:cut", "files-window:copy", "files-window:paste"], proof: { "files-more": "잘라내기" } },
    { id: "files.change", name: "새 폴더·이름 바꾸기·지우기", desktop: "F2, Delete, 우클릭", mobile: "길게 누르기, 오른쪽 패널", needs: "쓸 수 있는 위치", ends: "지우기는 한 번 묻고 휴지통으로 보낸다", call: ["useFiles.followRename"], menu: ["files-window:new-folder", "files-window:rename", "files-window:delete"], proof: { files: "이름 바꾸기", "files-more": "새 폴더" } },
    { id: "files.favorite", name: "즐겨찾기", desktop: "왼쪽 트리의 우클릭, 끌어 놓기", mobile: "왼쪽 트리를 길게 누르기", needs: "없음", ends: "기본값으로 되돌릴 수 있다", call: ["useFiles.addFavorite", "useFiles.removeFavorite", "useFiles.moveFavorite", "useFiles.resetFavorites"], menu: ["files-window:pin", "files-window:unpin", "files-window:up", "files-window:down", "files-window:reset"], proof: { "files-more": "즐겨찾기에서 제거", "files-open": "기본 즐겨찾기로 되돌리기" } },
    { id: "files.tree", name: "폴더 트리", desktop: "왼쪽 트리", mobile: "왼쪽 패널", needs: "없음", ends: "지금 폴더가 펼쳐져 보인다", call: ["useFiles.setExpanded", "useFiles.expandAll", "useFiles.collapseAll"], menu: ["files-window:collapse"], proof: { files: "files-tree", "menus files-window": "files-tree" } },
    { id: "files.look", name: "정렬·보기 방식·숨김 항목·속성·미리 보기", desktop: "목록 머리글, 도구 줄, 우클릭", mobile: "오른쪽 패널, 길게 누르기", needs: "없음", ends: "고른 보기는 다음에도 그대로다", call: ["useFiles.sortBy", "useFiles.setView", "useFiles.toggleHidden"], menu: ["files-window:list", "files-window:grid", "files-window:hidden", "files-window:properties"], proof: { files: "미리 보기", "files-more": "숨김 항목 보기", "files-open": "정렬" } },
    { id: "files.out", name: "경로 복사·내려받기·기본 앱으로 열기", desktop: "우클릭", mobile: "길게 누르기, 오른쪽 패널", needs: "기본 앱과 탐색기는 이 PC의 화면일 때만", ends: "못 열면 까닭을 알린다", menu: ["files-window:path", "files-window:download", "files-window:system", "files-window:reveal", "files-window:explorer"], proof: { "files-more": "내려받기", "files-open": "탐색기에서 보기" } },
    { id: "files.git", name: "저장소와 바뀐 파일을 Git에서 열기", desktop: "폴더·빈 곳·왼쪽 트리의 우클릭 「Git으로 열기」, 바뀐 파일의 「변경 보기」", mobile: "길게 누르기, 오른쪽 패널", needs: "Git 저장소 안의 폴더나 커밋하지 않은 파일", ends: "저장소가 아니거나 바뀌지 않은 파일에는 항목이 없다", menu: ["files-window:git", "files-window:changes"], proof: { "git-files": "Git으로 열기" } },
  ],

  git: [
    { id: "git.open", name: "저장소 고르기", desktop: "저장소 이름을 누르는 목록, 「폴더 고르기」, 스페이스의 폴더", mobile: "왼쪽 패널의 「저장소」", needs: "Git 저장소가 든 폴더. 다른 PC는 파일 나누기를 켜 둔 PC", ends: "저장소가 아니거나 권한·소유자 문제면 까닭과 다음에 할 일을 보이고 보던 저장소로 돌아갈 수 있다", call: ["useGit.open", "useGit.choose", "useGit.back", "useGit.drop"], proof: { "git-panels": "폴더 고르기" } },
    { id: "git.enter", name: "다른 앱에서 들어오기", desktop: "채팅 머리의 「변경」, 채팅의 파일 트리·파일 탐색기·뷰어의 「변경 보기」, 세션의 「Git으로 열기」", mobile: "대화 정보·뷰어의 「변경 보기」, 세션 정보의 「Git으로 열기」", needs: "저장소인 작업 폴더", ends: "그 저장소의 그 파일이 열리고 뒤로 가면 보던 앱이다", proof: { "git-links": "변경 보기", "git-files": "변경 보기" } },
    { id: "git.compare", name: "바뀐 파일 고르고 비교하기", desktop: "왼쪽 목록, F7·Shift+F7", mobile: "목록에서 누르기, 아래의 이전·다음 변경", needs: "커밋하지 않은 변경", ends: "마지막 변경에서 다음 파일로 넘어가고, 끝이면 그렇게 알린다", call: ["useGit.select"], proof: { git: "다음 변경", "git-panels": "남은 변경이 없습니다" } },
    { id: "git.look", name: "비교하는 방법", desktop: "비교 위의 보기 단추: 나란히·한 줄로, 빈칸, 강조, 접기, 줄 바꿈", mobile: "오른쪽 패널의 「보기」. 늘 한 줄로 본다", needs: "글 파일", ends: "고른 보기는 다음에도 그대로다", call: ["useGit.setLook", "useGit.setPhoneWrap", "useGit.setFolders"], menu: ["git-file:ignore-none", "git-file:ignore-trim", "git-file:ignore-space", "git-file:ignore-blank", "git-file:highlight-line", "git-file:highlight-word", "git-file:highlight-split", "git-file:highlight-char", "git-file:collapse", "git-file:wrap", "git-file:space-marks"], proof: { "git-panels": "달라진 곳 강조" } },
    { id: "git.file", name: "바뀐 파일로 할 일", desktop: "우클릭, 비교 위의 「더 보기」", mobile: "길게 누르기, 오른쪽 패널", needs: "없음", ends: "지운 파일이면 열 수 없다고 알린다", menu: ["git-files:open", "git-files:folder", "git-files:reveal", "git-files:copy-path", "git-files:copy-inner", "git-files:find"], proof: { git: "저장소 안의 경로 복사", "git-panels": "비교에서 찾기" } },
    { id: "git.attach", name: "바뀐 파일을 채팅에 붙이기", desktop: "우클릭의 「채팅에 붙이기」", mobile: "오른쪽 패널의 「채팅에 붙이기」", needs: "채팅할 수 있는 화면", ends: "보던 대화의 입력창에 붙고 보내지는 않는다. 다른 PC의 파일이면 경로를 글로 넣는다", menu: ["git-files:chat"], proof: { "git-links": "채팅에 붙이기" } },
    { id: "git.write", name: "고른 파일과 줄만 커밋하기", desktop: "목록과 비교의 상자, 목록 아래의 커밋 칸(Ctrl+Enter). 비교에서는 Space", mobile: "목록과 비교의 상자, 아래의 「커밋」을 누르면 올라오는 한 장", needs: "합치기 같은 하던 일이 없는 저장소. 다른 PC는 같은 버전의 Relay", ends: "고르지 않은 줄과 미리 스테이징한 것은 그대로다. 훅이 막으면 쓴 글이 남고 까닭이 보인다", call: ["useGitWork.edit"], menu: ["git-file:split-lines", "git-files:${prefix}-in", "git-files:${prefix}-out"], proof: { "git-commit": "커밋 메시지" } },
    { id: "git.discard", name: "변경 되돌리기와 되살리기", desktop: "파일·묶음·비교의 상자를 우클릭해 「되돌리기…」, 알림이나 「실행 기록」의 「되살리기」", mobile: "길게 누르기와 오른쪽 패널의 「되돌리기…」, 저장소 정보의 「실행 기록」", needs: "합치기 같은 하던 일이 없는 저장소", ends: "되살리면 줄바꿈까지 그대로 돌아오고, 그 사이 바뀐 파일은 덮지 않는다. Relay를 껐다 켜면 되살릴 수 없다", menu: ["git-files:discard", "git-files:group-discard", "git-file:discard-change"], proof: { "git-commit": "되살리기" } },
    { id: "git.log", name: "이력에서 커밋이 바꾼 파일 비교하기", desktop: "위의 「이력」. 표에서 커밋을, 오른쪽에서 파일을 고르고 Esc로 돌아온다", mobile: "위의 「이력」에서 커밋, 파일, 비교로 차례로 들어간다", needs: "커밋이 있는 저장소", ends: "뒤로 가면 들어온 차례로 하나씩 돌아온다", call: ["useGit.show", "useGit.pick", "useGit.inspect"], menu: ["git-files:open-now"], proof: { "git-log": "찾기에 강조를 추가" } },
    { id: "git.trace", name: "파일 하나의 이력", desktop: "파일의 우클릭 「이 파일의 이력」, 파일 탐색기의 「파일 이력」", mobile: "오른쪽 패널의 「이 파일의 이력」, 파일 탐색기에서 길게 누르기", needs: "커밋한 파일", ends: "이름을 바꾸기 전까지 이어진다. 이름표를 닫으면 모든 커밋이 보인다", call: ["useGit.follow"], menu: ["git-files:trace", "git-commit:whole", "files-window:git-log"], proof: { "git-log": "이 파일의 이력", "git-files": "파일 이력" } },
    { id: "git.branches", name: "브랜치·태그로 이력 거르기와 스태시 보기", desktop: "이력의 왼쪽 목록", mobile: "왼쪽 패널", needs: "커밋이 있는 저장소", ends: "그 브랜치에서 닿는 커밋만 보이고, 이름표를 닫으면 모두 보인다", call: ["useGit.narrow"], proof: { "git-log-panels": "브랜치 거르기 끄기" } },
    { id: "git.switch", name: "브랜치 옮기기·만들기·이름 바꾸기·지우기", desktop: "도구 줄의 브랜치 단추, 브랜치의 우클릭과 「할 수 있는 일」, 커밋의 우클릭 「여기서 새 브랜치…」", mobile: "브랜치를 누르면 올라오는 한 장, 이력의 왼쪽 패널, 줄 끝의 「할 수 있는 일」", needs: "합치기 같은 하던 일이 없는 저장소. 다른 PC는 같은 버전의 Relay", ends: "변경이 덮이게 되면 옮기지 않고, 스태시에 넣은 뒤 이어서 할 수 있다. 합치지 않은 브랜치는 한 번 더 묻고, 지운 것은 되살릴 수 있다", menu: ["git-branches:switch", "git-branches:branch-new", "git-branches:look", "git-branches:copy-name", "git-branches:rename", "git-branches:branch-delete", "git-commit:branch-here"], proof: { "git-sync": "여기서 새 브랜치…" } },
    { id: "git.sync", name: "원격에서 가져오기와 푸시", desktop: "도구 줄의 ↓·↑, 브랜치 목록 아래의 단추, 「커밋하고 푸시」(Ctrl+Shift+Enter)", mobile: "브랜치 한 장 아래의 단추, 커밋 한 장의 「커밋하고 푸시」", needs: "이어 둔 원격 저장소", ends: "커밋이 갈라졌으면 합칠 방법을 묻고, 푸시가 거절되면 가져오기로 잇는다. 강제로 보내는 길은 없다", proof: { "git-sync": "어떻게 합칠까요?" } },
    { id: "git.stash", name: "스태시에 넣고 꺼내고 버리기", desktop: "묶음의 우클릭, 이력 왼쪽의 스태시에서 더하기와 우클릭, 고른 스태시의 단추", mobile: "저장소 정보의 「모든 변경을 스태시에 넣기…」, 왼쪽 패널의 스태시에서 「할 수 있는 일」", needs: "커밋하지 않은 변경이나 넣어 둔 스태시", ends: "꺼내다 충돌하면 스태시가 남는다. 버린 것은 되살릴 수 없다", menu: ["git-files:group-stash", "git-branches:stash-apply", "git-branches:stash-keep", "git-branches:stash-drop"], proof: { "git-sync": "모든 변경을 스태시에 넣기…" } },
    { id: "git.merge", name: "브랜치 합치기, 내 커밋 다시 얹기, 커밋 가져오기와 되돌리기", desktop: "브랜치의 우클릭과 「할 수 있는 일」, 커밋의 우클릭. 하던 일은 창 위의 막대에서 잇거나 그만둔다", mobile: "브랜치 한 장의 「할 수 있는 일」, 커밋 화면의 오른쪽 패널. 하던 일은 목록 위의 막대에서 잇거나 그만둔다", needs: "하던 일이 없는 저장소. 다른 PC는 같은 버전의 Relay", ends: "충돌하면 멈추고, 그만두면 시작하기 전으로 돌아간다. 이미 푸시한 커밋을 다시 얹을 때는 한 번 더 묻는다", menu: ["git-branches:merge", "git-branches:rebase", "git-commit:cherry-pick", "git-commit:revert"], proof: { "git-merge": "지금 브랜치에 합치기…" } },
    { id: "git.solve", name: "충돌 풀기", desktop: "충돌한 파일을 고르면 내 변경·결과·받은 변경의 세 칸. 창이 좁으면 충돌마다 카드 하나", mobile: "목록 위의 「충돌 n개 남음」이나 충돌한 파일을 눌러 카드로 하나씩", needs: "충돌한 파일", ends: "풀면 다음 파일로 이어지고 「다시 풀기」로 되돌린다. 풀다 만 것은 창을 닫아도 남는다. 그림이나 한쪽이 지운 파일은 어느 쪽을 쓸지만 고른다", menu: ["git-merge:solve-simple", "git-merge:take-rest", "git-merge:start-over", "git-changes:resolve-mine", "git-changes:resolve-theirs"], proof: { "git-merge": "처음부터 다시 풀기" } },
    { id: "git.turn", name: "봇의 답마다 그 차례에 바뀐 파일 비교하기", desktop: "답 아래의 「파일 n개 바뀜」을 누르면 위에 생기는 「봇의 차례」", mobile: "답 아래의 「파일 n개 바뀜」에서 목록, 비교로 차례로 들어간다", needs: "Relay 봇이 저장소의 파일을 고친 답. 다른 PC는 같은 버전의 Relay", ends: "커밋한 뒤에도 그대로 보이고, 닫으면 지금 변경이다. 기록이 없어졌으면 그렇게 알린다", call: ["useGit.turnTo", "useGit.endTurn"], proof: { "git-turn": "봇의 차례 닫기" } },
    { id: "git.commit", name: "커밋으로 할 일", desktop: "커밋의 우클릭", mobile: "커밋 화면의 오른쪽 패널", needs: "없음", ends: "채팅에는 해시와 제목이 글로 들어가고 보내지는 않는다", menu: ["git-commit:between", "git-commit:chat-commit", "git-commit:copy-hash", "git-commit:copy-subject"], proof: { "git-log-panels": "지금 커밋과 비교", "git-links": "채팅에 붙이기" } },
  ],

  viewer: [
    { id: "viewer.open", name: "열기와 앞뒤 파일", desktop: "파일 탐색기에서, ←→", mobile: "오른쪽의 「뷰어로 열기」, 본문의 앞뒤 단추", needs: "읽을 수 있는 파일", ends: "읽지 못하면 까닭과 다른 길을 보인다", call: ["useViewer.open", "useViewer.step"], proof: { viewer: "뷰어로 열기", "viewer-more": "다음 파일" } },
    { id: "viewer.edit", name: "고치고 저장하기", desktop: "「편집」, Ctrl+S", mobile: "「편집」과 「저장」", needs: "쓸 수 있는 글 파일", ends: "저장하지 않고 떠나면 묻는다", proof: { viewer: "버리기" } },
    { id: "viewer.look", name: "글자 크기·줄 바꿈·그림 넓히기", desktop: "도구 줄, 휠", mobile: "오른쪽 패널, 두 손가락", needs: "없음", ends: "앱을 다녀와도 그대로다", proof: { viewer: "글자 크게" } },
    { id: "viewer.copy", name: "내용·경로 복사, 채팅에 첨부", desktop: "도구 줄", mobile: "오른쪽 패널", needs: "첨부는 봇 하나", ends: "복사했다고 알린다", proof: { "viewer-more": "채팅에 첨부" } },
    { id: "viewer.system", name: "기본 앱으로 열기", desktop: "도구 줄", mobile: "오른쪽 패널", needs: "이 PC의 화면일 때", ends: "못 열면 까닭을 알린다", proof: { "files-open": "기본 앱으로 열기" } },
  ],

  calculator: [
    { id: "calculator.run", name: "계산", desktop: "단추, 자판", mobile: "단추", needs: "없음", ends: "계산할 수 없으면 그렇게 보인다", call: ["useCalculatorHistory.load", "useCalculatorHistory.add"], proof: { calculator: "곱하기" } },
    { id: "calculator.history", name: "기록 다시 쓰기·복사·지우기", desktop: "옆의 기록, 우클릭", mobile: "왼쪽 패널, 길게 누르기", needs: "없음", ends: "모두 지우기 전에 남은 수가 보인다", call: ["useCalculatorHistory.remove", "useCalculatorHistory.clear"], menu: ["calculator-window:use", "calculator-window:reuse", "calculator-window:copy-result", "calculator-window:copy-all", "calculator-window:delete"], proof: { calculator: "식과 결과 복사", "calculator-more": "기록 모두 지우기", "menus calculator-window": "calc-history" } },
  ],

  youtube: [
    { id: "youtube.play", name: "주소·영상·재생목록 열기", desktop: "주소 칸", mobile: "주소 칸", needs: "YouTube 주소", ends: "열 수 없는 주소면 까닭을 알린다", call: ["useYouTube.open", "useYouTube.go", "useYouTube.home", "useYouTube.dismissError"], proof: { youtube: "youtu.be" } },
    { id: "youtube.move", name: "뒤로·앞으로·새로 고침", desktop: "도구 줄", mobile: "본문의 단추와 오른쪽 패널", needs: "연 영상", ends: "다른 앱을 다녀와도 재생 창이 남는다", call: ["useYouTube.back", "useYouTube.forward", "useYouTube.reload"], proof: { "youtube-more": "새로 고침" } },
    { id: "youtube.recent", name: "최근 본 항목", desktop: "시작 페이지", mobile: "왼쪽 패널", needs: "없음", ends: "하나씩 또는 모두 지운다", call: ["useYouTube.removeRecent", "useYouTube.clearRecent"], proof: { youtube: "최근 본 항목", "youtube-more": "모두 지우기" } },
  ],

  office: [
    { id: "office.look", name: "둘러보기와 사옥 바꾸기", desktop: "휠, 끌기, 사옥 단추", mobile: "두 손가락, 사옥 단추", needs: "없음", ends: "다른 앱에 가면 쉰다", proof: { office: "전체 보기", "office-more": "office-birch" } },
    { id: "office.bot", name: "봇을 골라 대화방마다 하는 일 보기·자기 책상 고르기", desktop: "봇을 눌러 카드, 끌어서 책상에 놓기", mobile: "봇을 누르거나 손가락으로 옮긴다, 왼쪽 목록과 오른쪽 패널", needs: "봇", ends: "책상이 아닌 곳에 놓으면 제자리로 돌아간다", proof: { office: "지금 하는 일", "office-more": "봇 설정", "office-hands": "data-dragging" } },
    { id: "office.pet", name: "반려동물", desktop: "누르기, 들어 옮기기", mobile: "누르기, 들어 옮기기", needs: "없음", ends: "놓은 자리에 내려앉는다", proof: { "office-hands": "data-office-pet" } },
  ],

  command: [
    { id: "command.copy", name: "세션마다의 명령 복사", desktop: "명령 줄의 복사", mobile: "본문과 오른쪽의 「복사」", needs: "세션 하나", ends: "복사했다고 알린다", proof: { command: "재개", "command-more": "컨텍스트" } },
    { id: "command.shell", name: "셸 고르기", desktop: "위의 고르기, 설정", mobile: "오른쪽의 「명령 셸」, 설정", needs: "없음", ends: "따옴표와 환경 변수의 꼴이 함께 바뀐다", call: ["useUI.setShell"], proof: { command: "명령 셸", settings: "bash" } },
  ],

  activity: [
    { id: "activity.day", name: "날과 에이전트 고르기", desktop: "잔디와 위의 고르기", mobile: "잔디, 왼쪽의 「기록한 날」", needs: "없음", ends: "기록이 없는 날이면 그렇게 보인다", proof: { activity: "기록한 날" } },
    { id: "activity.year", name: "앞뒤 1년", desktop: "위의 화살표", mobile: "같은 단추", needs: "없음", ends: "오늘 뒤로는 가지 않는다", proof: { "activity-more": "이전 1년" } },
    { id: "activity.session", name: "그날의 세션 열기", desktop: "옆의 목록", mobile: "오른쪽의 「이날 기록한 세션」", needs: "없음", ends: "뒤로 가면 잔디로 돌아온다", proof: { activity: "이날 기록한 세션" } },
  ],

  settings: [
    { id: "settings.look", name: "테마·글자 크기·색상·투명도", desktop: "설정의 「모양」", mobile: "설정의 「모양」", needs: "없음", ends: "바로 보이고 같은 브라우저의 다른 화면도 따라온다", call: ["useUI.setTheme", "useUI.setFontSize", "useUI.setPalette", "useViewMode.setSolid", "useViewMode.setGlass"], proof: { settings: "theme-light", color: "색상 기본값 복원", "settings-glass": "유리 투명도" } },
    { id: "settings.accounts", name: "에이전트 다중 계정과 한도 대기 재개", desktop: "설정의 「에이전트 계정」, 채팅 사용량·한도 카드", mobile: "설정의 「에이전트 계정」, 같은 채팅 카드", needs: "설치된 에이전트 하나", ends: "선택한 전역 활성 계정이 다음 차례부터 쓰인다", call: ["useNativeBots.loadAccounts", "useNativeBots.selectAccount", "useNativeBots.snapshotAccount", "useNativeBots.startAccountLogin", "useNativeBots.cancelAccountLogin", "useNativeBots.renameAccount", "useNativeBots.deleteAccount", "useNativeBots.resumeRateLimit"], proof: { settings: "에이전트 계정" } },
    { id: "settings.connectors", name: "연결 계정(Gmail·Google Drive) 등록", desktop: "설정의 「연결 계정」", mobile: "설정의 「연결 계정」", needs: "Google OAuth 클라이언트(데스크톱 앱 유형), 봇이 있는 PC의 Relay 화면", ends: "동의하지 않으면 계정이 생기지 않고, 지우면 그 계정을 받은 봇에서도 빠진다", call: ["useConnectors.load", "useConnectors.saveApp", "useConnectors.clearApp", "useConnectors.connect", "useConnectors.rename", "useConnectors.remove"], proof: { connectors: "등록 지우기" } },
    { id: "settings.wallpaper", name: "바탕화면", desktop: "설정의 「바탕화면」", mobile: "전체 앱 또는 설정의 「배경화면 변경」", needs: "없음", ends: "열 수 없는 사진이면 까닭을 알린다", call: ["useUI.setWallpaper", "useUI.addCustomImage", "useUI.removeCustomImage"], menu: ["menu-bar:wallpaper"], proof: { "settings-wallpaper": "wallpaper-file" } },
    { id: "settings.windows", name: "창 배치 초기화", desktop: "메뉴 막대, 설정", mobile: "설정의 「배경화면과 창」", needs: "없음", ends: "데스크톱 화면의 창이 기본 자리로 돌아간다", call: ["useDesktop.resetLayout"], menu: ["menu-bar:reset"], proof: { settings: "배경화면과 창" } },
    { id: "settings.notify", name: "이 기기에서 작업 알림 받기", desktop: "설정의 「알림」", mobile: "설정의 「알림」", needs: "Windows 앱이거나 홈 화면에 추가한 앱, 기기의 알림 권한", ends: "예약 실행 시작과 맡긴 일의 결과를 이 기기에 알린다. 브라우저 탭이나 권한을 받지 못한 기기에서는 까닭과 실행 기록으로 가는 길을 보인다", call: ["useTaskNotify.refresh", "useTaskNotify.enable", "useTaskNotify.disable", "useTaskNotify.setPrefs"], proof: { settings: "이 기기에서 작업 알림 받기" } },
    { id: "settings.connection", name: "연결과 저장소 보기", desktop: "메뉴 막대의 연결 표시, 설정", mobile: "설정의 「연결과 저장소」", needs: "없음", ends: "끊기면 화면 위에 알린다", proof: { settings: "연결됨" } },
    { id: "settings.licenses", name: "오픈소스 라이선스 읽기", desktop: "설정 맨 아래의 「오픈소스 라이선스」", mobile: "설정의 「연결과 저장소」 맨 아래", needs: "없음", ends: "새 창 없이 설정 안에서 전문을 펼친다", proof: { settings: "라이선스 보기" } },
  ],
};

/** 모바일에 길이 없어도 되는 것과 그 까닭. 사람이 하는 일이 아니거나, 휴대폰에 그 대상이 없다. */
export const EXCLUDED: Record<string, string> = {
  "useChatPanel.measure": "데스크톱 채팅 창의 너비 측정이며 모바일은 공통 패널을 쓴다.",
  "useChatPanel.toggle": "데스크톱 전용 채팅 목록 전환이다. 모바일에서는 왼쪽 메뉴를 연다.",
  "useChatPanel.tuck": "데스크톱 좁은 창의 목록 닫기다. 모바일은 공통 패널 닫기와 뒤로 가기를 쓴다.",
  "useSpaces.toggle": "모바일은 스페이스를 접지 않는다. 최근 대화에 스페이스 이름이 함께 보인다.",
  "useSpaces.forget": "채팅하는 PC가 바뀌면 앞 PC의 스페이스를 걷는 안쪽 동작",
  "useMessenger.forget": "채팅하는 PC가 바뀌면 앞 PC의 대화방을 걷는 안쪽 동작",
  "useAgendaLinks.forget": "채팅하는 PC가 바뀌면 앞 PC의 연결을 스스로 걷는다.",
  "useNotes.setExpanded": "모바일은 트리 대신 폴더 한 단계씩 연다.",
  "useNotes.collapseAll": "모바일은 메모 홈으로 이동한다.",
  "useNotes.revealItem": "모바일은 그 항목이 든 폴더를 연다.",
  "notes-window:collapse": "트리 접기는 데스크톱에만 있다.",
  // 창과 독: 모바일은 한 앱이 화면을 채운다. 다른 앱으로 가기와 뒤로 가기가 그 일을 한다(shell.open·shell.back).
  "useDesktop.close": "창이 없다. 다른 앱으로 가거나 뒤로 간다",
  "useDesktop.finalizeClose": "창이 닫히는 움직임의 뒤처리",
  "useDesktop.minimize": "창이 없다. 다른 앱으로 가면 자리와 글이 남는다",
  "useDesktop.finalizeMinimize": "창이 접히는 움직임의 뒤처리",
  "useDesktop.toggleMaximize": "늘 화면을 채운다",
  "useDesktop.move": "창이 없다",
  "useDesktop.resize": "창이 없다",
  "useDesktop.clampAll": "데스크톱 폭이 바뀔 때 창을 화면 안으로 들이는 뒤처리",
  "useDesktop.setMobile": "좁은 데스크톱 화면인지 적어 두는 안쪽 동작",
  "useDesktop.setShell": "보기 방식(shell.view)이 부르는 안쪽 동작",
  "useDesktop.setDockOrder": "모바일은 홈의 바로가기 순서를 따로 편집한다",
  "menu-bar:dock-mode": "Windows 앱의 독바 분리 모드. 휴대폰에는 그 앱이 없다",
  "useViewMode.setAppGlass": "Windows 앱의 창 뒤를 비추는 방식. 휴대폰에는 그 앱이 없고 유리 투명도로 맞춘다(settings.look)",
  "menu-bar:min": "창이 없다",
  "menu-bar:zoom": "늘 화면을 채운다",
  "menu-bar:close": "창이 없다",
  "menu-bar:win-${id}": "열린 창의 목록. 홈에서 앱을 고른다",
  "dock:popout": "휴대폰 브라우저에는 따로 뜨는 창이 없다",
  // 화면이 스스로 하는 일
  "useChat.refresh": "주기적으로 다시 읽기", "useChat.refreshBots": "주기적으로 다시 읽기", "useChat.load": "고른 대화를 읽기", "useChat.say": "안내를 띄우는 안쪽 동작", "useChat.reset": "PC가 바뀌었을 때 앞 PC의 채팅 걷기",
  "useNativeBots.refresh": "주기적으로 다시 읽기", "useNativeBots.forget": "PC가 바뀌었을 때 비우기",
  "useFiles.settle": "읽은 폴더의 정식 경로로 맞추기",
  "useViewer.forget": "지우거나 옮긴 파일을 목록에서 빼기",
  "useYouTube.setTitle": "읽은 제목 채우기", "useYouTube.reset": "창을 닫을 때 비우기",
  "useUI.setCustomImages": "저장해 둔 사진을 시작할 때 읽기",
  // 휴대폰에 그 조작이 없는 것
  "useFiles.selectRange": "Shift+누르기. 「여러 개 고르기」로 하나씩 더한다(files.pick)",
  "useFiles.togglePreview": "옆의 미리 보기 칸을 여닫기. 모바일은 파일을 누르면 오른쪽 패널에 늘 보인다(files.look)",
  "useFiles.setColumns": "열의 폭 끌기. 좁은 화면의 목록은 한 줄에 이름과 내용을 함께 보인다",
};
