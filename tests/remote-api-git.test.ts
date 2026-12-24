import { describe, expect, test } from "bun:test";
import { forward, IMAGE_CSP, type Credentials, type PcInfo } from "../src/web/lib/remote-api";

// 브라우저로 원격 서버에 바로 붙은 화면: 저장소 요청을 어느 PC로 보내는가. 같은 경로가 여러 PC에 있을 수 있다.
const pc = (id: string, more: Partial<PcInfo> = {}): PcInfo => ({ id, name: `${id}의 PC`, platform: "win32", lastSeenAt: null, online: true, chat: true, git: true, ...more });
const AT = "C:\\work\\relay", status = (path: string) => "/api/v1/git/status?" + new URLSearchParams({ path });
let serial = 0;
function remote(items: PcInfo[], credentials: Partial<Credentials> = {}) {
  const sent: { route: string; body: unknown }[] = [], url = `https://relay-git-${serial += 1}.example`;
  const send = async (address: string, init: RequestInit) => {
    if (address === `${url}/api/v1/pcs`) return Response.json({ schemaVersion: 1, items });
    sent.push({ route: address.slice(url.length), body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    if (address.includes("/git/blob")) return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png" } });
    return Response.json({ repo: { path: AT, name: "relay", branch: "main" }, files: [{ file: "a.ts", oldFile: "b.ts" }] });
  };
  const call = (route: string, body?: unknown) => forward({ url, token: "test", ...credentials } as Credentials, new URL(route, "https://screen.example"), body === undefined ? "GET" : "POST",
    new Headers(body === undefined ? {} : { "Content-Type": "application/json" }), body === undefined ? null : JSON.stringify(body), { send, build: "dev" });
  return { sent, call };
}
const codeOf = async (response: Response) => (await response.json() as { error: { code: string } }).error.code;

describe("브라우저 모드의 저장소 PC", () => {
  test("접두어가 없으면 고른 PC로 보내고, 답의 저장소 경로에만 그 PC를 붙인다", async () => {
    const { sent, call } = remote([pc("other"), pc("desk")], { pc: "desk" });
    const answer = await (await call(status(AT))).json();
    expect(sent.map((x) => x.route)).toEqual(["/api/v1/pcs/desk/git/status?" + new URLSearchParams({ path: AT })]);
    expect(answer).toEqual({ repo: { path: `peer:desk/${AT}`, name: "relay", branch: "main" }, files: [{ file: "a.ts", oldFile: "b.ts" }] });
    // 받은 경로로 다시 물으면 PC를 새로 골라도 그 PC로 간다.
    const later = remote([pc("other"), pc("desk")], { pc: "other" });
    await later.call(status(answer.repo.path));
    expect(later.sent.map((x) => x.route)).toEqual(["/api/v1/pcs/desk/git/status?" + new URLSearchParams({ path: AT })]);
  });
  test("고른 PC나 채팅하던 PC가 꺼져 있어도 같은 경로를 가진 다른 PC로 넘기지 않는다", async () => {
    for (const credentials of [{ pc: "desk" }, { chatPc: "desk" }, { pc: "desk", chatPc: "other" }]) {
      const { sent, call } = remote([pc("other"), pc("desk", { online: false })], credentials);
      await call(status(AT)); expect(sent.map((x) => x.route.split("/")[4])).toEqual(["desk"]);
    }
  });
  test("고른 PC가 없으면 저장소를 나누는 PC에 묻고, 아무도 없으면 알린다", async () => {
    const { sent, call } = remote([pc("old", { git: undefined }), pc("desk")]);
    expect((await call("/api/v1/git/repos", { paths: [AT] })).status).toBe(200);
    expect(sent).toEqual([{ route: "/api/v1/pcs/desk/git/repos", body: { paths: [AT] } }]);
    const none = remote([]), response = await none.call(status(AT));
    expect([response.status, await codeOf(response), none.sent.length]).toEqual([503, "PC_OFFLINE", 0]);
  });
  test("저장소를 바꾸는 요청은 PC가 적힌 경로만 받고, 그 PC에는 접두어를 떼어 보낸다", async () => {
    const { sent, call } = remote([pc("desk"), pc("other")], { pc: "desk" }), run = { id: "run-1", action: { do: "fetch" } };
    for (const route of ["/api/v1/git/runs", "/api/v1/git/runs/run-1/cancel"]) expect((await call(route, { path: AT, ...run })).status).toBe(400);
    expect(sent).toEqual([]);
    expect((await call("/api/v1/git/runs", { path: `peer:other/${AT}`, ...run })).status).toBe(200);
    expect(sent).toEqual([{ route: "/api/v1/pcs/other/git/runs", body: { path: AT, ...run } }]);
  });
  test("여러 PC를 한 번에 묻는 것, 서버의 파일, 모르는 경로는 보내지 않는다", async () => {
    const { sent, call } = remote([pc("desk"), pc("other")], { pc: "desk" });
    expect((await call("/api/v1/git/repos", { paths: [`peer:desk/${AT}`, `peer:other/${AT}`] })).status).toBe(403);
    expect((await call("/api/v1/git/repos", { paths: [`peer:other/${AT}`, AT] })).status).toBe(403);
    expect((await call(status("remote:/work"))).status).toBe(400);
    expect((await call("/api/v1/git/config?path=x")).status).toBe(404);
    expect(sent).toEqual([]);
  });
  test("그림은 아무것도 실행하지 못하게 격리해 돌려준다", async () => {
    const { call } = remote([pc("desk")], { pc: "desk" });
    const response = await call("/api/v1/git/blob?" + new URLSearchParams({ path: `peer:desk/${AT}`, blob: "0".repeat(40), type: "image/png" }));
    expect(response.headers.get("Content-Security-Policy")).toBe(IMAGE_CSP);
  });
});
