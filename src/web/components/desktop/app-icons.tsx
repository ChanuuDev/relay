import { appIcon, APPS, type AppId } from "../../lib/app-config";

/** 메뉴바용 Relay 마크. 색은 currentColor를 따른다. */
export function RelayMark({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="8 8 48 48" aria-hidden="true" focusable="false">
    <path transform="translate(5.4) skewX(-9)" fill="currentColor"
      d="M16 22a9 9 0 0 1 9-9h10a13 13 0 0 1 6 24.5L52 51h-8a7 7 0 0 1-5.6-2.8L29 35.7V30h6a4 4 0 0 0 0-8Z M16 36a9 9 0 0 1 9-9v15a9 9 0 0 1-9 9Z" />
  </svg>;
}

/** Dock·탭바·상단바에서 쓰는 앱 아이콘(생성 PNG). 접근 가능한 이름은 버튼이 가진다. */
export function AppIcon({ app, size = 48 }: { app: AppId; size?: number }) {
  return <img className="app-icon" src={appIcon(app)} alt="" width={size} height={size} draggable={false} decoding="async" data-app={APPS[app].id} />;
}
