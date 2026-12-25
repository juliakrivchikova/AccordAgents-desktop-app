import { cn } from "@/lib/utils";
import { filterChats, type ChatFilter, type ListedChat } from "../view/chats";

const FILTERS: Record<ChatFilter, { name: string; ink?: string }> = {
  all: { name: "All" },
  waiting: { name: "Waiting", ink: "text-ui-warning" },
  running: { name: "Running", ink: "text-ui-link" },
  unread: { name: "Unread" }
};

interface FiltersProps {
  listed: readonly ListedChat[];
  current: ChatFilter;
  onChoose: (filter: ChatFilter) => void;
}

/** Which of the chats are shown, and how many of each there are. */
export const Filters = ({ listed, current, onChoose }: FiltersProps): JSX.Element => (
  <div role="group" aria-label="Chats to show" className="flex touch-pan-x justify-between overflow-x-auto px-3 [scrollbar-width:none] narrow:px-1">
    {(Object.keys(FILTERS) as ChatFilter[]).map((filter) => {
      const { name, ink } = FILTERS[filter];
      const count = filterChats(listed, filter).length;
      return (
        <button key={filter} type="button" aria-pressed={filter === current} onClick={() => onChoose(filter)}
          className="relative flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 px-1.5 text-label text-ui-text-2 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 active:bg-ui-row-active aria-pressed:font-semibold aria-pressed:text-ui-link aria-pressed:after:bg-ui-primary narrow:gap-0.75 narrow:text-caption">
          {name}
          {filter !== "all" && <span className={cn("text-caption tabular-nums", count > 0 && ink ? ink : "text-quiet")}>{count}</span>}
        </button>
      );
    })}
  </div>
);
