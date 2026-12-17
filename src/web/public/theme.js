/* 첫 페인트 전에 테마를 적용한다. CSP가 인라인 스크립트를 막으므로 별도 자산으로 동기 로드한다. */
(function () {
  var root = document.documentElement, dark = true;
  try {
    var t = localStorage.getItem("relay-theme");
    dark = t === "light" ? false : t === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : true;
    // 주색·강조색(lib/palette.ts). 모르는 이름이면 맞는 규칙이 없어 기본값으로 보인다.
    root.dataset.primary = localStorage.getItem("relay-primary") || "blue";
    root.dataset.highlight = localStorage.getItem("relay-highlight") || "cyan";
    // 모바일의 투명도 줄이기(lib/view-mode.ts).
    root.toggleAttribute("data-solid", localStorage.getItem("relay-solid") === "on");
  } catch (e) {}
  root.classList.toggle("dark", dark);
  root.classList.toggle("light", !dark);
  root.style.colorScheme = dark ? "dark" : "light";
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute("content", dark ? "#111113" : "#f3f3f5");
  // iOS는 글자가 16px보다 작은 입력 칸에 들어가면 화면을 키워 버리고 되돌리지 않는다. 캔버스의 작은 칸도 배율은 캔버스가 정하므로 막는다(손가락 확대는 그대로 된다).
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
    var view = document.querySelector('meta[name="viewport"]');
    if (view) view.content += ", maximum-scale=1";
    // 설치 안내를 거치지 않고 일반 주소를 바로 홈 화면에 추가해도 모바일 아이콘(B4 Azure)이 쓰이게 한다. iOS는 추가하는 순간의 이 링크를 읽는다.
    var touch = document.querySelector('link[rel="apple-touch-icon"]');
    if (touch) touch.href = "/icons/mobile/apple-touch-180.png";
  }
  // 시험 환경의 화면은 색과 이름이 다르다(서버가 relay-environment를 채운다). 아래에서 매니페스트를 바꾸지 않게 여기서 끝낸다.
  var environment = document.querySelector('meta[name="relay-environment"]');
  if (environment && environment.content === "staging") {
    root.dataset.environment = "staging";
    var links = { icon: "/icons/stage/app-192.png", "apple-touch-icon": "/icons/stage/apple-touch-180.png", manifest: "/stage.webmanifest" };
    for (var rel in links) { var found = document.querySelector('link[rel="' + rel + '"]'); if (found) { found.removeAttribute("type"); found.href = links[rel]; } }
    document.querySelectorAll('meta[name="apple-mobile-web-app-title"], meta[name="application-name"]').forEach(function (meta) { meta.content = "Relay 시험"; });
    return;
  }
  // 휴대폰 홈 화면에서 시작한 앱에는 설치할 때 쓴 매니페스트를 이어 준다(기존 전체화면 설치도 독립 창으로 갱신되도록).
  if ((matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches) && matchMedia("(pointer: coarse)").matches) {
    var link = document.querySelector('link[rel="manifest"]');
    if (link) link.href = "/mobile.webmanifest";
  }
})();
