import type { ChatSpace } from "@relay/core";
import { Layers } from "lucide-react";
import { initialOf, loadSpaceImage } from "../../lib/chat-spaces";
import type { ProfileDraft } from "../../lib/native-bots";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { ImageEditor, imageUrl, useImage } from "./bot-profile";

/** 스페이스의 얼굴. 지정한 이미지가 없거나 아직 읽지 못했으면 이름의 첫 글자를 보인다. draft는 저장하기 전에 고른 그림이다. */
export function SpaceAvatar({ space, name = space?.name ?? "", size = 22, draft }: { space?: Pick<ChatSpace, "id" | "name" | "image">; name?: string; size?: number; draft?: ProfileDraft }) {
  const version = space?.image, id = space?.id;
  const url = useImage(draft ? draft.data : id && version ? `space:${id}:${version}` : null, async () => {
    if (draft?.data) return imageUrl(draft.data, "image/png");
    const image = await loadSpaceImage(id!);
    return image?.version === version ? imageUrl(image!.data, "image/webp") : null;
  });
  return <Avatar className="chat-space-avatar" style={{ width: size, height: size, fontSize: size * .5 }} aria-hidden="true">
    {url && <AvatarImage src={url} alt="" draggable={false} />}
    <AvatarFallback>{initialOf(name) || <Layers />}</AvatarFallback>
  </Avatar>;
}

/** 스페이스 설정의 이미지 고르기. 바꾼 그림은 저장을 눌러야 남는다. */
export function SpaceImageEditor({ space, name, value, onChange, disabled }: { space?: ChatSpace; name: string; value?: ProfileDraft; onChange: (value: ProfileDraft | undefined) => void; disabled?: boolean }) {
  return <ImageEditor label={`${name || "새 스페이스"} 이미지 변경`} current={space?.image ?? null} owner={space?.id} value={value} onChange={onChange} disabled={disabled} round
    preview={<SpaceAvatar space={space} name={name} size={52} draft={value} />} fallback={<><SpaceAvatar name={name} size={60} />{name || "새 스페이스"}</>}
    words={{ tip: "이미지 변경", reset: "첫 글자로 표시", ask: "이미지를 빼고 첫 글자로 표시할까요?", confirm: "첫 글자로 표시", latest: "최신 이미지 불러오기" }} />;
}
