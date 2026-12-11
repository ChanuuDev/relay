import { expect, test } from "bun:test";
import { repairDiagram } from "../src/web/lib/mermaid-repair";

/** 흐름도 한 줄을 바로잡은 결과. */
const flow = (line: string) => repairDiagram(`flowchart LR\n${line}`)?.split("\n")[1] ?? null;

test("labels with brackets, slashes or quotes are wrapped in quotes", () => {
  expect(flow("A --> B[미들웨어 (트레이 상주)<br/>8194]")).toBe('A --> B["미들웨어 (트레이 상주)<br/>8194"]');
  expect(flow("A --> B[/api/works/{id}]")).toBe('A --> B["/api/works/{id}"]');
  expect(flow("A{값 > (3)?} -->|예 (기본)| B(끝 (종료))")).toBe('A{"값 > (3)?"} -->|"예 (기본)"| B("끝 (종료)")');
  expect(flow('A["그는 "안녕" 했다"] --> B')).toBe('A["그는 #quot;안녕#quot; 했다"] --> B');
  expect(flow("A -- 요청 (GET) --> B[(C:\\data\\db)]")).toBe('A -- "요청 (GET)" --> B[("C:\\data\\db")]');
  expect(flow("  subgraph 서버 (원격)")).toBe('  subgraph "서버 (원격)"');
  expect(flow("  subgraph S1[서버 (원격)]")).toBe('  subgraph S1["서버 (원격)"]');
});

test("what is already right stays as written", () => {
  expect(flow('A["이미 (감싼) 글"] -->|"글"| B')).toBeNull();
  expect(flow("A[/기운 네모/] --> B[\\기운 네모\\]")).toBeNull();
  expect(flow("A --> B --- C ==> D -.-> E")).toBeNull();
  expect(flow("  style A fill:#fff,stroke:rgb(1, 2, 3)")).toBeNull();
  expect(flow("  subgraph S1")).toBeNull();
  expect(repairDiagram("pie\n  \"가 (나)\" : 3")).toBeNull();
});

test("names and marks other diagrams cannot read are fixed too", () => {
  expect(flow("A --> end[끝]")).toBe('A --> End["끝"]');
  expect(repairDiagram("sequenceDiagram\n  A->>B: 저장; 닫기 #quot;끝#quot;")).toBe("sequenceDiagram\n  A->>B: 저장#59; 닫기 #quot;끝#quot;");
  expect(repairDiagram("erDiagram\n  A {\n    UUID a_id PK_FK \"가\"\n  }")).toContain('a_id PK, FK "가"');
  expect(repairDiagram("%% 설명\nflowchart TD\n  A[가 (나)]")).toBe('%% 설명\nflowchart TD\n  A["가 (나)"]');
});
