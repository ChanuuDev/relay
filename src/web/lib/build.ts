/* 이 화면의 빌드. 서버가 새 빌드로 다시 떴으면 화면도 새로 고친다. */

/** 이 화면이 받은 빌드. 서버가 HTML에 심는다(자리표시자 그대로면 비교하지 않는다). */
export const pageBuild = document.querySelector<HTMLMetaElement>('meta[name="relay-build"]')?.content ?? "";
const RELOADED_KEY = "relay-reloaded-build";

/** 서버가 이 화면과 다른 빌드로 떠 있는가. */
export const isOutdated = (serverBuild: string | undefined) => Boolean(serverBuild && pageBuild && !pageBuild.startsWith("%") && serverBuild !== pageBuild);

/** 같은 빌드로는 한 번만 새로 고친다(보관본과 서버가 엇갈려도 새로 고침이 되풀이되지 않게). */
export function reloadFor(build: string, force = false) {
  try { if (!force && sessionStorage.getItem(RELOADED_KEY) === build) return false; sessionStorage.setItem(RELOADED_KEY, build); } catch { /* 저장소가 없어도 한 번은 새로 고친다. */ }
  location.reload();
  return true;
}
