import { ChatsIcon, GearSixIcon, NotePencilIcon, type Icon } from "@phosphor-icons/react";
import { useContext } from "react";
import { cn } from "@/lib/utils";
import { Button } from "../kit/button";
import { PhoneContext, ScreenContext, useNav } from "./nav";
import { homeOf } from "./places";

interface ItemProps {
  icon: Icon;
  label: string;
  current?: boolean;
  onClick: () => void;
}

const Item = ({ icon: Icon, label, current = false, onClick }: ItemProps): JSX.Element => (
  <Button
    variant="text"
    className={cn("flex-1 px-1 wrap-normal narrow:flex-col narrow:justify-start narrow:gap-0 narrow:py-1 narrow:text-[length:min(var(--text-caption),6cqw)] narrow:leading-[1.45] narrow:font-medium", current && "text-ui-link")}
    aria-current={current ? "page" : undefined}
    onClick={onClick}
  >
    <Icon weight={current ? "fill" : "regular"} />
    {label}
  </Button>
);

/** The way between the root screens. Only they have it, and a phone paired for one chat has none: there Settings lies over the chat. Away while the keyboard needs the room. */
export const Bar = ({ current }: { current?: "chats" | "settings" }): JSX.Element | null => {
  const nav = useNav();
  const { root } = useContext(ScreenContext);
  const home = homeOf(useContext(PhoneContext)?.pairing);
  if (!root || home.kind === "chat") return null;
  return (
    <nav aria-label="Main" className="flex shrink-0 touch-none gap-1 border-t border-ui-border bg-ui-bg px-4 py-2 keyboard:hidden">
      <Item icon={ChatsIcon} label="Chats" current={current === "chats"} onClick={() => nav.open([], { kind: "chats" })} />
      <Item icon={GearSixIcon} label="Settings" current={current === "settings"} onClick={() => nav.open([], { kind: "settings" })} />
      <Item icon={NotePencilIcon} label="New chat" onClick={() => nav.go({ kind: "new-chat" })} />
    </nav>
  );
};
