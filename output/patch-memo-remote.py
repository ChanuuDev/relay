import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('tests/remote.test.ts')
P.rep('''      else if (route === "/api/v1/import") result = { schemaVersion: 1 };''', '''      else if (route === "/api/v1/import") result = { schemaVersion: 1 };
      else if (route === "/api/v1/notes" && request.method === "GET") result = { schemaVersion: 1, revision: 7, items: [
        { id: "remote-folder", kind: "folder", parentId: null, name: "원격 폴더", position: null, createdAt: 1, updatedAt: 1 },
        { id: "remote-note", kind: "note", parentId: "remote-folder", title: "원격 메모", body: "서버에 있는 본문", position: null, createdAt: 2, updatedAt: 3 }] };''')
P.rep('''test("웹은 출처 검사를 유지하며 원격 파일 경로·Range·로컬 health를 보존한다", async () => {''', '''test("relay memo는 원격 모드에서 원격 서버의 메모를 읽는다", async () => {
  saveConfig();
  const found = await cliAsync(f.dir, ["memo", "--find", "remote-note"]);
  expect(found.code).toBe(0);
  expect(found.data).toMatchObject({ revision: 7, item: { id: "remote-note", body: "서버에 있는 본문" }, path: [{ id: "remote-folder", name: "원격 폴더" }] });
  expect(received.at(-1)).toMatchObject({ route: "/api/v1/notes" });
  expect((await cliAsync(f.dir, ["memo", "--search", "본문"])).data.items.map((hit: { id: string }) => hit.id)).toEqual(["remote-note"]);
  unavailable = true;
  expect((await cliAsync(f.dir, ["memo", "--list"])).code).not.toBe(0);
});
test("웹은 출처 검사를 유지하며 원격 파일 경로·Range·로컬 health를 보존한다", async () => {''')
P.save()
