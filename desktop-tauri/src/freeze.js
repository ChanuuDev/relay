(() => {
  const root = document.documentElement;
  if (!window.dispatchEvent(new Event("relay:preview-freeze", { cancelable: true }))) return false;
  if (window.__previewSaving !== false || root.inert || document.readyState !== "complete") return false;
  if (document.activeElement?.matches("input,textarea,[contenteditable=true]") && document.hasFocus()) return false;
  root.inert = true;
  root.dataset.transfer = "checking";
  (async () => {
    const entries = await indexedDB.databases();
    return entries.every(entry => entry.name === "relay-desktop" && entry.version === 1);
  })().then(
    (ok) => {
      root.dataset.transfer = ok ? "ready" : "blocked";
    },
    () => {
      root.dataset.transfer = "blocked";
    },
  );
  return true;
})();
