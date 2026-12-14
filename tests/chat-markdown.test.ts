import { describe, expect, test } from "bun:test";
import { downloadFileName } from "../src/web/lib/chat-lightbox";
import { localFileUrl, localPathOf, localPathOfUrl, resolveLocalPaths } from "../src/web/lib/chat-markdown";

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
});
