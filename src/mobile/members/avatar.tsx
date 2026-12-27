import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import {
  chatAvatarAssetFileName, chatAvatarCatalogEntry, chatAvatarInitials, resolveChatAvatarByName, resolveChatParticipantAvatar, type ResolvedChatAvatar
} from "../../shared/chatAvatarCatalog";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import type { ListedMember } from "../view/members";

/** An older computer names its assistant and does not mark it. */
const ASSISTANT_NAME = "Chat Assistant";

/** Of a member known by its handle alone only the name can say what it runs on. */
const avatarOf = ({ kind, displayName, isAssistant, ...member }: ListedMember): ResolvedChatAvatar => kind
  ? resolveChatParticipantAvatar({ ...member, kind }, displayName, { isAssistant: isAssistant || displayName === ASSISTANT_NAME })
  : resolveChatAvatarByName(displayName);

/** A member's picture, the one it has on the computer; its initials until a drawn one comes, and where there is none. A drawn one is asked for by a chat it is in: without `chatId` it is there only if it was read before. */
export const Avatar = ({ chatId, member, className }: { chatId?: string; member: ListedMember; className?: string }): JSX.Element => {
  const { avatars } = usePhone();
  const { assetId, customAvatarId, mediaMode, glyphKind } = avatarOf(member);
  const drawnId = customAvatarId && `custom:${customAvatarId}`;
  const drawn = useStore(avatars.pictures, (pictures) => drawnId && pictures[drawnId]);
  useEffect(() => chatId && drawnId ? avatars.follow(chatId, drawnId) : undefined, [avatars, chatId, drawnId]);
  const entry = chatAvatarCatalogEntry(assetId);
  // By its address in the site (scripts/phone-assets.mjs).
  const address = drawn ?? (entry ? `assets/avatars/${chatAvatarAssetFileName(entry)}` : assetId && `assets/${assetId}.png`);
  // One that does not load, or cannot be drawn.
  const [broken, setBroken] = useState<string>();
  const picture = address && address !== broken ? address : undefined;
  return (
    <span aria-hidden className={cn("grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-(--app-avatar-bg) text-label text-ui-link", picture && glyphKind === "anthropic" && "bg-(--brand-anthropic)", className)}>
      {picture ? <img src={picture} alt="" onError={() => setBroken(picture)} className={mediaMode === "photo" ? "size-full object-cover" : "size-3/4 object-contain"} /> : chatAvatarInitials(member.displayName)}
    </span>
  );
};
