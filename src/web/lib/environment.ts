import { environmentConflict, type RelayEnvironment } from "@relay/core";

/** 이 화면을 내려준 쪽의 환경. 로컬 서버(assets.ts의 pageFor)나 호스팅 nginx가 HTML에 적어 둔다. 비어 있으면 운영이다. */
export const pageEnvironment: RelayEnvironment = typeof document !== "undefined" && document.querySelector<HTMLMetaElement>('meta[name="relay-environment"]')?.content === "staging" ? "staging" : "production";

/** 이 화면이 그 서버에 로그인 정보를 보내면 안 되는 까닭. 보내도 되면 null. */
export const serverConflict = (health: unknown) => environmentConflict(pageEnvironment, health);
