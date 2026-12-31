import { memo, type ReactNode, useMemo, useState } from "react";
import { ArrowSquareInIcon, GearSixIcon, MagnifyingGlassIcon, NotePencilIcon } from "@phosphor-icons/react";

import { Fold, FoldCaret } from "@/components/ui/fold";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HistoryLoadingState } from "@/renderer/components/loading-states";
import { EmptyState, IconButton } from "@/renderer/components/primitives";
import { cn } from "@/lib/utils";
import { TitleRowControls } from "./title-row-controls";
import { DeleteConfirmationDialog } from "../settings/delete-confirmation-dialog";
import type { ConversationSummary } from "../../../shared/types";
import { SidebarSessionRow } from "./sidebar-session-row";
import { SidebarProjectRow, type SidebarProjectActions } from "./sidebar-project-row";
import { ROW } from "./sidebar-row-classes";
import {
  SidebarSessionContextMenu,
  type SidebarChatFork,
  type SidebarContextTarget,
  type SidebarRowSection
} from "./sidebar-session-context-menu";
import { openCliImport } from "../cli-import/cli-import-store";
import { SidebarTasksItem } from "../tasks/sidebar-tasks-item";
import { SidebarNavItem } from "./sidebar-nav-item";
import { MachinesMark } from "./machines-mark";
import { ServerRefusal } from "./server-refusal";
import { updateSidebarSections, useSidebarSections, withKeyToggled } from "./sidebar-sections";
import { chatSearchShortcutAria, chatSearchShortcutLabel } from "../../app/chat-search-shortcut";
import { formatCompactRelativeTime } from "../../../shared/timeWords";
import { chatActivityIso } from "../../../shared/chatLastMessage";
import { isMacPlatform } from "../../lib/platform";
import { t, useLocale, appSentence } from "../../lib/i18n";
import { useMinuteNow } from "../../lib/use-minute-now";

const INITIAL_PROJECT_SESSION_LIMIT = 5;
const NO_SESSIONS: ConversationSummary[] = [];

export interface ProjectSessionGroup {
  key: string;
  label: string;
  repoPath?: string;
  sessions: ConversationSummary[];
  isNoProject?: boolean;
}

export interface SidebarProps {
  /** Pinned chats, newest created first. */
  pinnedSessions?: ConversationSummary[];
  /** The most recent chats of every project, newest first. */
  recentSessions?: ConversationSummary[];
  projectGroups: ProjectSessionGroup[];
  archivedSessions?: ConversationSummary[];
  activeId?: string;
  pendingId?: string;
  busy?: boolean;
  loading?: boolean;
  unreadIds?: ReadonlySet<string>;
  /** Chats with a member's background work live: marked working, as a run,
   *  unless a question or something new waits there. */
  backgroundWorkIds?: ReadonlySet<string>;
  macShortcuts?: boolean;
  onOpenSearch: () => void;
  /** Settings, or one of its sections (the machines' mark opens Machines, the server's refusal General). */
  onOpenSettings: (section?: "machines" | "general") => void;
  onSelect: (id: string) => void;
  onNewSession: () => void;
  onNewProjectSession: (repoPath?: string) => void;
  /** The project row's folder menu (right click, or its … on hover). */
  projectActions?: SidebarProjectActions;
  onArchive?: (id: string) => void;
  onUnarchive?: (id: string) => void;
  onDelete?: (id: string) => Promise<void>;
  onSetPinned?: (id: string, pinned: boolean) => void;
  /** Fork in a chat's menu (stable: the sidebar is not drawn again for it). */
  chatFork?: SidebarChatFork;
  onToggleSidebar?: () => void;
  // Small window-level controls (the theme) shown next to Settings.
  footerActions?: ReactNode;
}

export const Sidebar = memo(function Sidebar({
  pinnedSessions = NO_SESSIONS,
  recentSessions = NO_SESSIONS,
  projectGroups,
  archivedSessions = NO_SESSIONS,
  activeId,
  pendingId,
  busy,
  loading,
  unreadIds,
  backgroundWorkIds,
  macShortcuts = isMacPlatform(),
  onOpenSearch,
  onOpenSettings,
  onSelect,
  onNewSession,
  onNewProjectSession,
  projectActions,
  onArchive,
  onUnarchive,
  onDelete,
  onSetPinned,
  chatFork,
  onToggleSidebar,
  footerActions
}: SidebarProps): JSX.Element {
  useLocale();
  const { collapsedProjectKeys, expandedProjectKeys, pinnedCollapsed, recentsCollapsed, archivedCollapsed } = useSidebarSections();
  const now = useMinuteNow();
  const [deleteTarget, setDeleteTarget] = useState<ConversationSummary>();
  const [deletePending, setDeletePending] = useState(false);
  const [contextTarget, setContextTarget] = useState<SidebarContextTarget>();

  const summaryById = useMemo(() => {
    const map = new Map<string, ConversationSummary>();
    for (const summary of pinnedSessions) map.set(summary.id, summary);
    for (const summary of recentSessions) map.set(summary.id, summary);
    for (const group of projectGroups) {
      for (const summary of group.sessions) map.set(summary.id, summary);
    }
    for (const summary of archivedSessions) map.set(summary.id, summary);
    return map;
  }, [pinnedSessions, recentSessions, projectGroups, archivedSessions]);

  function toggleProject(key: string): void {
    updateSidebarSections((sections) => ({ collapsedProjectKeys: withKeyToggled(sections.collapsedProjectKeys, key) }));
  }

  function toggleAllSessions(key: string): void {
    updateSidebarSections((sections) => ({ expandedProjectKeys: withKeyToggled(sections.expandedProjectKeys, key) }));
  }

  /** One chat's row: the same chat may be listed under Pinned, Recents and
   *  its project at once, and every listing shows it the same way. */
  function renderSessionRow(summary: ConversationSummary, section: SidebarRowSection): JSX.Element {
    const pending = summary.id === pendingId;
    // While a chat opens, only it is selected: the one still on screen is
    // being left.
    const selected = pendingId ? pending : summary.id === activeId;
    const running = summary.running === true;
    // Work held up by her cards is not shown as work: the row waits for her.
    const working = (running || summary.replyPending === true) && summary.waitsForUser !== true;
    const archived = section === "archived" || summary.archived === true;
    const unread = section !== "archived" && !selected && !working && unreadIds?.has(summary.id) === true;
    return (
      <SidebarSessionRow
        key={summary.id}
        id={summary.id}
        title={summary.title}
        mainSessionKind={summary.mainSessionKind}
        archived={archived}
        pinned={summary.pinned === true}
        waiting={summary.waitingChoice === true || summary.waitsForUser === true}
        urgentAlert={summary.openUrgentAlert === true}
        relativeTime={t(formatCompactRelativeTime(chatActivityIso(summary), now))}
        selected={selected}
        pending={pending}
        working={working}
        backgroundWork={backgroundWorkIds?.has(summary.id) === true}
        unread={unread}
        section={section}
        onSelect={onSelect}
      />
    );
  }

  return (
    <aside id="app-sidebar" data-shell="sidebar" className="flex min-h-0 flex-col bg-ui-sidebar text-ui-text">
      <div data-shell="sidebar-brand" data-titlebar className="app-titlebar-row sidebar-brand-row">
        {/* No name by the lights: the toggle sits where the collapsed
            sidebar keeps it, so it never moves (the User, 2026-11-22). */}
        {onToggleSidebar && <TitleRowControls sidebarExpanded onToggleSidebar={onToggleSidebar} />}
      </div>

      <div className="px-2 pt-1">
        <button
          id="chat-search-trigger"
          type="button"
          onClick={onOpenSearch}
          aria-label={t("Search chats")}
          aria-haspopup="dialog"
          aria-keyshortcuts={chatSearchShortcutAria(macShortcuts)}
          data-testid="chat-search-trigger"
          className={cn(
            "flex h-7 w-full items-center gap-2 rounded-ui-8 border border-ui-border-subtle bg-ui-bg px-2 text-left text-ui-13 text-ui-text-3",
            "transition-colors duration-120 ease-ui-out hover:border-ui-border hover:text-ui-text-2",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-focus-ring"
          )}
        >
          <MagnifyingGlassIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{t("Search chats")}</span>
          <kbd
            className="inline-flex h-[18px] shrink-0 items-center rounded-ui-4 border border-ui-border-subtle bg-ui-bg px-1.5 font-sans text-ui-11 text-ui-text-3"
            data-testid="chat-search-shortcut"
          >
            {chatSearchShortcutLabel(macShortcuts)}
          </kbd>
        </button>
      </div>

      <nav className="flex flex-col gap-px px-2 pt-1.5 pb-1" aria-label={t("Primary")}>
        <SidebarNavItem icon={NotePencilIcon} label={t("New chat")} onClick={onNewSession} disabled={busy} testId="new-chat" />
        <SidebarTasksItem />
      </nav>

      <ScrollArea className="min-h-0 min-w-0 flex-1 px-2 pb-2">
        <SidebarSessionContextMenu
          targetSummary={contextTarget ? summaryById.get(contextTarget.id) : undefined}
          targetSection={contextTarget?.section}
          onTargetChange={setContextTarget}
          onSetPinned={onSetPinned}
          onArchive={onArchive}
          onUnarchive={onUnarchive}
          onRequestDelete={setDeleteTarget}
          chatFork={chatFork}
        >
          {pinnedSessions.length > 0 && (
            <SidebarSection label={t("Pinned")} testId="pinned-group" open={!pinnedCollapsed} onOpenChange={(open) => updateSidebarSections(() => ({ pinnedCollapsed: !open }))}>
              {pinnedSessions.map((summary) => renderSessionRow(summary, "pinned"))}
            </SidebarSection>
          )}
          {recentSessions.length > 0 && (
            <SidebarSection label={t("Recents")} testId="recents-group" open={!recentsCollapsed} onOpenChange={(open) => updateSidebarSections(() => ({ recentsCollapsed: !open }))}>
              {recentSessions.map((summary) => renderSessionRow(summary, "recent"))}
            </SidebarSection>
          )}
          <div className={cn(SECTION_LABEL, "justify-between pr-0.5")} data-testid="projects-heading">
            {t("Projects")}
            <IconButton
              size="xs"
              icon={ArrowSquareInIcon}
              label={t("Import threads")}
              tooltip={t("Import threads from Claude Code, Codex and Antigravity")}
              onClick={() => openCliImport()}
              data-testid="cli-import-open"
            />
          </div>
          {/* A refresh keeps the rows on screen; the placeholder is for the
              first load, before there is anything to show. */}
          {loading && pinnedSessions.length + recentSessions.length + projectGroups.length === 0 ? (
            <HistoryLoadingState />
          ) : projectGroups.length === 0 ? (
            <EmptyState size="sm">
              <EmptyState.Body>{t("No conversations yet")}</EmptyState.Body>
            </EmptyState>
          ) : (
            projectGroups.map((group) => {
              const collapsed = collapsedProjectKeys.has(group.key);
              const expanded = expandedProjectKeys.has(group.key);
              const visibleSessions = expanded ? group.sessions : group.sessions.slice(0, INITIAL_PROJECT_SESSION_LIMIT);
              const extraCount = group.sessions.length - INITIAL_PROJECT_SESSION_LIMIT;
              return (
                <section key={group.key} className="min-w-0" data-testid="project-group" data-project-key={group.key}>
                  <SidebarProjectRow
                    label={group.isNoProject ? t("No project") : group.label}
                    repoPath={group.isNoProject ? undefined : group.repoPath}
                    collapsed={collapsed}
                    busy={busy}
                    onToggle={() => toggleProject(group.key)}
                    onNewChat={() => onNewProjectSession(group.repoPath)}
                    actions={projectActions}
                  />
                  {/* The project's row and its chats' rows keep the same 1px gap
                      between them, so two highlighted rows never touch. */}
                  <Fold open={!collapsed} className={cn(GROUP_BODY, "pt-px")}>
                    {() => (
                      <>
                        {visibleSessions.map((summary) => renderSessionRow(summary, "project"))}
                        {extraCount > 0 && (
                          <button
                            type="button"
                            onClick={() => toggleAllSessions(group.key)}
                            aria-expanded={expanded}
                            data-testid={expanded ? "project-show-less" : "project-show-more"}
                            className={cn(ROW, "pl-7 text-ui-12 text-ui-text-3 hover:text-ui-text-2")}
                          >
                            {expanded ? t("Show less") : t(appSentence(`Show ${extraCount} more`))}
                          </button>
                        )}
                      </>
                    )}
                  </Fold>
                </section>
              );
            })
          )}

          {archivedSessions.length > 0 && (
            <section className="mt-1 min-w-0" data-testid="archived-group">
              <button type="button" onClick={() => updateSidebarSections((sections) => ({ archivedCollapsed: !sections.archivedCollapsed }))} aria-expanded={!archivedCollapsed} data-testid="archived-toggle" className={SECTION_TOGGLE}>
                <span className="min-w-0 flex-1 truncate">{t("Archived")}</span>
                <FoldCaret />
                <span className="tabular-nums text-ui-11 font-normal">{archivedSessions.length}</span>
              </button>
              <Fold open={!archivedCollapsed} motion="fade" className={GROUP_BODY}>{() => archivedSessions.map((summary) => renderSessionRow(summary, "archived"))}</Fold>
            </section>
          )}
        </SidebarSessionContextMenu>
      </ScrollArea>

      <ServerRefusal onOpen={() => onOpenSettings("general")} />

      <div className="flex h-11 shrink-0 items-center gap-0.5 border-t border-ui-border-subtle px-2">
        <div className="min-w-0 flex-1">
          <SidebarNavItem icon={GearSixIcon} label={t("Settings")} onClick={() => onOpenSettings()} testId="sidebar-settings" />
        </div>
        <MachinesMark onOpen={() => onOpenSettings("machines")} />
        {footerActions}
      </div>

      <DeleteConfirmationDialog
        open={Boolean(deleteTarget)}
        title={t("Delete chat permanently?")}
        description={deleteTarget
          ? t("“{title}” and its saved messages will be permanently deleted. This cannot be undone.", { title: deleteTarget.title })
          : t("This chat and its saved messages will be permanently deleted.")}
        confirmLabel={t("Delete permanently")}
        pending={deletePending}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(undefined);
        }}
        onConfirm={async () => {
          if (!deleteTarget || !onDelete) return;
          setDeletePending(true);
          try {
            await onDelete(deleteTarget.id);
            setDeleteTarget(undefined);
          } finally {
            setDeletePending(false);
          }
        }}
      />
    </aside>
  );
});
Sidebar.displayName = "Sidebar";

const SECTION_LABEL = "flex h-6 min-w-0 items-center gap-1 px-2 pt-1 text-left text-ui-12 font-medium text-ui-text-3";
/** A section heading that folds its group: the whole row is the target. */
const SECTION_TOGGLE = cn(SECTION_LABEL, "w-full rounded-ui-8 hover:text-ui-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-focus-ring");
const GROUP_BODY = "flex min-w-0 flex-col gap-px";

/** A top-level list of chats (Pinned, Recents): a heading that folds it. */
function SidebarSection({
  label,
  testId,
  open,
  onOpenChange,
  children
}: {
  label: string;
  testId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <section className="min-w-0 pb-1" data-testid={testId}>
      <button type="button" onClick={() => onOpenChange(!open)} aria-expanded={open} data-testid={`${testId}-toggle`} className={SECTION_TOGGLE}>
        <span className="min-w-0 truncate">{label}</span>
        <FoldCaret />
      </button>
      <Fold open={open} className={GROUP_BODY}>{children}</Fold>
    </section>
  );
}
