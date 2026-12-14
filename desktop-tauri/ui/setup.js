const form = document.querySelector("form");
const port = document.querySelector("#port");
const button = form.querySelector("button");
const error = document.querySelector("#error");
port.value = window.initialPort;
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = port.disabled = true;
  button.textContent = "서버 확인 중…";
  error.hidden = true;
  try {
    await window.__TAURI_INTERNALS__.invoke("start_local", { port: port.valueAsNumber });
  } catch (reason) {
    error.textContent = typeof reason === "string" ? reason : "서버를 시작하지 못했습니다.";
    error.hidden = false;
    button.disabled = port.disabled = false;
    button.textContent = "시험 서버 열기";
    port.focus();
  }
});
