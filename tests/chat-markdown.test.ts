import { describe, expect, test } from "bun:test";
import { downloadFileName, downloadPicture } from "../src/web/lib/chat-lightbox";
import { localFileUrl, localPathOf, localPathOfUrl, memoLinkOf, resolveLocalPaths } from "../src/web/lib/chat-markdown";
import { CHAT_MEMO_LINKS, composeChatMessage, parseChatSend } from "@relay/core";

test("채팅 메모와 폴더는 전체 ID 한 칸만 허용하고 파일 경로와 구분한다", () => {
  expect(memoLinkOf("relay/memo/a_B-1")).toEqual({ kind: "note", id: "a_B-1" });
  expect(memoLinkOf("relay/folder/" + "x".repeat(100))).toEqual({ kind: "folder", id: "x".repeat(100) });
  for (const path of ["relay/memo/", "relay/memo/a/b", "relay/memo/%23", "relay/folder/a?x", "relay/memo/한글", "relay/memo/a#h", "relay/memo/" + "a".repeat(101), "/relay/memo/a", "//relay/folder/b"]) {
    expect(memoLinkOf(path)).toBeNull();
    expect(localPathOfUrl(path)).toBeNull();
    expect(resolveLocalPaths(`[제목](${path})`)).toBe(`[제목](${path})`);
  }
});

test("이번 요청에서 지원을 알린 화면에만 메모 바로가기 안내를 붙인다", () => {
  const text = "/relay-memo 저장";
  expect(composeChatMessage(parseChatSend({ text }))).toBe(text);
  expect(composeChatMessage(parseChatSend({ text, memoLinks: true }))).toBe(text + "\n\n" + CHAT_MEMO_LINKS);
  expect(() => parseChatSend({ text, memoLinks: "false" })).toThrow("memoLinks");
});

const url = (filePath: string) => `/api/v1/files/content?path=${encodeURIComponent(filePath).replace(/\(/g, "%28").replace(/\)/g, "%29")}`;

describe("채팅 답의 이 PC 경로", () => {
  test("절대 경로만 이 PC의 파일로 본다", () => {
    expect(localPathOf("C:\\work\\out.png")).toBe("C:\\work\\out.png");
    expect(localPathOf("c:/work/out.png")).toBe("c:/work/out.png");
    expect(localPathOf("<C:\\내 문서\\결과 1.png>")).toBe("C:\\내 문서\\결과 1.png");
    expect(localPathOf("\\\\server\\share\\a.png")).toBe("\\\\server\\share\\a.png");
    expect(localPathOf("/home/me/out.png")).toBe("/home/me/out.png");
    expect(localPathOf("file:///C:/work/my%20out.png")).toBe("C:/work/my out.png");
    expect(localPathOf("file:///home/me/out.png")).toBe("/home/me/out.png");
    expect(localPathOf("C:/work/my%20out.png")).toBe("C:/work/my out.png");
    for (const other of ["https://example.com/a.png", "//cdn.example.com/a.png", "/api/v1/notes/images/abc", "./out.png", "out.png", "#top", "mailto:a@example.com", ""]) {
      expect(localPathOf(other)).toBeNull();
    }
  });

  test("그림과 링크의 절대 경로를 파일 내용 주소로 바꾼다", () => {
    expect(resolveLocalPaths("![결과](C:\\work\\out.png)")).toBe(`![결과](${url("C:\\work\\out.png")})`);
    expect(resolveLocalPaths("![결과](C:\\내 문서\\결과 (1).png \"제목\") 끝")).toBe(`![결과](${url("C:\\내 문서\\결과 (1).png")} "제목") 끝`);
    expect(resolveLocalPaths("![](</home/me/a b.png>)")).toBe(`![](${url("/home/me/a b.png")})`);
    expect(resolveLocalPaths("[보고서](C:/work/report.md)와 ![a](C:/work/a.png)")).toBe(`[보고서](${url("C:/work/report.md")})와 ![a](${url("C:/work/a.png")})`);
    expect(resolveLocalPaths('<img src="C:\\work\\a.png" width="200">')).toBe(`<img src="${url("C:\\work\\a.png")}" width="200">`);
  });

  test("다른 PC에서 만든 답변의 그림만 원본 장치로 연결한다", () => {
    const file = "C:/docs/test.png";
    expect(resolveLocalPaths(`![그림](${file}) [파일](${file})`, "dev_test"))
      .toBe(`![그림](${localFileUrl(file)}&device=dev_test) [파일](${localFileUrl(file)})`);
  });
  test("웹 주소·상대 주소·코드 안의 경로는 그대로 둔다", () => {
    const untouched = [
      "![a](https://example.com/a.png) [b](./docs/b.md) [c](#top)",
      "경로는 `![a](C:\\work\\a.png)` 처럼 씁니다.",
      "```md\n![a](C:\\work\\a.png)\n```",
      "~~~\n[b](/home/me/b.md)\n~~~",
      "글만 있는 답입니다.",
    ];
    for (const text of untouched) expect(resolveLocalPaths(text)).toBe(text);
    // 코드 블록이 끝난 뒤에는 다시 바꾼다.
    expect(resolveLocalPaths("```\nC:\\x\n```\n![a](C:\\work\\a.png)")).toBe(`\`\`\`\nC:\\x\n\`\`\`\n![a](${url("C:\\work\\a.png")})`);
  });

  test("파일 내용 주소에서 경로를 되찾는다", () => {
    const filePath = "C:\\내 문서\\결과 (1).png";
    expect(localFileUrl(filePath)).toBe(url(filePath));
    expect(localPathOfUrl(localFileUrl(filePath))).toBe(filePath);
    expect(localPathOfUrl("/home/me/a.md")).toBe("/home/me/a.md");
    expect(localPathOfUrl("docs/a.md")).toBeNull();
    expect(localPathOfUrl("https://example.com")).toBeNull();
  });

  test("채팅 그림 저장 파일 이름에 확장자와 안전 문자를 맞춘다", () => {
    expect(downloadFileName("/api/v1/chats/uploads/abcdef", "노을 그림", "image/png")).toBe("노을 그림.png");
    expect(downloadFileName("/api/v1/chats/uploads/abcdef", "photo.jpg", "image/png")).toBe("photo.jpg");
    expect(downloadFileName("/api/v1/files/content?path=C%3A%5Cwork%5Cchart.webp", "그림")).toBe("chart.webp");
    expect(downloadFileName("https://example.com/a/b", "a/b:c*d", "image/jpeg")).toBe("a_b_c_d.jpg");
  });

  test("로컬 파일 API 그림도 fetch로 Blob을 받아 저장하고 오류 JSON은 내려받지 않는다", async () => {
    const clicks: Array<{ href: string; download: string; target: string }> = [];
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    const origFetch = globalThis.fetch;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    try {
      const fakeLink = () => {
        const el = { href: "", download: "", target: "", rel: "", style: { display: "" }, click() { clicks.push({ href: el.href, download: el.download, target: el.target }); }, remove() {} };
        return el;
      };
      (globalThis as Record<string, unknown>).window = { location: { origin: "https://relay.example" }, setTimeout: () => 0 };
      (globalThis as Record<string, unknown>).document = { createElement: () => fakeLink(), body: { append() {} } };
      URL.createObjectURL = () => "blob:https://relay.example/pic-1";
      URL.revokeObjectURL = () => {};

      // 1) 정상 이미지 응답 → fetch를 거쳐 blob: URL + 올바른 확장자로 저장
      const fetched: string[] = [];
      globalThis.fetch = (async (input: string | URL | Request) => {
        fetched.push(String(input));
        return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "Content-Type": "image/png" } });
      }) as unknown as typeof fetch;
      await downloadPicture({ src: "/api/v1/files/content?path=C%3A%5Cwork%5Cneon.png", name: "다크 옵시디언 네온 아우라 세로" });
      expect(fetched).toEqual(["/api/v1/files/content?path=C%3A%5Cwork%5Cneon.png"]);
      expect(clicks).toEqual([{ href: "blob:https://relay.example/pic-1", download: "다크 옵시디언 네온 아우라 세로.png", target: "" }]);

      // 2) 401 또는 JSON 응답 → 다운로드 링크를 절대 클릭하지 않는다(외부 폴백 금지)
      clicks.length = 0;
      globalThis.fetch = (async () => Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 })) as unknown as typeof fetch;
      await downloadPicture({ src: "/api/v1/files/content?path=C%3A%5Cwork%5Cneon.png", name: "다크 옵시디언 네온 아우라 세로" });
      expect(clicks).toEqual([]);

      globalThis.fetch = (async () => Response.json({ error: { code: "UNEXPECTED" } }, { status: 200 })) as unknown as typeof fetch;
      await downloadPicture({ src: "/api/v1/files/content?path=C%3A%5Cwork%5Cneon.png", name: "다크 옵시디언 네온 아우라 세로" });
      expect(clicks).toEqual([]);

      // 3) 외부 주소가 CORS로 실패하면 새 탭 폴백을 탄다
      globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
      await downloadPicture({ src: "https://cdn.example/photo.webp", name: "외부 사진" });
      expect(clicks).toEqual([{ href: "https://cdn.example/photo.webp", download: "외부 사진.webp", target: "_blank" }]);
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
      globalThis.fetch = origFetch;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
