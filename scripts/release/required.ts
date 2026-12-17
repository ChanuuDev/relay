/** 공개하려면 있어야 하는 확인. 처음 전환할 때도 같은 기준이다.
 * upgrade(운영 자료에서 올리기) · clients(옛 클라이언트) · staging(시험 앱에서 사람이 확인) · reproduce(긴급 패치로 고친 것이 재현되지 않음) */
export const REQUIRED = { regular: ["upgrade", "clients", "staging"], hotfix: ["upgrade", "clients", "reproduce"] } as const;
