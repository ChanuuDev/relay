const form = document.querySelector("form");
const field = (id) => document.getElementById(id);
const port = field("port");
const button = field("start");
const error = field("error");
const remote = field("remote");
const verify = field("verify");
const statusLine = field("registration");
const inputs = [field("url"), field("device"), field("token")];
const invoke = (cmd, payload) => window.__TAURI_INTERNALS__.invoke(cmd, payload);
const input = () => ({ url: inputs[0].value, deviceName: inputs[1].value, token: inputs[2].value });
let revision = 0;
let verified = false;
let checking = false;
let saving = false;
port.value = window.initialPort;
field("choice").hidden = !window.remoteTrial;

function render() {
  field("credentials").hidden = !remote.checked;
  for (const control of inputs) control.disabled = !remote.checked || saving;
  port.disabled = remote.disabled = saving;
  button.disabled = saving || checking || (remote.checked && !verified);
  verify.disabled = checking || saving;
  button.textContent = saving ? "서버 확인 중…" : remote.checked ? "설정 저장하고 열기" : "시험 서버 열기";
}
function fail(reason) {
  error.textContent = typeof reason === "string" ? reason : "작업을 완료하지 못했습니다.";
  error.hidden = false;
}
render();
for (const control of [remote, ...inputs])
  control.addEventListener("input", () => {
    if (control === remote && remote.checked && !inputs[1].value) {
      inputs[1].value = window.defaultDeviceName || "내 PC";
    }
    verified = false;
    error.hidden = true;
    statusLine.textContent = checking ? "입력이 바뀌었습니다. 다시 확인하세요." : "";
    invoke("revise_remote", { revision: ++revision }).catch(fail);
    render();
  });
verify.addEventListener("click", async () => {
  if (checking || saving || !form.reportValidity()) return;
  const requested = revision;
  checking = true;
  verified = false;
  error.hidden = true;
  statusLine.textContent = "연결과 기기 등록을 확인하고 있습니다.";
  render();
  try {
    const created = await invoke("verify_remote", { input: input(), revision: requested });
    if (revision !== requested) return;
    verified = true;
    statusLine.textContent = created
      ? "기기를 등록했습니다. 설정은 아직 저장되지 않았습니다."
      : "이미 등록된 기기입니다. 설정은 아직 저장되지 않았습니다.";
  } catch (reason) {
    if (revision === requested) {
      statusLine.textContent = "";
      fail(reason);
    }
  } finally {
    checking = false;
    render();
  }
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  saving = true;
  render();
  error.hidden = true;
  try {
    const payload = { port: port.valueAsNumber };
    if (remote.checked) await invoke("start_remote", { ...payload, input: input(), revision });
    else await invoke("start_local", payload);
  } catch (reason) {
    saving = false;
    render();
    fail(reason);
    port.focus();
  }
});
