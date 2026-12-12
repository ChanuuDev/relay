import { RelayError, invalid } from "./errors.js";

/* 저장 위치를 옮길 때 데이터 API와 PC가 함께 쓰는 계약. 어느 DB가 어느 프로필의 몇 번째 세대를 맡는지 서로 확인한다. */

export const STORAGE_DOMAINS = ["general", "chat"] as const;
export type StorageDomain = (typeof STORAGE_DOMAINS)[number];
export const STORAGE_STATES = ["prepared", "active", "frozen"] as const;
export type StorageBinding = { domain: StorageDomain; storeId: string; epoch: number; state: (typeof STORAGE_STATES)[number] };
export type StorageInfo = { schemaVersion: 1; backendId: string; migrations: number; bindings: StorageBinding[] };

/** 쓰기 요청이 자기 저장 프로필을 밝히는 헤더(`<storeId>/<epoch>`). */
export const STORE_HEADER = "x-relay-store";
export type StoreRef = { storeId: string; epoch: number };
export const storeRefText = (ref: StoreRef) => `${ref.storeId}/${ref.epoch}`;
export function parseStoreRef(value: string): StoreRef {
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]{2,79})\/([1-9]\d{0,14})$/.exec(value);
  if (!match) throw new RelayError("INVALID_ARGUMENT", "저장 프로필 헤더가 올바르지 않습니다.");
  return { storeId: match[1]!, epoch: Number(match[2]) };
}

export function parseStorageBinding(value: unknown): StorageBinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("요청 본문이 객체여야 합니다.");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!["domain", "storeId", "epoch", "state"].includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  if (!(STORAGE_DOMAINS as readonly unknown[]).includes(raw.domain)) invalid(`domain: ${STORAGE_DOMAINS.join("·")} 가운데 하나여야 합니다.`);
  if (!(STORAGE_STATES as readonly unknown[]).includes(raw.state)) invalid(`state: ${STORAGE_STATES.join("·")} 가운데 하나여야 합니다.`);
  const ref = parseStoreRef(`${String(raw.storeId)}/${String(raw.epoch)}`);
  return { domain: raw.domain as StorageDomain, state: raw.state as StorageBinding["state"], ...ref };
}
