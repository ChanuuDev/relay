(() => {
  const root = document.documentElement;
  if (!window.dispatchEvent(new Event("relay:preview-freeze", { cancelable: true }))) return false;
  if (window.__previewSaving !== false || root.inert || document.readyState !== "complete") return false;
  if (document.activeElement?.matches("input,textarea,[contenteditable=true]") && document.hasFocus()) return false;
  root.inert = true;
  root.dataset.transfer = "checking";
  (async () => {
    const entries = await indexedDB.databases();
    for (const entry of entries) {
      if (entry.name !== "relay-desktop") return false;
      const empty = await new Promise((resolve) => {
        const request = indexedDB.open(entry.name);
        request.onerror = () => resolve(false);
        request.onsuccess = () => {
          const db = request.result;
          try {
            const count = db.transaction("wallpaper").objectStore("wallpaper").count();
            count.onsuccess = () => resolve(count.result === 0);
            count.onerror = () => resolve(false);
          } catch {
            resolve(false);
          } finally {
            db.close();
          }
        };
      });
      if (!empty) return false;
    }
    return true;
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
