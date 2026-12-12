// CLI·화면·원격 어댑터가 같은 인계 문서와 명령 인용 규칙을 사용한다.
export * from "@relay/core";

/** 이름 뒤의 조사를 받침에 맞춘다(예: 「봇과」·「조수와」). 한글로 끝나지 않으면 받침이 없는 꼴을 쓴다. */
export function withParticle(name: string, closed: string, open: string) {
  const code = name.trimEnd().charCodeAt(name.trimEnd().length - 1) - 0xac00;
  return name + (code >= 0 && code < 11172 && code % 28 ? closed : open);
}
