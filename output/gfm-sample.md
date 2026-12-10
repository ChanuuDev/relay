# GFM 견본

[![CI](https://img.shields.io/badge/build-passing-brightgreen)](https://github.com) ![License](https://img.shields.io/badge/license-MIT-blue)

## 글자 서식

**굵게**, *기울임*, ~~취소선~~, `인라인 코드`, <kbd>Ctrl</kbd>+<kbd>C</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <mark>형광펜</mark>, <ins>밑줄</ins> :rocket: :tada:

색상 견본 `#0969DA` `rgb(9, 105, 218)` 과 [제목 앵커 링크](#표와-정렬)

> [!NOTE]
> 참고 알림입니다.

> [!WARNING]
> 경고 알림입니다.

> 보통 인용입니다.

### 표와 정렬

| 왼쪽 | 가운데 | 오른쪽 |
| :--- | :---: | ---: |
| a | b | c |
| 긴 글자 | **굵게** | 1,000 |

- [x] 끝낸 일
- [ ] 남은 일

수식: $E = mc^2$ 와 $`\sqrt{2}`$

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

```math
\begin{pmatrix} a & b \\ c & d \end{pmatrix}
```

각주가 있는 문장입니다[^1].

```ts
const greet = (name: string) => `안녕, ${name}`;
```

<details>
<summary>펼쳐 보기</summary>

접힌 **내용**입니다.

</details>

<p align="center">
  <img src="https://img.shields.io/badge/HTML-%EA%B0%80%EC%9A%B4%EB%8D%B0-orange" alt="badge">
</p>

<!-- 숨은 주석 -->

```mermaid
flowchart LR
  A --> B
```

```geojson
{"type":"Feature","properties":{"name":"서울"},"geometry":{"type":"Point","coordinates":[126.978,37.5665]}}
```

[^1]: 각주 설명입니다.
