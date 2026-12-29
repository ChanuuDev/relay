import { currentPlace, followInstall, markReturn, modeLabel, useInstall } from "./lib/install";
import { setupFontSize } from "./lib/font-size";

/* 휴대폰 설치 안내(/mobile/install). Relay 화면과 따로 떠서 로그인하지 않은 사람도 볼 수 있고, 여기서 설치한 앱은 /에서 시작한다.
   글은 모두 public/install.html에 있고, 이 스크립트는 지금 기기에 맞는 것만 보인다. 설치 창은 사람이 단추를 누를 때만 띄운다. */
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const place = currentPlace();
setupFontSize();
let note = "";

function render() {
  const { mode, standalone, installed, prompt, dismissed } = useInstall.getState();
  const now = standalone ? "app" : installed ? "done" : prompt ? "ready" : place;
  for (const part of Array.from(document.querySelectorAll<HTMLElement>("[data-for]"))) part.hidden = part.dataset.for !== now;
  $("main").dataset.state = now;
  $("#install-run").hidden = now !== "ready";
  $("#install-copy").hidden = now !== "inapp";
  $("#install-mode").textContent = modeLabel(mode);
  $("#install-note").textContent = note || (dismissed ? "설치하지 않았습니다. 언제든 다시 할 수 있습니다." : "");
}

$("#install-run").addEventListener("click", () => void useInstall.getState().install());
$("#install-copy").addEventListener("click", () => void navigator.clipboard.writeText(location.href)
  .then(() => { note = "주소를 복사했습니다."; }, () => { note = "주소를 복사하지 못했습니다. 주소창에서 직접 복사해 주세요."; }).then(render));
for (const link of Array.from(document.querySelectorAll('a[href="/"]'))) link.addEventListener("click", markReturn);
useInstall.subscribe(render);
followInstall();
render();
