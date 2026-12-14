const form = document.querySelector("form");
const port = document.querySelector("#port");
const button = document.querySelector("button");
const result = document.querySelector("#result");
const current = document.querySelector("#current");
let before = window.initialPort;
function show() {
  current.textContent = "현재 포트 " + before;
  port.value = before;
}
show();
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  const next = port.valueAsNumber;
  button.disabled = port.disabled = true;
  result.textContent = "새 서버와 창을 확인하고 있습니다.";
  try {
    await window.__TAURI_INTERNALS__.invoke("change_port", { before, next });
    before = next;
    show();
    result.textContent = "포트를 변경했습니다.";
  } catch (reason) {
    result.textContent = typeof reason === "string" ? reason : "포트를 변경하지 못했습니다.";
  } finally {
    button.disabled = port.disabled = false;
  }
});
