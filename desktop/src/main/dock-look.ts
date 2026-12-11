import type { DockSettings } from "../shared/types";
import { isPopoutApp } from "./popout";

/* 독바 설정의 기본값과, 파일이나 화면에서 온 값을 거르는 곳. */

export const DOCK_DEFAULTS: Required<DockSettings> = {
  alwaysOnTop: true, autoHide: false, displayId: null, side: "bottom", align: "center", gap: 12,
  size: 48, magnify: 167, fill: 84, labels: true, dots: true, bounce: true, speed: "normal", stack: "grid", hidden: [],
};

const SWITCHES = ["alwaysOnTop", "autoHide", "labels", "dots", "bounce"] as const;
const RANGES = { gap: [0, 32], size: [32, 64], magnify: [100, 200], fill: [30, 100] } as const;
const CHOICES = { side: ["bottom", "top", "left", "right"], align: ["start", "center", "end"], speed: ["slow", "normal", "fast"], stack: ["grid", "list"] } as const;
const MAX_HIDDEN = 32;

/** 아는 키와 올바른 값만 남긴다. 숫자는 쓸 수 있는 범위로 자른다. */
export function cleanDock(value: unknown): DockSettings {
  if (!value || typeof value !== "object") return {};
  const from = value as Record<string, unknown>, clean: Record<string, unknown> = {};
  for (const key of SWITCHES) if (typeof from[key] === "boolean") clean[key] = from[key];
  for (const [key, [low, high]] of Object.entries(RANGES)) {
    const number = from[key];
    if (typeof number === "number" && Number.isFinite(number)) clean[key] = Math.round(Math.min(high, Math.max(low, number)));
  }
  for (const [key, choices] of Object.entries(CHOICES)) if ((choices as readonly unknown[]).includes(from[key])) clean[key] = from[key];
  if (from.displayId === null || (typeof from.displayId === "number" && Number.isFinite(from.displayId))) clean.displayId = from.displayId;
  if (Array.isArray(from.hidden)) clean.hidden = [...new Set(from.hidden.filter(isPopoutApp))].slice(0, MAX_HIDDEN);
  return clean;
}

export const dockSettingsOf = (saved?: DockSettings): Required<DockSettings> => ({ ...DOCK_DEFAULTS, ...saved });
