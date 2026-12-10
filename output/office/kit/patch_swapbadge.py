from pathlib import Path
root = Path(__file__).resolve().parents[3]
p = root / "src/web/lib/office/render.ts"
s = p.read_bytes().decode()

def rep(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old[:90])
    s = s.replace(old, new)

rep('''      if (lifted > 0) this.shadow(agent, 1 - agent.lift * 0.45);
      else if (target?.swap === agent.id) this.ring(agent, true, target.color);
      else if (agent.id === selected || agent.id === hovered) this.ring(agent, agent.id === selected);''', '''      if (lifted > 0) this.shadow(agent, 1 - agent.lift * 0.45);
      else if (agent.id === selected || agent.id === hovered) this.ring(agent, agent.id === selected);''')
rep('''      const badge = talking.has(agent.id) ? null : badgeFor(agent);
      if (badge && this.badges) { context.globalAlpha = agent.alpha; this.badge(badge, agent, head, time); context.globalAlpha = 1; }
    }''', '''      if (agent.id === target?.swap) { this.swapBadge(agent.x, head, target.color, time); continue; }
      const badge = talking.has(agent.id) ? null : badgeFor(agent);
      if (badge && this.badges) { context.globalAlpha = agent.alpha; this.badge(badge, agent, head, time); context.globalAlpha = 1; }
    }''')
rep('''  /** 고른 캐릭터는 컨셉처럼 발밑에 빛나는 청록 고리, 올려 둔 캐릭터는 옅은 흰 고리. color: 자리를 맞바꿀 동료에게 두르는 구역 색 고리 */
  private ring(agent: Agent, selected: boolean, color?: string) {
    const context = this.sceneContext;
    context.save();
    context.lineWidth = selected ? 2.5 : 2;
    context.strokeStyle = color ?? (selected ? "rgba(62, 230, 240, 0.95)" : "rgba(255, 255, 255, 0.7)");
    context.shadowColor = color ?? (selected ? "rgba(62, 230, 240, 0.9)" : "rgba(255, 255, 255, 0.5)");
    context.shadowBlur = selected ? 8 : 5;
    context.fillStyle = color ? `${color}33` : selected ? "rgba(62, 230, 240, 0.16)" : "rgba(255, 255, 255, 0.1)";''', '''  /** 놓으면 자리를 맞바꿀 동료 머리 위의 구역 색 맞바꾸기(⇄) 표시. 살짝 통통 뛰어 눈에 띈다. */
  private swapBadge(x: number, head: number, color: string, time: number) {
    const context = this.sceneContext;
    const r = 8;
    const cx = Math.round(x), cy = Math.round(head - r - 5 - Math.abs(Math.sin(time * 5)) * 2);
    context.save();
    context.shadowColor = color;
    context.shadowBlur = 8;
    context.fillStyle = color;
    context.beginPath();
    context.arc(cx, cy, r, 0, Math.PI * 2);
    context.fill();
    context.shadowBlur = 0;
    context.strokeStyle = "#ffffff";
    context.lineWidth = 1.6;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    // 위 화살표는 오른쪽, 아래 화살표는 왼쪽
    context.moveTo(cx - 4, cy - 2.5); context.lineTo(cx + 4, cy - 2.5); context.lineTo(cx + 1.5, cy - 5);
    context.moveTo(cx + 4, cy + 2.5); context.lineTo(cx - 4, cy + 2.5); context.lineTo(cx - 1.5, cy + 5);
    context.stroke();
    context.restore();
  }

  /** 고른 캐릭터는 컨셉처럼 발밑에 빛나는 청록 고리, 올려 둔 캐릭터는 옅은 흰 고리. */
  private ring(agent: Agent, selected: boolean) {
    const context = this.sceneContext;
    context.save();
    context.lineWidth = selected ? 2.5 : 2;
    context.strokeStyle = selected ? "rgba(62, 230, 240, 0.95)" : "rgba(255, 255, 255, 0.7)";
    context.shadowColor = selected ? "rgba(62, 230, 240, 0.9)" : "rgba(255, 255, 255, 0.5)";
    context.shadowBlur = selected ? 8 : 5;
    context.fillStyle = selected ? "rgba(62, 230, 240, 0.16)" : "rgba(255, 255, 255, 0.1)";''')
p.write_bytes(s.encode())
print("ok")
