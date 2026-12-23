import { PencilRuler } from "lucide-react";
import { appIcon, APPS, type AppId } from "../../lib/app-config";
import { BrandSymbol } from "../../mobile/brand";

export function RelayMark({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 260 292" fill="currentColor" aria-hidden="true" focusable="false">
    <BrandSymbol />
  </svg>;
}

/** Dock·탭바·상단바에서 쓰는 앱 아이콘(생성 PNG). 접근 가능한 이름은 버튼이 가진다. */
export function AppIcon({ app, size = 48 }: { app: AppId; size?: number }) {
  if (app === "sketch") return <PencilRuler className="app-icon sketch-icon" data-app={app} size={size} aria-hidden="true" />;
  return <img className="app-icon" src={appIcon(app)} alt="" width={size} height={size} draggable={false} decoding="async" data-app={APPS[app].id} />;
}
