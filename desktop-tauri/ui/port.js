const $ = (id) => document.getElementById(id);
// 운영 앱(windows)·자동 시험용 미리보기(trial)·시험 환경의 앱(none)에서 다른 안내만 남긴다.
const app = window.relayApp ?? { name: "Relay Preview", startup: "trial" };
if (app.startup === "none") document.querySelector(".logo").src = "stage.png";
document.querySelectorAll("[data-mode]").forEach((part) => (part.hidden = !part.dataset.mode.split(" ").includes(app.startup)));
document.querySelectorAll("[data-app-name]").forEach((part) => (part.textContent = app.name));
const invoke = (action, enabled) => window.__TAURI_INTERNALS__.invoke("manage_server", { action, enabled });
let before = window.initialPort;
let busy = false,
  generation = 0,
  timer;
let last;
let remoteSelected = false;

function chatStorage(state) {
  const saved = state.connection;
  $("chat-storage").hidden = !saved || !state.remote || !remoteSelected;
  if ($("chat-storage").hidden) return;
  const central = state.chatStorage === "central-postgres";
  const restart = saved.chat === "central-postgres" && !state.chatStorage;
  const locked = saved.profile && !restart;
  const reason = !state.reachable ? "원격 서버에 다시 연결한 뒤 적용하세요."
    : !state.idle ? "봇 작업이 끝나면 적용할 수 있습니다."
    : state.pending !== 0 || state.failed !== 0 ? "전송 대기와 실패 항목을 먼저 확인하세요." : "";
  $("chat-location").textContent = central ? "중앙 서버" : restart ? "재시작 필요" : "이 PC";
  $("chat-location").dataset.state = central ? "ok" : "";
  $("chat-enable").hidden = central || locked;
  $("chat-enable").disabled = Boolean(reason);
  $("chat-enable").textContent = restart ? "다시 시작해 적용" : "중앙 채팅 사용";
  $("chat-note").textContent = central ? "중앙 서버에 채팅을 저장합니다. 채팅 공유를 켠 다른 PC의 봇도 사용할 수 있습니다."
    : locked ? "저장 위치를 바꾸려면 이 PC의 채팅과 봇을 먼저 이관하세요."
    : reason || (restart ? "중앙 채팅 설정이 저장됐습니다. 이 PC의 Relay 서버를 다시 시작하면 적용됩니다."
    : "다른 PC와 채팅을 공유하려면 중앙 채팅을 켜세요. 이 PC에 채팅이나 봇이 있으면 먼저 이관해야 합니다. 적용 시 이 PC의 Relay 서버가 다시 시작됩니다.");
}

function connection(state) {
  const saved = state.connection;
  const locked = saved?.profile;
  const changed = last?.remote !== state.remote || last?.connection?.url !== saved?.url ||
    last?.connection?.deviceName !== saved?.deviceName;
  if (changed) {
    remoteSelected = state.remote;
    $("url").value = saved?.url || "";
    $("device").value = saved?.deviceName || "내 PC";
    $("token").value = "";
  }
  $("storage").hidden = !state.canRegister || (!saved && !state.owned);
  if (saved) $("storage").open = true;
  $("pick-local").setAttribute("aria-pressed", String(!remoteSelected));
  $("pick-remote").setAttribute("aria-pressed", String(remoteSelected));
  chatStorage(state);
  $("address").hidden = !saved;
  $("url").required = Boolean(saved);
  $("url").readOnly = $("device").readOnly = Boolean(locked);
  $("remote-form").hidden = saved ? !remoteSelected || (locked && !state.remote) : state.remote;
  $("remote-tools").hidden = !state.remote || (saved && (remoteSelected || locked));
  $("connect").textContent = locked ? "토큰 확인 후 저장" : "연결 확인 후 저장";
  let note = "이 PC에 자료를 저장합니다. 서버 주소와 토큰을 입력하려면 원격을 선택하세요.";
  if (locked && remoteSelected !== state.remote) {
    note = "PostgreSQL 저장 위치를 바꾸려면 relay storage plan으로 자료 이관을 먼저 준비하세요.";
  } else if (remoteSelected || !saved) {
    note = locked ? "기기와 저장 위치를 유지하고 API 토큰을 갱신합니다."
      : state.remote ? "연결 정보를 바꾸려면 토큰을 다시 입력하세요."
      : "이 기기를 등록하고 원격 저장을 시작합니다. 기존 로컬 자료는 전송하지 않습니다.";
  } else if (state.remote) {
    note = "원격 연결 정보를 지우고 이 PC에 저장된 자료를 엽니다. 서버에 있는 자료는 그대로 유지됩니다.";
  }
  if (!state.owned && (!$("remote-form").hidden || !$("remote-tools").hidden)) {
    note += " 적용하면 외부에서 시작한 이 PC의 Relay 서버가 다시 시작됩니다.";
  }
  $("connection-note").textContent = note;
}

for (const remote of [false, true]) {
  $(remote ? "pick-remote" : "pick-local").addEventListener("click", () => {
    if (busy || !last || remoteSelected === remote) return;
    remoteSelected = remote;
    $("token").value = "";
    $("storage-result").textContent = "";
    connection(last);
    if (remote && !$("remote-form").hidden) $("url").focus();
  });
}

function display(state) {
  if (last?.remote !== state.remote) {
    $("summary").textContent = "";
    $("migrate").hidden = true;
  }
  connection(state);
  last = state;
  if (before !== state.port || !$("port").value) $("port").value = state.port;
  before = state.port;
  $("current").textContent = "Relay " + state.version + " · 포트 " + before;
  const offline = state.remote && !state.reachable;
  $("health").dataset.state = offline ? "fail" : "ok";
  $("health").textContent = offline ? "원격 연결 끊김" : "연결됨";
  $("mode").textContent =
    (state.remote ? "원격 저장" : "이 PC에 저장") +
    (state.owned ? " · 이 앱이 시작한 서버" : " · 외부에서 시작한 서버") +
    (state.owned && !state.idle ? " · 봇 작업 확인 전까지 서버 변경 보류" : "");
  $("restart").textContent = state.owned ? "서버 다시 시작" : "외부 서버 다시 연결";
  $("queue").hidden = !state.remote;
  $("counts").textContent = "전송 대기 " + (state.pending ?? "—") + "건 · 실패 " + (state.failed ?? "—") + "건";
  $("flush").disabled = !state.pending;
  $("tray").checked = state.tray;
  $("keepServerRunning").checked = state.keepServerRunning;
  $("startup").checked = state.startup;
  $("port-form").hidden = !state.owned || state.remote;
}
function unavailable() {
  $("storage").hidden = true;
  $("health").dataset.state = "fail";
  $("health").textContent = "확인 실패";
  $("mode").textContent = "서버 연결을 확인하세요.";
  $("queue").hidden = $("port-form").hidden = true;
}
function schedule() {
  clearTimeout(timer);
  if (!document.hidden && !busy) timer = setTimeout(refresh, 5000);
}
async function refresh() {
  if (busy) return;
  const token = ++generation;
  try {
    const state = await invoke("status");
    if (token === generation) display(state);
  } catch {
    if (token === generation) unavailable();
  } finally {
    if (token === generation) schedule();
  }
}
async function run(action) {
  if (busy) return;
  busy = true;
  ++generation;
  clearTimeout(timer);
  const controls = document.querySelectorAll("button,input");
  controls.forEach((c) => (c.disabled = true));
  const storage = ["remote", "local", "preview", "migrate"].includes(action);
  const result = action === "centralChat" ? $("chat-result") : storage ? $("storage-result") : $("result");
  if (storage) $("chat-result").textContent = "";
  result.dataset.state = "";
  result.textContent = action === "remote" ? "처리 중입니다. 서버 연결과 기기 등록을 확인하고 있습니다."
    : action === "centralChat" ? "채팅 저장소를 확인하고 이 PC의 Relay 서버를 다시 시작합니다."
    : action === "port" ? "새 서버와 창을 확인하고 있습니다." : "처리 중입니다.";
  if (storage) $("migrate").hidden = true;
  let state;
  try {
    if (action === "preview" || action === "migrate") {
      $("summary").textContent = "";
      const c = await invoke(action);
      $("summary").textContent =
        `세션 ${c.sessions}건 · 이력 ${c.updates}건 · 메모 ${c.notes}건 · 계산 ${c.calculations}건 · 이미지 ${c.images}건`;
      const empty = Object.values(c).every((n) => n === 0);
      $("migrate").hidden = action !== "preview" || empty;
      result.textContent =
        action === "migrate" ? "이관을 완료했습니다." : empty ? "이관할 자료가 없습니다." : "전송할 항목을 확인하세요.";
      return;
    }
    if (action === "hooks" || action === "skills") {
      const report = await invoke(action);
      const name = action === "hooks" ? "훅과 스킬" : "스킬";
      $("result").textContent =
        name +
        " · 설치 및 갱신 " +
        report.changed +
        "건 · 동일 " +
        report.unchanged +
        "건 · 건너뜀 " +
        report.skipped +
        "건" +
        (report.skipped ? " · " + report.conflicts.join(", ") + "의 기존 파일과 쓰기 권한을 확인하세요." : "");
      return;
    }
    if (action === "port") {
      const next = $("port").valueAsNumber;
      await window.__TAURI_INTERNALS__.invoke("change_port", { before, next });
      before = next;
      $("current").textContent = "현재 포트 " + before;
    } else if (action === "remote") {
      const input = { deviceName: $("device").value.trim(), token: $("token").value.trim() };
      if (last.connection) input.url = $("url").value.trim();
      $("token").value = "";
      state = await window.__TAURI_INTERNALS__.invoke("manage_server", { action, input });
    } else state = await invoke(action, $(action)?.checked);
    const messages = {
      centralChat: "중앙 채팅을 적용했습니다.",
      remote: last?.remote ? "원격 연결 정보를 저장했습니다." : "원격 저장으로 전환했습니다.",
      local: "이 PC에 저장하도록 전환했습니다.",
      port: "포트를 변경했습니다.",
      restart: state?.owned ? "서버를 다시 시작했습니다." : "외부 서버에 다시 연결했습니다.",
      tray: "닫기 동작을 저장했습니다.",
      keepServerRunning: "종료 시 서버 설정을 저장했습니다.",
      quit: "종료를 요청했습니다.",
      startup: "시작 설정을 저장했습니다.",
      status: "상태를 갱신했습니다.",
      flush: state?.pending
        ? "전송 대기 항목이 남았습니다. 연결 상태를 확인하세요."
        : state?.failed
          ? "전송에 실패한 항목이 있습니다."
          : "전송 대기열이 비었습니다.",
    };
    result.textContent = messages[action] ?? "";
    result.dataset.state = "ok";
  } catch (error) {
    result.dataset.state = "fail";
    result.textContent = typeof error === "string" ? error : "작업을 완료하지 못했습니다.";
    if (last && ["tray", "startup", "keepServerRunning"].includes(action)) $(action).checked = last[action];
  } finally {
    controls.forEach((c) => (c.disabled = false));
    busy = false;
    if (state) {
      display(state);
      schedule();
    } else void refresh();
  }
}
$("port").value = before;
$("remote-form").addEventListener("input", () => { $("storage-result").textContent = ""; });
$("storage").addEventListener("toggle", () => {
  if (!$("storage").open) $("token").value = "";
});
$("remote-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void run("remote");
});
$("port-form").hidden = true;
$("port-form").addEventListener("submit", (e) => {
  e.preventDefault();
  void run("port");
});
$("tray").addEventListener("change", () => void run("tray"));
$("keepServerRunning").addEventListener("change", () => void run("keepServerRunning"));
$("startup").addEventListener("change", () => void run("startup"));
addEventListener("relay:startup-changed", refresh);
document
  .querySelectorAll("[data-action]")
  .forEach((b) => b.addEventListener("click", () => void run(b.dataset.action)));
document.addEventListener("visibilitychange", () => {
  clearTimeout(timer);
  if (!document.hidden) void refresh();
});
window.addEventListener("pagehide", () => {
  ++generation;
  clearTimeout(timer);
});
void refresh();
