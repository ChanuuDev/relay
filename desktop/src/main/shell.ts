import type { BrowserWindow } from "electron";
import type { ShellKind } from "../shared/types";
import type { DockWindow } from "./dock";

/**
 * 화면 모드: 본 창 하나에 바탕화면을 그리는 통합 화면(desktop)과, 본 창 없이 독바만 띄우는 독바 분리(dock).
 * 모드를 바꿀 때는 새 화면이 뜬 것을 확인한 뒤에 옛 화면을 거둔다. 앱 창은 건드리지 않는다.
 */
export interface ShellHost {
  dock: DockWindow;
  mainWindow(): BrowserWindow | null;
  showMain(): Promise<void>;
  /** 서버가 듣고 있게 한다. 안 되면 설정 창을 띄우고 거짓을 돌려준다. */
  serverReady(): Promise<boolean>;
  save(kind: ShellKind): void;
  /** 모드가 바뀌었다(트레이 메뉴와 화면에 알린다). */
  changed(): void;
  /** 사용자에게 한마디 알린다. */
  say(text: string): void;
}

export class ShellMode {
  /** 본 창을 거두는 중이면 참. 이때 본 창을 닫는 것은 트레이로 내려가거나 앱을 끝내는 일이 아니다. */
  switching = false;
  /** 본 창에 저장하지 않은 변경이 있어 물은 답을 기다리는 곳 */
  private answer: ((leave: boolean) => void) | null = null;

  constructor(private readonly host: ShellHost, public current: ShellKind) {}

  /** 지금 모드의 화면을 보인다. wait는 독바 화면이 뜨기를 기다리는 시간이다. */
  async show(wait?: number) {
    if (this.current === "desktop") { await this.host.showMain(); return; }
    if (await this.host.serverReady() && !await this.host.dock.open(wait)) await this.giveUp();
  }

  /** 독바를 띄울 수 없으면 이번에는 통합 화면으로 연다. 설정은 그대로 두어 다음에 켤 때 다시 해 본다. */
  async giveUp() {
    if (this.current === "desktop") return;
    this.current = "desktop";
    this.host.dock.close();
    this.host.changed();
    this.host.say("독바를 띄우지 못해 통합 화면으로 열었습니다.");
    await this.host.showMain();
  }

  async switchTo(kind: ShellKind) {
    if (this.switching || kind === this.current) return;
    this.switching = true;
    try {
      if (kind === "dock") {
        if (!await this.host.dock.open()) { this.host.say("독바를 띄우지 못했습니다. Relay를 새 버전으로 설치한 뒤 다시 해 보세요."); return; }
        const main = this.host.mainWindow();
        if (main && !await this.leave(main)) { this.host.dock.close(); return; }
      } else {
        await this.host.showMain();
        if (!this.host.mainWindow()) return;
        this.host.dock.close();
      }
      this.current = kind;
      try { this.host.save(kind); } catch { this.host.say("화면은 바꿨지만 설정을 저장하지 못했습니다. 다음에 켤 때는 앞의 화면으로 열립니다."); }
    } finally {
      this.switching = false;
      this.host.changed();
    }
  }

  /** 저장하지 않은 변경이 있는 창에 물은 답. */
  answered(window: BrowserWindow, leave: boolean) { if (window === this.host.mainWindow()) this.answer?.(leave); }

  /** 본 창을 닫는다. 사용자가 저장하지 않은 변경 때문에 그대로 두거나 창이 닫히지 않으면 거짓이다. */
  private leave(window: BrowserWindow): Promise<boolean> {
    return new Promise((resolve) => {
      const giveUp = () => setTimeout(() => done(false), 10_000);
      let timer = giveUp();
      const gone = () => done(true);
      const done = (left: boolean) => { clearTimeout(timer); this.answer = null; window.off("closed", gone); resolve(left); };
      window.once("closed", gone);
      this.answer = (leave) => {
        clearTimeout(timer);
        if (leave) timer = giveUp(); else done(false);
      };
      window.close();
    });
  }
}
