const { isDeepStrictEqual: equal } = require("node:util");

// Tauri가 비교한 복귀 자료를 전용 파이프로 받는다. 원문은 콘솔에 쓰지 않는다.
module.exports = async function restore(stream, page, before, snapshot) {
  let text = "";
  stream.setEncoding("utf8");
  for await (const part of stream) {
    text += part;
    if (text.length > 160 * 1024 * 1024) throw Error("size");
    if (text.endsWith("\n")) break;
  }
  if (!text) return false;
  const { settings, images } = JSON.parse(text);
  const read = () => page.executeJavaScript(snapshot);
  if (!equal(await read(), before)) throw Error("changed");
  const call = (method, ...args) =>
    page.executeJavaScript(
      `window.__relayWallpapers.${method}(...JSON.parse(${JSON.stringify(JSON.stringify(args))}))`,
    );
  if (!(await call("verify"))) throw Error("changed");
  images.sort((a, b) => (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0));
  const manifest = images.map((item) => item.meta);
  if (!equal(await call("inspect"), manifest)) {
    for (const { chunks, meta } of images) {
      for (const part of chunks) await call("append", part);
      await call("finish", meta);
    }
    if (!(await call("replace"))) throw Error("images");
  }
  if (!equal(await call("inspect"), manifest) || !equal(await read(), before)) throw Error("verify");
  if (process.env.RELAY_TRIAL_CHECKPOINT === "return-images") return false;
  const apply = (old, next) => {
    const keys = Array.from(new Set([...Object.keys(old), ...Object.keys(next)]));
    keys.sort((a, b) => Number(a === "relay-wallpaper") - Number(b === "relay-wallpaper"));
    if (keys.some((k) => localStorage.getItem(k) !== (old[k] ?? null))) return false;
    for (const key of keys) {
      if (old[key] === next[key]) continue;
      if (Object.hasOwn(next, key)) localStorage.setItem(key, next[key]);
      else localStorage.removeItem(key);
    }
    return true;
  };
  const args = JSON.stringify(JSON.stringify([before, settings]));
  return (await page.executeJavaScript(`(${apply})(...JSON.parse(${args}))`)) && equal(await read(), settings);
};
