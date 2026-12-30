import { useState, type ReactNode } from "react";
import { CaretRightIcon, PlusIcon, PushPinIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { Spinner } from "@/components/ui/spinner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ACCORD_NEEDS_AGENT_LINE, ACCORD_NEEDS_AGENT_SETUP_LINE } from "../../../shared/accordCandidates";
import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import type { MachineListResult } from "../../../shared/machineLink";
import type { SessionsMemberRow } from "../../../shared/mainSessionView";
import { reasoningEffortOptionsForProvider } from "../../../shared/reasoningEffort";
import { subagentMemberRuntime } from "../../../shared/subagentProviders";
import type { ChatParticipant, ChatProviderKind } from "../../../shared/types";

import { IconButton } from "../primitives";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import { SidePanelSection, SidePanelSubfold } from "../side-panel/side-panel-section";
import { ChatSubagentSettings } from "./chat-subagent-settings";
import { ProviderIcon } from "./provider-icon";
import { hasThreadOverride, type SubagentPanelProvider } from "./subagent-panel";
import { useSubagentProvidersActions } from "./subagent-providers-context";
import { chipModelLabel, useMemberModelCatalog } from "./chat-member-model-name";

import { defaultModelOf } from "./chat-model-access-picker";
import { MemberPlanUsageRing } from "./plan-usage/plan-usage-ring";
import { labelOf } from "./use-model-effort-choices";

export type SubagentMainSession = Pick<ChatParticipant, "kind" | "model" | "reasoningEffort" | "hostId" | "homeMachineId" | "cloudRun">;

/** The Agents list opened from the Accord button, when Accord needs one more
 *  agent: a new key each time. */
export interface SubagentAddRequest {
  key: number;
  forAccord?: boolean;
}

/** The side panel's Agents (variant B, the User, 2026-11-26): a quiet row per
 *  CLI the main session gives tasks to (every CLI ready here, less those this
 *  chat took out), its model and effort beside it, its sessions folded under
 *  it until the row is opened. Add brings back a CLI this chat took out, and
 *  shows only when there is one. */
export function ChatSubagentsSection(props: {
  providers: SubagentPanelProvider[];
  /** The CLIs this chat took out that it can have back. */
  addable: readonly ChatProviderKind[];
  /** The CLIs are still being checked: nothing to say about an empty list yet. */
  checking: boolean;
  main?: SubagentMainSession;
  machines: MachineListResult;
  add?: SubagentAddRequest;
  renderRow: (row: SessionsMemberRow) => JSX.Element;
  /** Folded state remembered per chat (open by default without tasks, folded with tasks). */
  fold?: { open: boolean; toggle: () => void };
  /** Earlier and removed agent sessions folded inside Agents. */
  history?: { count: number; open: boolean; onToggle: () => void; content: ReactNode };
}): JSX.Element {
  useLocale();
  const actions = useSubagentProvidersActions();
  const [open, setOpen] = useState<ReadonlySet<ChatProviderKind>>(new Set());
  // The Accord's request to add an agent, once Add was opened for it: Add does
  // not open again for it when it shows again later.
  const [answered, setAnswered] = useState<number>();
  const [dismissedAddKey, setDismissedAddKey] = useState<number>();
  const running = props.providers.reduce((count, provider) => count + provider.running, 0);
  const waiting = props.providers.reduce((count, provider) => count + provider.waiting, 0);
  const toggle = (kind: ChatProviderKind): void => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(kind)) next.add(kind);
    return next;
  });
  const canAdd = props.addable.length > 0;
  // Accord needs one more agent and none can be added here: one is set up
  // first. Not said while the CLIs are still being checked.
  const accordSetup = Boolean(props.add?.forAccord) && !canAdd && !props.checking;
  // That line answered the request: a CLI taken out afterwards does not open Add by itself.
  if (accordSetup && props.add && answered !== props.add.key) setAnswered(props.add.key);
  const empty = props.providers.length === 0 && !props.checking;
  // User-initiated Accord setup temporarily reveals Agents without overwriting saved fold state.
  const forcedOpenForAdd = props.add !== undefined && dismissedAddKey !== props.add.key;
  const effectiveFold = props.fold
    ? (forcedOpenForAdd
      ? {
          open: true,
          toggle: () => {
            setDismissedAddKey(props.add!.key);
            if (props.fold!.open) props.fold!.toggle();
          }
        }
      : props.fold)
    : undefined;
  const headerStatus = (running > 0 || waiting > 0) ? (
    <>
      {running > 0 && (
        <span className="chat-side-status is-info" data-testid="chat-subagents-running">
          {t("{count} running", { count: running })}
        </span>
      )}
      {waiting > 0 && (
        <span className="chat-side-status is-warning" data-testid="chat-subagents-waiting">
          {t("{count} waiting", { count: waiting })}
        </span>
      )}
    </>
  ) : undefined;
  return (
    <SidePanelSection
      title={tc("chat", "Agents")}
      count={props.providers.length}
      fold={effectiveFold}
      status={headerStatus}
      testId="chat-members-agents"
      foldTestId="chat-agents-fold"
      action={canAdd ? (
        <ChatSubagentAdd
          key={props.add?.key}
          addable={props.addable}
          openAtStart={Boolean(props.add?.forAccord) && props.add?.key !== answered}
          note={props.add?.forAccord ? t(ACCORD_NEEDS_AGENT_LINE) : undefined}
          onClosed={() => setAnswered(props.add?.key)}
        />
      ) : undefined}
    >
      {(empty || accordSetup) && (
        <div className="chat-subagents-empty" data-testid="chat-subagents-empty">
          <p className={accordSetup ? "is-note" : undefined} data-testid={accordSetup ? "chat-subagents-note" : undefined}>
            {t(accordSetup ? ACCORD_NEEDS_AGENT_SETUP_LINE : canAdd ? "This thread has no agents. Add one back with +." : "No CLI is ready. Set one up in Settings.")}
          </p>
          {!canAdd && actions && <Button size="xs" variant="ghost" onClick={actions.openSetup} data-testid="chat-subagents-setup">{t("Set up")}</Button>}
        </div>
      )}
      {props.providers.map((provider) => (
        <SubagentRow key={provider.kind} provider={provider} open={open.has(provider.kind)} onToggle={() => toggle(provider.kind)}
          onMemberAdded={() => setOpen((current) => new Set(current).add(provider.kind))}
          main={props.main} machines={props.machines} renderRow={props.renderRow} />
      ))}
      {props.history && (
        <SidePanelSubfold
          title={t("History")}
          count={props.history.count}
          open={props.history.open}
          onToggle={props.history.onToggle}
          testId="chat-members-history"
          toggleTestId="chat-members-history-toggle"
        >
          {props.history.content}
        </SidePanelSubfold>
      )}
    </SidePanelSection>
  );
}

function SubagentRow(props: {
  provider: SubagentPanelProvider;
  open: boolean;
  onToggle: () => void;
  /** A member was added on it with +: its sessions show, the new one among them. */
  onMemberAdded: () => void;
  main?: SubagentMainSession;
  machines: MachineListResult;
  renderRow: (row: SessionsMemberRow) => JSX.Element;
}): JSX.Element {
  useLocale();
  const { provider } = props;
  return (
    <div className={`chat-subagent${props.open ? " is-open" : ""}${provider.offList ? " is-off-list" : ""}`} data-testid="chat-subagent" data-provider-kind={provider.kind}>
      <div className="chat-subagent-row">
        <button type="button" className="chat-subagent-toggle" aria-expanded={props.open} onClick={props.onToggle} data-testid="chat-subagent-toggle">
          <CaretRightIcon className="chat-subagent-caret" size={12} aria-hidden />
          <ProviderIcon kind={provider.kind} label={provider.label} className="chat-provider-icon" bare />
          <span className="chat-subagent-name">{provider.label}</span>
          {!props.open && <SubagentCount provider={provider} />}
        </button>
        {provider.needsSignIn
          // In the values' place: no member runs on them until then; its settings show them.
          ? <span className="chat-side-status is-warning chat-subagent-needs-sign-in" data-testid="chat-subagent-needs-sign-in">{t("Needs sign-in")}</span>
          : <SubagentValues provider={provider} main={props.main} machines={props.machines} />}
        {!provider.offList && !provider.needsSignIn && <SubagentAddMember provider={provider} onAdded={props.onMemberAdded} />}
        {!provider.offList && <ChatSubagentSettings provider={provider} />}
      </div>
      <Fold open={props.open} className="chat-side-fold-body">
        {() => provider.rows.length > 0
          ? <ul className="chat-agent-list chat-subagent-sessions">{provider.rows.map(props.renderRow)}</ul>
          : <p className="chat-subagent-none">{t(provider.offList ? "Not in this thread's agents any more." : "No tasks yet.")}</p>}
      </Fold>
    </div>
  );
}

/** + on a CLI's row (the User, 2026-12-18): a new member on that CLI, on the
 *  row's model and effort, that waits until she writes to it. */
function SubagentAddMember(props: { provider: SubagentPanelProvider; onAdded: () => void }): JSX.Element | null {
  useLocale();
  const actions = useSubagentProvidersActions();
  const [busy, setBusy] = useState(false);
  if (!actions) {
    return null;
  }
  const add = async (): Promise<void> => {
    setBusy(true);
    const ok = await actions.addMember(props.provider.kind);
    setBusy(false);
    if (ok) props.onAdded();
  };
  const label = t("New {provider} member", { provider: props.provider.label });
  return (
    <IconButton icon={busy ? AddingMemberSpinner : PlusIcon} label={label} tooltip={label} disabled={busy}
      onClick={() => void add()} data-testid="chat-subagent-add-member" data-busy={busy ? "true" : undefined} />
  );
}

/** Adding takes seconds (the CLI is checked first), so the + turns into the app's spinner meanwhile. */
function AddingMemberSpinner(props: { className?: string }): JSX.Element {
  return <Spinner className={props.className} />;
}

/** How many of its sessions work now (amber while one waits for the User). */
function SubagentCount(props: { provider: SubagentPanelProvider }): JSX.Element | null {
  const active = props.provider.running + props.provider.waiting;
  if (active === 0) {
    return null;
  }
  return (
    <span className={`chat-side-status ${props.provider.waiting > 0 ? "is-warning" : "is-info"}`} data-testid="chat-subagent-count">
      {active}
    </span>
  );
}

/** Its model and effort as quiet text, a pin when this thread set them. With
 *  nothing set, what its members will run on: the main session's own model and
 *  effort for the same CLI, else the CLI's default. */
function SubagentValues(props: { provider: SubagentPanelProvider; main?: SubagentMainSession; machines: MachineListResult }): JSX.Element {
  useLocale();
  const { provider } = props;
  const { catalog } = useMemberModelCatalog({ kind: provider.kind });
  // As delegation.ts gives them: the main session's model only when nothing
  // is set for its CLI, its effort only with its own model.
  const runtime = subagentMemberRuntime(provider, props.main);
  const modelId = runtime.model;
  const account = {
    kind: provider.kind,
    model: modelId,
    hostId: runtime.hostId,
    homeMachineId: props.main?.homeMachineId,
    cloudRun: props.main?.cloudRun
  };
  const found = modelId ? catalog?.models.find((item) => item.id === modelId) : undefined;
  const model = found ? chipModelLabel(found) : modelId ?? t("Default");
  const effortId = runtime.reasoningEffort;
  const effort = effortId ? labelOf(reasoningEffortOptionsForProvider(provider.kind), effortId) : undefined;
  return (
    <>
      <MemberPlanUsageRing participant={account} hoverSide="left" machines={props.machines} defaultModel={defaultModelOf(catalog, catalog?.startDefaults?.model)?.id} />
      <span className="chat-subagent-values" data-testid="chat-subagent-values">
        {hasThreadOverride(provider) && <PushPinIcon size={12} aria-label={t("Set for this thread")} />}
        <span className={provider.model ? "is-set" : undefined}>{model}</span>
        {effort && <span className={provider.reasoningEffort ? "is-set" : undefined}>{effort}</span>}
      </span>
    </>
  );
}

function ChatSubagentAdd(props: {
  addable: readonly ChatProviderKind[];
  openAtStart: boolean;
  note?: string;
  onClosed: () => void;
}): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(props.openAtStart);
  const change = (next: boolean): void => {
    setOpen(next);
    if (!next) props.onClosed();
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <IconButton size="xs" icon={PlusIcon} label={t("Add agent")} tooltip={t("Add agent")} data-testid="chat-subagent-add" />
      </PopoverTrigger>
      <PopoverContent align="end" className="chat-subagent-pop w-[300px] gap-0 p-0">
        {props.note && <p className="chat-subagent-pick-note" data-testid="chat-subagents-note">{props.note}</p>}
        <SubagentPickList addable={props.addable} onAdded={() => change(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** The CLIs this chat took out that are ready here, to bring back. */
function SubagentPickList(props: { addable: readonly ChatProviderKind[]; onAdded: () => void }): JSX.Element | null {
  useLocale();
  const actions = useSubagentProvidersActions();
  const [busy, setBusy] = useState(false);
  if (!actions) {
    return null;
  }
  const add = async (kind: ChatProviderKind): Promise<void> => {
    setBusy(true);
    const ok = await actions.update({ type: "add", kind });
    setBusy(false);
    if (ok) props.onAdded();
  };
  return (
    <div className="chat-subagent-pick" data-testid="chat-subagent-pick">
      {props.addable.map((kind) => {
        const label = CLI_PROVIDER_SETUP[kind].label;
        return (
          <div className="chat-subagent-pick-row" key={kind} data-provider-kind={kind}>
            <ProviderIcon kind={kind} label={label} className="chat-provider-icon" bare />
            <span className="chat-subagent-pick-name">{label}</span>
            <span className="grow" />
            <Button size="xs" variant="ghost" disabled={busy} data-testid="chat-subagent-pick-add" onClick={() => void add(kind)}>{t("Add")}</Button>
          </div>
        );
      })}
    </div>
  );
}
