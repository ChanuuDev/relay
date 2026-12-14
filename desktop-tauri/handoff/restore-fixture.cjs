// 시험 프로필에만 있는 초기 합성 자료를 사용한다.
module.exports = async (page, step) => {
  const fixture = (step) => {
    const key = "relay-chat-drafts-v1";
    const drafts = JSON.parse(localStorage.getItem(key) || "{}");
    if (localStorage.getItem("other-key") !== "skip") throw Error("fixture");
    if (step === "conflict") {
      if (drafts.test.text !== "합성 초안") throw Error("fixture");
      drafts.test.text = "Electron에서 수정";
      drafts.local = { text: "기존 창", files: [], links: [], at: Date.now() };
      localStorage.setItem(key, JSON.stringify(drafts));
      localStorage.setItem("relay-highlight", "green");
    } else if (step === "resolve") {
      if (drafts.test.text !== "Electron에서 수정" || drafts.newer || localStorage.getItem("relay-theme") !== "light")
        throw Error("conflict");
      delete drafts.test;
      localStorage.setItem(key, JSON.stringify(drafts));
    } else if (step === "verify") {
      if (
        drafts.test ||
        drafts.newer.text !== "새 창" ||
        drafts.local.text !== "기존 창" ||
        localStorage.getItem("relay-theme") !== "dark" ||
        localStorage.getItem("relay-highlight") !== "green" ||
        JSON.parse(localStorage.getItem("relay-wallpaper")).id !== "img-new"
      )
        throw Error("merge");
    } else throw Error("step");
    return true;
  };
  await page.executeJavaScript(`(${fixture})(${JSON.stringify(step)})`);
  if (step === "verify") {
    const ok = await page.executeJavaScript(`(async()=>{
      const db=await new Promise(resolve=>{const r=indexedDB.open("relay-desktop");r.onsuccess=()=>resolve(r.result)});
      const tx=db.transaction("wallpaper");
      const row=await new Promise(resolve=>{const r=tx.objectStore("wallpaper").get("img-new");r.onsuccess=()=>resolve(r.result)});
      db.close();
      return row?.name==="새 배경" && row.blob instanceof Blob && row.addedAt===42;
    })()`);
    if (!ok) throw Error("image");
  }
};
