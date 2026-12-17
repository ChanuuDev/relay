import { guarded, runGuarded, runPlain } from "../src/load/run";

// 무거운 개발 명령(빌드·컴파일·복원)을 부하를 묶어 돌린다: bun scripts/dev-run.ts <명령> [인자…]
//
// 쓰고 있는 Relay와 같은 PC에서 개발하므로, 이 명령 아래의 프로세스를 한 묶음으로 만들어 CPU 25%·메모리 35%를 넘지 않게 하고 한 번에 하나만 돌린다.
// 쓰던 Relay의 응답이 느려지면 이 작업만 쉬거나 멈춘다(src/load). 시험은 scripts/full-speed.ts로 돌린다(보이지 않는 데스크톱까지 쓴다).
// RELAY_DEV_CPU=50처럼 상한을 바꾸고, RELAY_DEV_LIMIT=off로 끈다. CI와 Windows 밖에서는 명령만 돌린다.

const command = process.argv.slice(2);
if (!command.length) { console.error("usage: bun scripts/dev-run.ts <command> [args...]"); process.exit(2); }
// 묶음 안에서 이 스크립트를 다시 띄워 명령을 돌린다. 그래야 .cmd를 셸로 부르는 길이 하나로 모인다.
process.exit(guarded() ? await runGuarded([process.execPath, import.meta.path, ...command], { label: command.join(" ").slice(0, 80) }) : await runPlain(command));
