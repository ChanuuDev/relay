(() => {
  if (window !== top) return;
  // HTTP 화면의 CSP를 유지하고 WebView2 메시지 하나로 요청과 파일 객체를 전달한다.
  const key = __INVOKE_KEY__;
  Object.defineProperty(window.__TAURI_INTERNALS__, "postMessage", {
    value({ cmd, callback, error, payload, options }) {
      const message = JSON.stringify({
        cmd,
        callback,
        error,
        payload,
        options: { customProtocolIpcBlocked: true },
        __TAURI_INVOKE_KEY__: key,
      });
      if (cmd === "receive_drop" && options?.files?.length) {
        window.chrome.webview.postMessageWithAdditionalObjects(message, options.files);
      } else {
        window.ipc.postMessage(message);
      }
    },
  });
})();
