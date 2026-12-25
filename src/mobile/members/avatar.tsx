import { useEffect } from "react";
import { cn } from "@/lib/utils";
import { chatAvatarAssetFileName, chatAvatarCatalogEntry, resolveChatParticipantAvatar } from "../../shared/chatAvatarCatalog";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import type { Member } from "../protocol/chats";

/** A member's picture, the one it has on the computer; its initials until a drawn one comes, and where there is none. A drawn one is asked for by a chat it is in: without `chatId` it is there only if it was read before. */
export const Avatar = ({ chatId, member, className }: { chatId?: string; member: Member; className?: string }): JSX.Element => {
  const { avatars } = usePhone();
  const { assetId, customAvatarId, initials, mediaMode, glyphKind } = resolveChatParticipantAvatar(member, member.displayName, { isAssistant: member.isAssistant });
  const drawnId = customAvatarId && `custom:${customAvatarId}`;
  const drawn = useStore(avatars.pictures, (pictures) => drawnId && pictures[drawnId]);
  useEffect(() => chatId && drawnId ? avatars.follow(chatId, drawnId) : undefined, [avatars, chatId, drawnId]);
  const entry = chatAvatarCatalogEntry(assetId);
  // By its address in the site (scripts/phone-assets.mjs).
  const picture = drawn ?? (entry ? `assets/avatars/${chatAvatarAssetFileName(entry)}` : assetId && `assets/${assetId}.png`);
  return (
    <span aria-hidden className={cn("grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-(--app-avatar-bg) text-label text-ui-link", glyphKind === "anthropic" && "bg-(--brand-anthropic)", className)}>
      {picture ? <img src={picture} alt="" className={mediaMode === "photo" ? "size-full object-cover" : "size-3/4 object-contain"} /> : initials}
    </span>
  );
};
