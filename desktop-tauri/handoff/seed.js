(async () => {
  if (localStorage.length || (await indexedDB.databases()).length) throw Error("fixture must be empty");
  localStorage.setItem(
    "relay-chat-drafts-v1",
    JSON.stringify({ test: { text: "합성 초안", at: Date.now(), files: [], links: [] } }),
  );
  localStorage.setItem("relay-theme", "light");
  localStorage.setItem("relay-wallpaper", JSON.stringify({ kind: "custom", id: "custom" }));
  localStorage.setItem("other-key", "skip");
  const image = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ZkAAAAASUVORK5CYII="),
    (c) => c.charCodeAt(0),
  );
  await new Promise((resolve, reject) => {
    const req = indexedDB.open("relay-desktop", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("wallpaper");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction("wallpaper", "readwrite");
      tx.objectStore("wallpaper").add(new Blob([image], { type: "image/png" }), "custom");
      tx.oncomplete = () => {
        req.result.close();
        resolve();
      };
      tx.onabort = () => reject(tx.error);
    };
  });
  return true;
})();
