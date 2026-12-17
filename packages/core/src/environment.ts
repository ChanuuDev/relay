/*
 * 클라이언트와 서버가 같은 환경인지 가리는 규칙. 인증값을 보내기 전에, 인증 없이 읽는 health의 environment로 판정한다.
 * 환경을 알리지 않는 서버는 이 규칙이 생기기 전의 운영 서버다. 모르는 값이면 같은 환경으로 여기지 않는다.
 */

/** production: 평소 쓰는 Relay · staging: 시험 환경 · build: 개발 산출물(소스 실행, dist의 실행 파일) */
export type RelayEnvironment = "production" | "staging" | "build";

/** health가 알린 환경. 값이 없으면 운영, 모르는 값이면 null. */
export function environmentOf(health: unknown): RelayEnvironment | null {
  const value = (health as { environment?: unknown } | null | undefined)?.environment;
  if (value === undefined || value === null || value === "") return "production";
  return value === "production" || value === "staging" || value === "build" ? value : null;
}

/** 이 클라이언트가 그 서버에 인증값을 보내면 안 되는 까닭. 보내도 되면 null. 개발 빌드는 자기 시험 서버를 아무 환경으로나 띄우므로 막지 않는다. */
export function environmentConflict(client: RelayEnvironment, health: unknown): string | null {
  const server = environmentOf(health);
  if (client === "staging" && server !== "staging") return "시험 환경은 시험 서버에만 연결합니다. 이 주소는 시험 서버가 아니어서 로그인 정보를 보내지 않았습니다.";
  if (client === "production" && server !== "production" && server !== "build") return "시험 서버의 주소입니다. 평소 쓰는 Relay를 시험 서버에 연결하지 않습니다.";
  return null;
}
