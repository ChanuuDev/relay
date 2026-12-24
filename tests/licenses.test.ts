import { expect, test } from "bun:test";
import { Glob } from "bun";
import path from "node:path";

/* 들여온 코드의 고지가 앱에서 보이는 글(설정의 「오픈소스 라이선스」, /licenses.txt)에 빠짐없이 들어 있는지 본다. */

const root = path.join(import.meta.dir, ".."), read = async (file: string) => (await Bun.file(path.join(root, file)).text()).replaceAll("\r\n", "\n").trim();

test("들여온 코드의 NOTICE와 라이선스가 고지에 그대로 들어 있다", async () => {
  const notices = await read("THIRD_PARTY_NOTICES.txt"), files = [...new Glob("src/vendor/*/{LICENSE,NOTICE}").scanSync({ cwd: root })];
  expect(files.length).toBeGreaterThanOrEqual(5);
  // MIT는 저작권 줄을 패키지마다 모아 적고 조건은 한 번만 적는다.
  for (const file of files) for (const part of (await read(file)).split(/\n\n(?=Permission is hereby granted)/)) expect({ file, 들어있음: notices.includes(part) }).toEqual({ file, 들어있음: true });
});

test("고지에 적은 패키지의 버전이 지금 쓰는 버전이다", async () => {
  const listed = [...(await read("THIRD_PARTY_NOTICES.txt")).matchAll(/^ {2}(@?[\w/-]+) (\d+\.\d+\.\d+)$/gm)].map(([, name, version]) => [name!, version!]);
  expect(listed.length).toBeGreaterThan(10);
  // style-mod는 src/vendor에 옮겨 고쳤으므로 옮긴 때의 버전을 적는다.
  for (const [name, version] of listed) if (name !== "style-mod") expect([name, JSON.parse(await read(`node_modules/${name}/package.json`)).version]).toEqual([name, version]);
});
