import React from "react";
import { createRoot } from "react-dom/client";
import { loadComposerDrafts, loadSavedDrafts } from "./app/composer-draft-store";
import { startRendererCrashReporting } from "./app/crash-reporting";
import type { ChatParticipant } from "../shared/types";
import { FilesIcon, IconContext, TerminalWindowIcon, XCircleIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { WindowActions } from "./components/shell/window-actions";
import { ThemeProvider } from "./components/theme-provider";
import { AppLoadingState } from "./components/loading-states";
import { AppShell, ScreenNavigationContext, Sidebar, TitleRowControls, TopBar } from "./components/shell";
import { SettingsSidebar } from "./components/settings/settings-sidebar";
import { ConversationPanel } from "./components/conversation/conversation-panel";
import { hearPapersInWindows } from "./components/artifacts/papers-in-windows";
import { useArtifacts } from "./components/artifacts/use-artifacts";
import { useFileEditLifecycle } from "./app/use-file-edit-lifecycle";
import { IconButton } from "./components/primitives";
import { ChatAccordLauncherDialog } from "./components/chat/chat-accord-launcher-dialog";
import { ChatSearchModal } from "./components/search/chat-search-modal";
import { AppDialogs } from "./app/app-dialogs";
import { ChatTopBarTitle } from "./components/chat/chat-top-bar-title";
import { ChatClassicOnly, ChatViewHeaderControls } from "./components/chat/chat-view-switch";
import { mainSessionProviderOptions } from "../shared/mainSessionProviders";
import { useSessionsMemberSettings } from "./app/sessions-member-settings";
import { forkToNewChatReasonFor, useMachineForkSupport } from "./components/chat/use-fork-to-new-chat";
import { chatViewFor } from "../shared/mainSession";
import { chatRoleLabel } from "./components/chat/chat-conversation-data";
import { useAppState } from "./app/app-state";
import { useConversationActions } from "./app/use-conversation-actions";
import { useAppEffects } from "./app/use-app-effects";
import { useChatActions } from "./app/use-chat-actions";
import { useSettingsActions } from "./app/use-settings-actions";
import { useAppViewModel } from "./app/use-app-view-model";
import { useChatsWithBackgroundWork } from "./app/use-chats-with-background-work";
import { useCustomAvatarLibrary } from "./components/avatar/custom-avatars";
import { useChatSearch } from "./app/use-chat-search";
import { useChatSearchShortcut } from "./app/chat-search-shortcut";
import { useAppNavigation } from "./app/use-app-navigation";
import { useTaskChatOpens } from "./components/tasks/use-task-chat-opens";
import { TasksBoardApp } from "./components/tasks/board/tasks-board-app";
import { isTasksBoardPage } from "./components/tasks/board/use-board";
import { PapersApp } from "./components/paper-window/papers-app";
import { isPapersPage } from "./components/paper-window/use-paper-tabs";
import { AppNotices } from "./app/app-notices";
import { DictationHoldKey } from "./components/chat/dictation-hold-key";
import { CHAT_SPLIT_WORKSPACE_MIN_WIDTH } from "./lib/chat-split-sizing";
import { ChatBackgroundTasksContext } from "./components/chat/chat-roster-status";
import { ChatEnvironmentPendingContext } from "./components/chat/chat-environment-pending";
import { TerminalPanel } from "./components/terminal/terminal-panel";
import { useTerminalPanel } from "./components/terminal/use-terminal-panel";
import { useWindowRoom } from "./app/window-room";
import { useWindowScreenReport, windowScreenView } from "./app/window-screen";
import { TopBarPlanUsage } from "./components/chat/plan-usage/top-bar-plan-usage";
import { useAppAccord } from "./app/use-app-accord";
import { usePluginNewChat } from "./app/use-plugin-new-chat";
import { AppChatContexts } from "./app/app-chat-contexts";
import { useAppChatContexts } from "./app/use-app-chat-contexts";
import { useChatForks } from "./app/use-chat-forks";
import { useSidebarFocusSwitch } from "./app/use-sidebar-focus-switch";
import { useScreenNavigation } from "./app/use-screen-navigation";
import { AppSettingsView } from "./app/app-settings-view";
import { AppNewChatScreen } from "./app/app-new-chat-screen";
import { AppRosterMenu } from "./app/app-roster-menu";
import { useProjectFiles } from "./app/use-project-files";
import { useBrowserPanel } from "./app/use-browser-panel";
import { ExternalLinkContext } from "./components/browser/external-link-context";
import { ProjectFilesAppContext } from "./components/project-files/project-files-actions";
import { AppLanguageSync, I18nProvider, t, useLocale, type AppText } from "./lib/i18n";
import "./styles/app.css";
function App(): JSX.Element {
  useLocale();
  const state = useAppState();
  // Drawn avatars live as files in userData; loading them here is what makes a
  // member's own picture appear in the timeline and the roster after a restart.
  useCustomAvatarLibrary(state.settings.chatCustomAvatars);
  const [searchOpen, setSearchOpen] = React.useState(false);
  // Not from Settings: a result would leave it and drop an unsaved edit.
  useChatSearchShortcut(() => {
    if (state.railView !== "settings") setSearchOpen(true);
  });
  const conversationActions = useConversationActions(state);
  const chatSearch = useChatSearch(searchOpen);
  const chatActions = useChatActions(state, conversationActions);
  const settingsActions = useSettingsActions(state);
  useAppEffects(state, conversationActions.refreshAll, conversationActions.refreshAgents);
  const view = useAppViewModel(state);
  const backgroundWorkIds = useChatsWithBackgroundWork();
  const machineForkSupport = useMachineForkSupport();
  const artifacts = useArtifacts(state.conversation?.id, state.openingConversationId);
  // A new terminal opens in the project of the chat in view, or of the new
  // chat being set up; with neither, in the home folder.
  const terminal = useTerminalPanel(
    view.activeChatConversation?.repoPath ?? (!state.initializing && !view.hasResultContext ? state.repoPath : undefined),
    !state.initializing
  );
  const accord = useAppAccord(state, view);
  const { accordDialogOpen, setAccordDialogOpen, accordDialogNames, accordEligibleParticipants, accordMain, accordAgents, accordState, accordDisabledReason, canStartAccord } = accord;
  const { newChatPrefill, tryPluginInNewChat } = usePluginNewChat(state, conversationActions);

  const navigation = useAppNavigation(state, conversationActions);
  const projectFiles = useProjectFiles({ activeChat: view.activeChatConversation, projectGroups: view.projectSessionGroups, artifacts, terminal, openChat: navigation.openChat, enabled: state.railView === "chats" });
  const browser = useBrowserPanel({ activeChat: view.activeChatConversation, artifacts, enabled: state.railView === "chats" });
  useTaskChatOpens(navigation);
  useFileEditLifecycle({ conversationId: state.conversation?.id, artifacts, openChat: navigation.openChat });
  const { forkToNewChat, ...chatContexts } = useAppChatContexts(state, chatActions, navigation);
  const chatForks = useChatForks(state, chatActions, navigation.openChat, machineForkSupport);
  const { openSettingsSection } = navigation;
  const { focusAfterSwitch, collapseSidebar, expandSidebar, closeSettings } = useSidebarFocusSwitch(state, navigation);
  const screenNavigation = useScreenNavigation(state, navigation, conversationActions);

  const isNewChatScreen = !state.initializing && !view.hasResultContext;
  useWindowScreenReport(windowScreenView({
    initializing: state.initializing,
    railView: state.railView,
    settingsSection: state.activeSettingsSection,
    hasResultContext: view.hasResultContext,
    hasChat: Boolean(view.activeChatConversation)
  }), terminal.open);
  // Settings is laid out for a wide window, its sidebar shown or not.
  useWindowRoom(!state.sidebarCollapsed || state.railView === "settings");
  const topBarTitle = view.activeChatConversation
    ? <ChatTopBarTitle conversation={view.activeChatConversation} onRenameTitle={chatActions.renameChatConversation} />
    : view.hasResultContext
      ? state.conversation?.title ?? view.openingConversation?.title ?? t("Chat")
      : t("New chat");
  const topBarLeading = state.railView === "chats" && state.sidebarCollapsed ? (
    <TitleRowControls sidebarExpanded={false} onToggleSidebar={expandSidebar} />
  ) : undefined;
  const windowActions = React.useMemo(() => <WindowActions />, []);
  // The sidebar's handlers stay the same functions: it is not drawn again for them.
  const sidebarHandlers = {
    showView: navigation.showView, openSettingsSection, focusAfterSwitch, openChat: navigation.openChat,
    newChatSession: conversationActions.newChatSession, newProjectSession: conversationActions.newProjectSession,
    setChatArchived: chatActions.setChatArchived, deleteChatConversation: chatActions.deleteChatConversation,
    setChatPinned: chatActions.setChatPinned, collapseSidebar
  };
  const sidebarHandlersRef = React.useRef(sidebarHandlers);
  sidebarHandlersRef.current = sidebarHandlers;
  React.useEffect(() => window.consensus?.onMachinesNoticeOpened?.(() => sidebarHandlersRef.current.openSettingsSection("machines")), []);
  const handleSidebarOpenSearch = React.useCallback(() => setSearchOpen(true), []);
  const handleSidebarOpenSettings = React.useCallback((section?: "machines" | "general") => {
    if (section) sidebarHandlersRef.current.openSettingsSection(section);
    else sidebarHandlersRef.current.showView("settings");
    sidebarHandlersRef.current.focusAfterSwitch("settings-back-to-chats");
  }, []);
  const handleSidebarSelect = React.useCallback((id: string) => sidebarHandlersRef.current.openChat(id), []);
  const handleSidebarNewSession = React.useCallback(() => void sidebarHandlersRef.current.newChatSession(), []);
  const handleSidebarNewProjectSession = React.useCallback((projectRepoPath?: string) => void sidebarHandlersRef.current.newProjectSession(projectRepoPath), []);
  const handleSidebarArchive = React.useCallback((id: string) => void sidebarHandlersRef.current.setChatArchived(id, true), []);
  const handleSidebarUnarchive = React.useCallback((id: string) => void sidebarHandlersRef.current.setChatArchived(id, false), []);
  const handleSidebarDelete = React.useCallback((id: string) => sidebarHandlersRef.current.deleteChatConversation(id), []);
  const handleSidebarSetPinned = React.useCallback((id: string, pinned: boolean) => void sidebarHandlersRef.current.setChatPinned(id, pinned), []);
  const handleSidebarToggle = React.useCallback(() => sidebarHandlersRef.current.collapseSidebar(), []);
  const terminalToggle = <IconButton label={t("Terminal")} icon={TerminalWindowIcon} data-testid="terminal-toggle" pressed={terminal.open} onClick={terminal.toggle} tooltip={t("Terminal (Ctrl+`)")} />;
  // Fork to new chat (src/shared/forkToNewChat.ts): why a member of the open
  // chat cannot be copied into a new chat's main session now.
  const forkToNewChatReason = (participant: ChatParticipant): AppText | undefined => view.activeChatConversation
    ? forkToNewChatReasonFor(participant, view.activeChatConversation, state.agents, state.settings, machineForkSupport)
    : "Open its chat first.";
  const rosterMenu = (memberId?: string, trigger?: React.ReactNode): JSX.Element | null => (
    <AppRosterMenu state={state} view={view} conversationActions={conversationActions} chatActions={chatActions} forkToNewChat={forkToNewChat} forkToNewChatReason={forkToNewChatReason} memberId={memberId} trigger={trigger} />
  );
  // The sessions view's settings of one member: controls under its composer,
  // its … actions in its session's header, the main session's in the title's menu.
  const sessionsMember = useSessionsMemberSettings({ view, chatActions, forkToNewChat, forkToNewChatReason,
    providerOptions: mainSessionProviderOptions(state.agents, state.settings.providers, state.settings.cliProviderHosts) });
  const handleOpenAccord = React.useCallback(() => setAccordDialogOpen(true), []);
  const topBarPlanUsage = (
    <TopBarPlanUsage agents={state.agents} providers={state.settings.providers} />
  );
  const topBarActions = isNewChatScreen ? (
    <>
      {topBarPlanUsage}
      {terminalToggle}
    </>
  ) : (
    <>
      {topBarPlanUsage}
      {/* The open chat's view switch and members button (its chat view provides them). */}
      <ChatViewHeaderControls />
      {projectFiles.toggle}
      {browser.toggle}
      {terminalToggle}
      {state.busy && (
        <Button variant="outline" size="sm" onClick={() => void conversationActions.cancelReview()}>
          <XCircleIcon aria-hidden />
          {t("Stop")}
        </Button>
      )}
      {view.activeChatConversation && (
        // The sessions view unifies Artifacts and Files inside its Side panel.
        <ChatClassicOnly>
          <IconButton
            label={t("Papers")}
            icon={FilesIcon}
            data-artifacts-trigger="true"
            pressed={artifacts.panelOpen && !artifacts.fileTarget}
            // While a file is shown, the button switches the panel to artifacts.
            onClick={() => (artifacts.panelOpen && !artifacts.fileTarget ? artifacts.closePanel() : artifacts.openPanel())}
            tooltip={t("Papers: lasting shared texts (plans, QA cases, decisions) with versions and sign-off")}
          />
          {rosterMenu()}
        </ChatClassicOnly>
      )}
    </>
  );
  const chatUsesInlineTopBar = state.railView === "chats" && Boolean(view.activeChatConversation);
  const chatTopBar = <TopBar leading={topBarLeading} title={topBarTitle} actions={topBarActions} className={isNewChatScreen ? "new-chat-topbar" : undefined} />;
  const conversationPanel = view.hasResultContext ? (
    <ConversationPanel
      state={state}
      view={view}
      conversationActions={conversationActions}
      chatActions={chatActions}
      settingsActions={settingsActions}
      accordDisabledReason={accordDisabledReason}
      accordNeedsAgent={accordState?.kind === "add-agent"}
      onOpenAccord={handleOpenAccord}
      renderMemberSettings={sessionsMember.actions}
      renderMemberChip={sessionsMember.controls}
      mainSessionActions={sessionsMember.mainSessionActions}
      topBar={chatUsesInlineTopBar ? chatTopBar : undefined}
      artifacts={artifacts}
      messageFork={chatForks.messages}
    />
  ) : undefined;
  const shellTopBar = state.railView === "settings" || chatUsesInlineTopBar
    ? null
    : chatTopBar;

  const shell = (
    <AppShell
      sidebarCollapsed={state.sidebarCollapsed}
      sidebarWidth={state.sidebarWidth}
      onSidebarWidthChange={state.setSidebarWidth}
      // New chat keeps the chat's workspace width, so its composer stays put
      // when the chat opens.
      minWorkspaceWidth={view.hasResultContext || isNewChatScreen ? CHAT_SPLIT_WORKSPACE_MIN_WIDTH : undefined}
      className={isNewChatScreen ? "is-new-chat-screen" : undefined}
      sidebar={
        state.railView === "settings" ? (
          <SettingsSidebar
            section={state.activeSettingsSection}
            onSectionChange={state.setActiveSettingsSection}
            onBackToChats={closeSettings}
            onToggleSidebar={collapseSidebar}
            footerActions={windowActions}
          />
        ) : (
          <Sidebar
            pinnedSessions={view.pinnedSessions}
            recentSessions={view.recentSessions}
            projectGroups={view.projectSessionGroups}
            archivedSessions={view.archivedSessions}
            activeId={state.conversation?.id}
            pendingId={state.openingConversationId}
            busy={state.busy}
            loading={state.historyLoading}
            unreadIds={state.unreadConversationIds}
            backgroundWorkIds={backgroundWorkIds}
            onOpenSearch={handleSidebarOpenSearch}
            onOpenSettings={handleSidebarOpenSettings}
            onSelect={handleSidebarSelect}
            onNewSession={handleSidebarNewSession}
            onNewProjectSession={handleSidebarNewProjectSession}
            projectActions={projectFiles.sidebarActions}
            onArchive={handleSidebarArchive}
            onUnarchive={handleSidebarUnarchive}
            onDelete={handleSidebarDelete}
            onSetPinned={handleSidebarSetPinned}
            chatFork={chatForks.sidebar}
            onToggleSidebar={handleSidebarToggle}
            footerActions={windowActions}
          />
        )
      }
      topBar={shellTopBar}
      bottomPanel={<TerminalPanel state={terminal} />}
    >
      <AppLanguageSync language={state.settings.language} initializing={state.initializing} onSettings={state.setSettings} />

      <AppNotices
        error={state.error}
        warnings={view.visibleWarnings}
        warningScope={view.warningScope}
        noticeText={view.noticeText}
        crashReportsNotice={state.settings.crashReportsNotice}
        onDismissCrashReportsNotice={() => void settingsActions.dismissCrashReportsNotice()}
        onOpenCrashReportsSetting={() => {
          openSettingsSection("general");
          void settingsActions.dismissCrashReportsNotice();
        }}
        conversationId={state.conversation?.id}
        setError={(value) => state.setError(value)}
        setWarnings={state.setWarnings}
        setDismissedWarningKeysByScope={state.setDismissedWarningKeysByScope}
      />

      <AppDialogs onOpenConversation={navigation.openChat} rememberAgentsAfterRestart={settingsActions.setAgentsAfterRestart} />
      <ChatSearchModal
        open={searchOpen}
        query={chatSearch.query}
        loading={chatSearch.loading}
        loadingMore={chatSearch.loadingMore}
        response={chatSearch.response}
        onOpenChange={setSearchOpen}
        onQueryChange={chatSearch.setQuery}
        onClear={chatSearch.clear}
        onLoadMore={chatSearch.loadMore}
        onOpenConversation={navigation.openChat}
        onOpenMessage={navigation.openChatMessage}
      />

      {view.activeChatConversation && accordDialogOpen && (
        <ChatAccordLauncherDialog
          open={accordDialogOpen}
          participants={accordEligibleParticipants}
          providers={accordAgents}
          mainSession={accordMain}
          disabled={!canStartAccord}
          participantRoleLabel={(participant) => chatRoleLabel(state.settings.chatRoleConfigs, participant)}
          onOpenChange={setAccordDialogOpen}
          onStart={chatActions.startChatAccord}
          sessions={chatViewFor(view.activeChatConversation.metadata) === "sessions"}
          sessionsNames={accordDialogNames}
        />
      )}

      {state.railView === "settings" ? (
        <AppSettingsView state={state} settingsActions={settingsActions} onTryPluginInChat={tryPluginInNewChat} onExpandSidebar={expandSidebar} onClose={closeSettings} />
      ) : state.initializing ? (
        <div className="content-area compose-layout">
          <AppLoadingState />
        </div>
      ) : (
        <div className={`content-area ${view.hasResultContext ? "result-layout" : "compose-layout"}`}>
          {!view.hasResultContext && (
            <section className="composer new-chat-composer">
              <AppNewChatScreen state={state} conversationActions={conversationActions} chatActions={chatActions} navigation={navigation} newChatPrefill={newChatPrefill} />
            </section>
          )}

          {conversationPanel}
        </div>
      )}
    </AppShell>
  );
  return (
    <ChatBackgroundTasksContext.Provider value={view.participantBackgroundTasksById}>
      <ChatEnvironmentPendingContext.Provider value={view.participantEnvironmentPending}>
        <AppChatContexts {...chatContexts}>
          <ProjectFilesAppContext.Provider value={projectFiles.appActions}>
            <ExternalLinkContext.Provider value={browser.openLink}>
              <ScreenNavigationContext.Provider value={screenNavigation}>{shell}</ScreenNavigationContext.Provider>
              {browser.linkQuestion}
            </ExternalLinkContext.Provider>
          </ProjectFilesAppContext.Provider>
        </AppChatContexts>
      </ChatEnvironmentPendingContext.Provider>
    </ChatBackgroundTasksContext.Provider>
  );
}

startRendererCrashReporting();

// Every icon in the app: Phosphor regular at 16px unless its owner sizes it.
const ICON_DEFAULTS = { size: 16, weight: "regular" } as const;

// Unsent drafts are read before the app is drawn, so every composer starts
// with its own (composer-draft-store.ts); drafts that cannot be read never
// keep the app from opening. The task board has no composer: its window
// leaves them to the app's window, whose start settles them; a window of
// papers only reads what that one keeps.
const { hash } = window.location;
if (!isTasksBoardPage(hash) && !isPapersPage(hash)) hearPapersInWindows();
const draftsLoaded = isTasksBoardPage(hash) ? Promise.resolve() : isPapersPage(hash) ? loadSavedDrafts() : loadComposerDrafts();
void draftsLoaded.catch(() => undefined).then(() => createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <IconContext.Provider value={ICON_DEFAULTS}>
          <TooltipProvider>
            {/* The task board, and papers, are windows of their own on the same page (#tasks, #papers). */}
            {isTasksBoardPage(hash) ? <TasksBoardApp /> : isPapersPage(hash) ? <PapersApp /> : <App />}
            <DictationHoldKey />
            <Toaster richColors position="bottom-right" />
          </TooltipProvider>
        </IconContext.Provider>
      </ThemeProvider>
    </I18nProvider>
  </React.StrictMode>
));
