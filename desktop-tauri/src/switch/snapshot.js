(() => {
  const allowed = new Set([
    "relay-theme",
    "relay-primary",
    "relay-highlight",
    "relay-font-size",
    "relay-view",
    "relay-solid",
    "relay-mobile-glass",
    "relay-wallpaper",
    "relay-desktop-v1",
    "relay-split-v1",
    "relay-dock-order",
    "relay-notes-view-v1",
    "relay-notes-mode",
    "relay-notes-leading",
    "relay-notes-code",
    "relay-notes-graph-v1",
    "relay-chat-v1",
    "relay.chat.activity-open",
    "relay-chat-commands",
    "relay-chat-drafts-v1",
    "relay-files-v1",
    "relay-calculator-v1",
    "relay-youtube-v1",
    "relay-office-building",
    "relay-mobile-app",
    "relay-mobile-visits",
    "relay-mobile-favorites",
    "relay-bp-view",
  ]);
  const result = {};
  for (const key of Object.keys(localStorage)) {
    if (
      key.includes("pending") ||
      key.startsWith("relay-web-") ||
      key.includes("credential") ||
      key === "relay-notes-v1"
    )
      return null;
    if (
      !allowed.has(key) &&
      !/^relay-popout-[a-z][a-z0-9-]{0,31}-v1$/.test(key) &&
      !/^relay-office-seats:(night|birch|oak)$/.test(key)
    )
      continue;
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    if (key === "relay-chat-drafts-v1" || key === "relay-wallpaper") {
      try {
        const value = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        if (key === "relay-chat-drafts-v1" && !Object.values(value).every((d) => d && typeof d.text === "string"))
          return null;
        if (key === "relay-wallpaper" && !["dynamic", "preset", "color", "custom"].includes(value.kind)) return null;
      } catch {
        return null;
      }
    }
    result[key] = raw;
  }
  return result;
})();
