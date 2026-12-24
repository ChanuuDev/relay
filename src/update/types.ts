import type { Offer } from "../release/offer";

/* 업데이트 화면이 주고받는 모양. 서버(src/update/api.ts)와 브라우저 모드(src/web/lib/web-update.ts)가 같은 모양으로 답한다. */

export const UPDATE_PATH = "/api/v1/update";

/** 창 하나가 알리는 지금 상태 */
export interface WindowReport {
  id: string;
  /** desktop: 통합 창 · mobile: 휴대폰 화면 · popout: 앱 하나만 띄운 창 */
  shell: "desktop" | "mobile" | "popout";
  /** 앱 창이면 그 앱의 이름. 어느 창이 바쁜지 알릴 때 쓴다. */
  app: string | null;
  visible: boolean;
  /** 마지막으로 초점을 받은 시각(밀리초). 한 번도 없으면 0 */
  focusedAt: number;
  /** 지금 화면을 바꾸면 잃는 일(보내는 중, 저장하지 않은 글). 없으면 null */
  held: string | null;
}

export interface UpdateView {
  schemaVersion: 1;
  /** device: 이 PC에 깔린 Relay를 바꾼다 · web: 이 브라우저의 화면만 바꾼다 · off: 확인하지 않는다(시험 환경, 개발 산출물) */
  scope: "device" | "web" | "off";
  installed: { cli: string | null; app: string | null; web: string | null };
  /** 지금 답하는 서버의 화면 빌드. approved면 공개된 파일이라(사용자가 이 기기에서 설치했다) 열린 화면이 스스로 새로 고쳐도 된다. */
  server: { build: string; approved: boolean };
  /** 마지막으로 목록을 확인한 시각 */
  checkedAt: string | null;
  checking: boolean;
  /** 켜져 있는 동안 다시 보는 간격(분). 간격을 고를 수 없는 옛 서버는 답하지 않는다. */
  every?: number;
  /** 마지막 확인이 실패한 까닭 */
  problem: string | null;
  offer: Offer | null;
  /** 이 릴리스의 알림을 ×로 닫았다. 설정의 표시는 남는다. */
  closed: boolean;
}
/** 상태를 알린 창이 받는 답. notice면 이 창이 알림을 보일 차례다. */
export interface BeatAnswer extends UpdateView {
  /** 자동 설치 전에 이 PC의 다른 창에도 미저장 작업이 없는지 확인한다. */
  windowsReady?: boolean;
  notice: boolean;
  /** 이 릴리스를 처음 보이는 것이라 화면 읽기 도구에도 알린다 */
  announce: boolean;
  /** 다른 창이 아직 알림을 내리지 않았다. 곧 다시 묻는다. */
  wait: boolean;
}

export type UpdateAction =
  | { action: "beat"; window: WindowReport }
  | { action: "leave"; id: string }
  | { action: "check" }
  | { action: "online" }
  | { action: "every"; minutes: number }
  | { action: "close"; release: string }
  | { action: "fold"; release: string };
