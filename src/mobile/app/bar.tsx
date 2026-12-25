import { ChatsIcon, GearSixIcon, NotePencilIcon, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Button } from "../kit/button";
import { useNav } from "./nav";

interface ItemProps {
  icon: Icon;
  label: string;
  current?: boolean;
  onClick: () => void;
}

const Item = ({ icon: Icon, label, current = false, onClick }: ItemProps): JSX.Element => (
  <Button
    variant="text"
    className={cn("min-w-0 flex-1 px-1 narrow:flex-col narrow:gap-0 narrow:py-0 narrow:text-caption narrow:font-medium", current && "text-ui-link")}
    aria-current={current ? "page" : undefined}
    onClick={onClick}
  >
    <Icon weight={current ? "fill" : "regular"} />
    {label}
  </Button>
);

/** The way between the root screens. Only they have it, and not while the keyboard needs the room. */
export const Bar = ({ current }: { current?: "chats" | "settings" }): JSX.Element => {
  const nav = useNav();
  return (
    <nav aria-label="Main" className="flex shrink-0 touch-none gap-1 border-t border-ui-border bg-ui-bg px-4 py-2 keyboard:hidden">
      <Item icon={ChatsIcon} label="Chats" current={current === "chats"} onClick={() => nav.open([], { kind: "chats" })} />
      <Item icon={GearSixIcon} label="Settings" current={current === "settings"} onClick={() => nav.open([], { kind: "settings" })} />
      <Item icon={NotePencilIcon} label="New chat" onClick={() => nav.go({ kind: "new-chat" })} />
    </nav>
  );
};
