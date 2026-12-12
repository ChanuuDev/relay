import { Maximize, Minimize } from "lucide-react";
import { say } from "../lib/feedback";
import { toggleFullscreen, useFullscreen } from "../lib/install";
import { InfoRow } from "./panel";

/** 전체화면 보기. 이 기기에서 쓸 수 있을 때만 보인다(설계 6.1절). 설정과 블루프린트 도구가 함께 쓴다. */
export function FullscreenRow() {
  const { available, active } = useFullscreen();
  if (!available) return null;
  return <li><InfoRow icon={active ? Minimize : Maximize} title={active ? "전체화면 종료" : "전체화면 보기"} go={false} note={active ? "원래 보기로 돌아갑니다" : "주소창과 상태 표시줄을 잠시 숨깁니다"}
    onClick={() => void toggleFullscreen().then((done) => { if (!done) say("이 브라우저에서는 전체화면을 켤 수 없습니다. 보던 화면은 그대로입니다."); })} /></li>;
}
