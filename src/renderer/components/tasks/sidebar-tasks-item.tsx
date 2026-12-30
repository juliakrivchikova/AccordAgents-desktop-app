import { useEffect, useState } from "react";
import { KanbanIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { SidebarNavItem } from "../shell/sidebar-nav-item";

/** How many tasks wait for the User's answer, as the computer last heard
 *  from her server. */
function useWaitingTasks(): number {
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    let live = true;
    void window.consensus?.getTasksState?.().then((state) => {
      if (live && typeof state?.waiting === "number") setWaiting(state.waiting);
    }, () => undefined);
    const off = window.consensus?.onTasksUpdated?.((event) => {
      if (typeof event.waiting === "number") setWaiting(event.waiting);
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return waiting;
}

/** "Tasks" under New chat (the User's concept, 2026-12-01): opens the
 *  board; its count is the tasks waiting for her answer. */
export const SidebarTasksItem = (): JSX.Element => {
  useLocale();
  const waiting = useWaitingTasks();
  return (
    <SidebarNavItem
      icon={KanbanIcon}
      label={t("Tasks")}
      testId="sidebar-tasks"
      onClick={() => void window.consensus.openTasksBoard()}
      trailing={waiting > 0
        ? (
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-ui-warning-dot/20 px-1 text-ui-11 font-medium text-ui-warning tabular-nums"
            aria-label={t("{count} waiting for you", { count: waiting })} data-testid="sidebar-tasks-waiting">
            {waiting}
          </span>
        )
        : undefined}
    />
  );
};
