import { useQuery } from "@tanstack/react-query";
import { DEVICE_PATH, type ChatSpace, type ChatSpacesResponse } from "@relay/core";
import { browserMode } from "./browser-mode";
import { getJson, peerPath, peerRef } from "./files";
import type { PcInfo } from "./remote-api";

/* 같은 사용자의 다른 PC. 원격 서버가 기기 목록과 지금 연결돼 있는지를 알려 주고, 파일은 그 PC로 중계한다(src/remote/web.ts·remote-api.ts). */

const RETRY_MS = 15_000;

/** 이 사용자의 PC 목록. 꺼져 있던 PC가 붙거나 끊긴 것을 따라가도록 되풀이해 읽는다. */
export const usePcs = (enabled = true, refetchInterval = RETRY_MS) => useQuery({
  queryKey: ["relay", "/api/v1/pcs"], enabled, refetchInterval, retry: false, staleTime: 5_000,
  queryFn: async ({ signal }) => (await getJson<{ items: PcInfo[] }>("/api/v1/pcs", signal)).items,
});

export type PcOf = { id: string; /** 이름을 아직 모르면 null */ name: string | null; /** 기기 목록을 읽었는데 거기에 없다 */ missing: boolean };
/** 경로가 다른 PC의 것이면(`peer:`) 그 PC, 아니면 null이다. */
export function usePcOf(path: string | null): PcOf | null {
  const id = path === null ? null : peerPath(path)?.device ?? null, { data } = usePcs(id !== null, 60_000), found = data?.find((item) => item.id === id);
  return id === null ? null : { id, name: found?.name ?? null, missing: data !== undefined && !found };
}

/** 다른 PC의 스페이스인가. 저장소는 그 PC만 아는 폴더를 경로 대신 참조로 준다. */
export const awaySpace = (space: Pick<ChatSpace, "workDir">) => Boolean(space.workDir?.startsWith(DEVICE_PATH));
/** 작업 폴더의 경로를 바로 아는 스페이스인가. 다른 PC의 것은 그 PC에 물어야 안다. */
export const knownFolder = (space: ChatSpace) => space.workDir !== null && !space.workDirIssue && !awaySpace(space);
/** 바로 아는 작업 폴더들. 브라우저로 연 화면에는 「이 PC」가 없다. 답한 PC를 늘 붙여, 같은 경로를 가진 다른 PC의 저장소가 섞이지 않게 한다. */
export const foldersOf = (spaces: readonly ChatSpace[]) => spaces.filter(knownFolder).map((space) => (browserMode ? peerRef(space.deviceId, space.workDir!) : space.workDir!));

export type SpaceFolder = {
  /** 이 스페이스가 다른 PC의 것이면 그 PC. 이름을 아직 모르면 name이 null이다. */
  pc: { name: string | null; online: boolean } | null;
  /** 파일을 읽을 폴더. 다른 PC의 폴더면 `peer:` 표기다. */
  root: string | null;
  loading: boolean; message: string | null; retry: (() => void) | null;
};

/** 스페이스의 파일을 볼 폴더. 다른 PC의 스페이스면 실제 경로를 그 PC에 묻는다. */
export function useSpaceFolder(space: ChatSpace): SpaceFolder {
  const away = awaySpace(space);
  const pcs = usePcs(away);
  const found = pcs.data?.find((item) => item.id === space.deviceId);
  const folder = useQuery({
    queryKey: ["relay", "space-folder", space.deviceId, space.id, space.workDir], enabled: away && Boolean(found?.online), retry: false, staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { items } = await getJson<ChatSpacesResponse>(`/api/v1/pcs/${encodeURIComponent(space.deviceId)}/chats/spaces`, signal);
      const mine = items.find((item) => item.id === space.id);
      if (!mine?.workDir || awaySpace(mine)) throw new Error("그 PC에서 작업 폴더를 찾지 못했습니다. 스페이스 설정에서 작업 폴더를 확인해 주세요.");
      if (mine.workDirIssue) throw new Error(mine.workDirIssue.message);
      return mine.workDir;
    },
  });
  if (!away) return { pc: null, root: space.workDirIssue ? null : space.workDir, loading: false, retry: null, message: space.workDirIssue?.message ?? (space.workDir ? null : "스페이스에 작업 폴더를 지정하세요.") };
  const pc = { name: found?.name ?? null, online: Boolean(found?.online) };
  const retry = () => { void pcs.refetch(); if (found?.online) void folder.refetch(); };
  // 한 번 읽은 폴더는 목록을 다시 읽는 사이에도 그대로 둔다.
  if (found?.online && folder.data) return { pc, root: peerRef(space.deviceId, folder.data), loading: false, message: null, retry: null };
  const message = pcs.data ? !found ? "이 스페이스의 PC가 기기 목록에 없습니다."
    : !found.online ? `${found.name}에 연결할 수 없습니다. 그 PC에서 Relay를 켜면 파일이 보입니다.` : folder.error?.message ?? null
    : pcs.error?.message ?? null;
  return { pc, root: null, loading: message === null, message, retry: message === null ? null : retry };
}
