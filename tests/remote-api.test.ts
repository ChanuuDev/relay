import { describe, expect, test } from "bun:test";
import { forward, type Credentials, type PcInfo } from "../src/web/lib/remote-api";

// 브라우저로 원격 서버에 바로 붙은 화면: 채팅 요청을 어느 PC로 보내는가.
const pc = (id: string, more: Partial<PcInfo> = {}): PcInfo => ({ id, name: `${id}의 PC`, platform: "win32", lastSeenAt: null, online: true, chat: true, ...more });
let serial = 0;

function remote(items: PcInfo[], credentials: Partial<Credentials> = {}) {
  const sent: string[] = [];
  // 골라 둔 PC는 주소별로 잠깐 기억되므로 시험마다 다른 주소를 쓴다.
  const url = `https://relay-${serial += 1}.example`;
  const send = async (address: string) => {
    if (address === `${url}/api/v1/pcs`) return Response.json({ schemaVersion: 1, items });
    sent.push(address.slice(url.length));
    return Response.json({ schemaVersion: 1 });
  };
  const call = (route: string, only?: string, method = "GET", body: string | null = null) => forward(
    { url, token: "test", ...credentials } as Credentials,
    new URL(route, "https://screen.example"),
    method,
    new Headers({ ...(only ? { "X-Relay-Pc-Only": only } : {}), ...(body !== null ? { "Content-Type": "application/json" } : {}) }),
    body,
    { send, build: "dev" },
  );
  return { sent, call };
}

describe("브라우저 모드의 채팅 PC", () => {
  test("Inventory 요청은 봇을 읽은 PC에만 전달한다", async () => {
    const { sent, call } = remote([pc("desk"), pc("other")], { chatPc: "other" });
    for (const action of ["list", "scan", "plan", "apply", "effective", "rollback"]) {
      const response = await call("/api/v1/bots/native/inventory", "desk", "POST", JSON.stringify({ action }));
      expect(response.headers.get("X-Relay-Pc")).toContain("desk ");
    }
    expect((await call("/api/v1/bots/native/inventory", "gone", "POST", "{}")).status).toBe(503);
    expect(sent).toEqual(Array(6).fill("/api/v1/pcs/desk/bots/native/inventory"));
  });
  test("다른 PC의 파일은 고른 PC와 상관없이 그 PC로 가고 섞인 붙여넣기는 막는다", async () => {
    const { sent, call } = remote([pc("desk"), pc("other")], { pc: "desk" });
    const file = "peer:other/C:\\work\\a.md";
    expect((await call("/api/v1/files/stat?path=" + encodeURIComponent(file))).status).toBe(200);
    expect(sent.at(-1)).toBe("/api/v1/pcs/other/files/stat?" + new URLSearchParams({ path: "C:\\work\\a.md" }));
    expect((await call("/api/v1/files/paste", undefined, "POST", JSON.stringify({ sources: [file], destination: "C:\\out", mode: "copy" }))).status).toBe(403);
    await call("/api/v1/pcs/other/chats/spaces");
    expect(sent.slice(1)).toEqual(["/api/v1/pcs/other/chats/spaces"]);
  });
  test("프로필을 봇 목록을 받은 PC로만 중계한다", async () => {
    const { sent, call } = remote([pc("desk"), pc("other")], { chatPc: "other" });
    const path = "/api/v1/bots/native/bot_0123456789ab/profile";
    const reading = await call(path, "desk");
    expect(reading.headers.get("X-Relay-Pc")).toContain("desk ");
    expect(reading.headers.get("Cache-Control")).toBe("no-store");
    expect((await call(path, "desk", "POST", JSON.stringify({ base: null, data: null }))).status).toBe(200);
    expect((await call(path, "gone")).status).toBe(503);
    expect(sent).toEqual(Array(2).fill("/api/v1/pcs/desk/bots/native/bot_0123456789ab/profile"));
  });

  test("열어 둔 채팅의 요청은 그 채팅이 있는 PC로만 가고, 꺼져 있어도 다른 PC로 넘기지 않는다", async () => {
    const { sent, call } = remote([pc("desk"), pc("laptop", { online: false })], { chatPc: "desk" });
    const response = await call("/api/v1/chats/thr_1", "laptop");
    expect(sent).toEqual(["/api/v1/pcs/laptop/chats/thr_1"]);
    expect(response.headers.get("X-Relay-Pc")).toContain("laptop ");
    // 그 표시가 없는 요청(봇 목록 등)은 채팅하던 PC로 간다.
    await call("/api/v1/chats/bots");
    expect(sent.at(-1)).toBe("/api/v1/pcs/desk/chats/bots");
  });

  test("내장 봇 설정 요청은 고른 PC로 중계하고, 외부 봇 앱 열기는 여전히 막는다", async () => {
    const { sent, call } = remote([pc("desk")], { chatPc: "desk" });
    const create = await call("/api/v1/bots/native", "desk", "POST", JSON.stringify({ name: "조수" }));
    expect(create.status).toBe(200);
    expect(sent.at(-1)).toBe("/api/v1/pcs/desk/bots/native");
    const run = await call("/api/v1/bots/native/bot_0123456789ab/schedules/sch_0123456789ab/run", "desk", "POST", "{}");
    expect(run.status).toBe(200);
    expect(sent.at(-1)).toBe("/api/v1/pcs/desk/bots/native/bot_0123456789ab/schedules/sch_0123456789ab/run");
    const open = await call("/api/v1/chats/thr_1/open", "desk", "POST", "{}");
    expect(open.status).toBe(403);
  });

  test("그 PC가 목록에 없으면 다른 PC로 보내지 않고 알린다", async () => {
    const { sent, call } = remote([pc("desk")]);
    const response = await call("/api/v1/chats/thr_1", "gone");
    expect(response.status).toBe(503);
    expect((await response.json() as { error: { code: string } }).error.code).toBe("PC_OFFLINE");
    expect(sent).toEqual([]);
  });
});
