import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardTextIcon, EyeIcon, LockSimpleIcon, PencilLineIcon, ShieldCheckIcon, ShieldSlashIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../shared/agentPermissions";
import {
  applyChatAccessOption,
  chatAccessMenuOptions,
  chatAccessModeSet,
  accessConfirmation,
  codexPlanModeOn,
  confirmsBeforeChoosing,
  selectedChatAccessOption,
  withCodexPlanMode,
  type ChatAccessConfirmation,
  type ChatAccessOption
} from "../../../shared/chatAccessModes";
import { memberAsItRunsNow } from "../../../shared/forkToNewChat";
import type { ChatParticipant } from "../../../shared/types";
import type { ChatModelAccessPatch, ChatModelAccessValue } from "./chat-model-access-picker";
import { ComposerMenu, ComposerMenuItem, ComposerMenuNote, ComposerMenuSection } from "./composer-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import { useComposerFooterSlot } from "./composer-context";

// The permission mode control under a sessions-view composer and Codex's
// Plan mode beside it (src/shared/chatAccessModes.ts): each CLI's own modes,
// named and described in the vendor's words.

/** The permission mode control: the chosen mode by the CLI's name ("Custom"
 *  for rights set in the classic view), opening its CLI's own list. */
export function ChatAccessControl(props: {
  value: ChatModelAccessValue;
  mainSession?: ChatParticipant;
  disabled?: boolean;
  modesReason?: AppText;
  onChange: (patch: ChatModelAccessPatch) => unknown;
  testId: string;
  /** A narrow composer: the mode's icon, its name in the tooltip and menu. */
  iconOnly?: boolean;
}): JSX.Element {
  useLocale();
  const { value } = props;
  const set = chatAccessModeSet(value.kind);
  const access = selectedChatAccessOption(value.kind, value.agentMode, value.permissions);
  const label = access ? t(access.label) : t("Custom");
  return (
    <ComposerMenu testId={`${props.testId}-mode`} title={t("{title}: {label}", { title: t(set.title), label })} width={320} align="end"
      {...iconTriggerProps(Boolean(props.iconOnly))}
      label={props.iconOnly ? <ComposerControlIcon icon={accessIcon(access)} label={label} /> : <span className="chat-composer-control-text">{label}</span>}>
      {(close) => (
        <ChatAccessMenu value={value} mainSession={props.mainSession} disabled={props.disabled} modesReason={props.modesReason}
          onSelect={(option) => {
            close();
            if (option.id === access?.id) return;
            props.onChange(applyChatAccessOptionKeepingPlan(value, option));
          }} />
      )}
    </ComposerMenu>
  );
}

/** A composer control drawn as an icon (a narrow composer): no chevron, its
 *  quieter padding. */
export function iconTriggerProps(iconOnly: boolean): { bare: boolean; triggerClassName?: string } {
  return iconOnly ? { bare: true, triggerClassName: "chat-model-chip composer-menu-trigger is-icon" } : { bare: false };
}

/** A control's value as an icon in a narrow composer; its name stays for
 *  screen readers (the control's tooltip and menu say it too). */
export function ComposerControlIcon(props: { icon: PhosphorIcon; label: string }): JSX.Element {
  const Icon = props.icon;
  return (
    <span className="chat-composer-control-icon">
      <Icon size={14} aria-hidden />
      <span className="sr-only">{props.label}</span>
    </span>
  );
}

/** A mode's icon, as T3 Code draws its permission modes: a lock for asking
 *  before changes, a pen for edits without asking, a list for planning, a
 *  checked shield for the CLI deciding, a crossed one for Full Access. */
export function accessIcon(option: ChatAccessOption | undefined): PhosphorIcon {
  if (!option) return SlidersHorizontalIcon;
  if (option.agentMode === "full-access") return ShieldSlashIcon;
  if (option.agentMode === "auto") return ShieldCheckIcon;
  if (option.agentMode === "plan") return ClipboardTextIcon;
  if (option.id === "read-only") return EyeIcon;
  return option.workspaceWrite ? PencilLineIcon : LockSimpleIcon;
}

/** A CLI's permission modes under its own title, each with the vendor's
 *  description; one a member is held back from is disabled with the reason.
 *  Codex's Full Access is asked about first, in Codex's own words. */
export function ChatAccessMenu(props: {
  value: ChatModelAccessValue;
  mainSession?: ChatParticipant;
  disabled?: boolean;
  /** Why Codex's Full Access cannot be chosen where it runs (and, while it
   *  is the member's own mode, why its turns are refused there). */
  modesReason?: AppText;
  onSelect: (option: ChatAccessOption) => void;
}): JSX.Element {
  useLocale();
  const { value } = props;
  const set = chatAccessModeSet(value.kind);
  const access = selectedChatAccessOption(value.kind, value.agentMode, value.permissions);
  const [confirming, setConfirming] = useState<ChatAccessOption>();
  if (confirming) {
    return (
      <FullAccessConfirmation
        words={accessConfirmation(value.kind)}
        disabled={props.disabled}
        onConfirm={() => { if (!props.disabled) props.onSelect(confirming); }}
        onBack={() => setConfirming(undefined)} />
    );
  }
  return (
    <ComposerMenuSection label={t(set.title)} testId="chat-access-menu">
      {props.disabled && <ComposerMenuNote testId="chat-access-busy">{t(TURN_RUNNING_NOTE)}</ComposerMenuNote>}
      {/* Its own Full Access, where the program cannot run it: its turns are
          refused (cliModesTurnRefusal) until it changes. */}
      {access?.agentMode === "full-access" && props.modesReason && (
        <ComposerMenuNote testId="chat-access-machine-outdated">{t(props.modesReason)}</ComposerMenuNote>
      )}
      {!access && (
        <ComposerMenuNote testId="chat-access-custom">{t("Custom access, set in the classic view. Choose a mode to run in the CLI's own.")}</ComposerMenuNote>
      )}
      {chatAccessMenuOptions(value.kind, access).map((option) => {
        const held = accessHeldReason(value, option, props.mainSession) ??
          (option.agentMode === "full-access" && option.id !== access?.id && props.modesReason ? t(props.modesReason) : undefined);
        return (
          <ComposerMenuItem key={option.id} testId="chat-access-option" value={option.id} selected={option.id === access?.id}
            disabled={props.disabled || Boolean(held)} label={t(option.label)} detail={held ?? (option.detail ? t(option.detail) : undefined)}
            onSelect={() => confirmsBeforeChoosing(value.kind, option) && option.id !== access?.id ? setConfirming(option) : props.onSelect(option)} />
        );
      })}
      {set.note && <ComposerMenuNote testId="chat-access-note">{t(set.note)}</ComposerMenuNote>}
    </ComposerMenuSection>
  );
}

/** The CLI's question before its never-asking mode, in place of its list,
 *  in its own words: Codex's before Full Access (0.155.1's `/permissions`,
 *  "Yes" first with the cursor on it), Claude Code's before Bypass
 *  permissions (its warning, going back first with the cursor there). Only
 *  the Yes row switches; the other goes back to the list. */
function FullAccessConfirmation(props: { words: ChatAccessConfirmation; disabled?: boolean; onConfirm: () => void; onBack: () => void }): JSX.Element {
  useLocale();
  const { words } = props;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus({ preventScroll: true });
  }, []);
  const yes = (
    <ComposerMenuItem key="yes" role="menuitem" testId="chat-full-access-confirm-yes" disabled={props.disabled} label={t(words.confirm.label)}
      detail={words.confirm.detail ? t(words.confirm.detail) : undefined} onSelect={props.onConfirm} />
  );
  const back = (
    <ComposerMenuItem key="back" role="menuitem" testId="chat-full-access-confirm-cancel" label={t(words.cancel.label)}
      detail={words.cancel.detail ? t(words.cancel.detail) : undefined} onSelect={props.onBack} />
  );
  return (
    <div ref={ref} className="composer-menu-confirm" data-testid="chat-full-access-confirm">
      <ComposerMenuSection label={t(words.title)} testId="chat-full-access-confirm-section">
        <ComposerMenuNote testId="chat-full-access-confirm-body">{t(words.body)}</ComposerMenuNote>
        {props.disabled && <ComposerMenuNote testId="chat-full-access-confirm-busy">{t(TURN_RUNNING_NOTE)}</ComposerMenuNote>}
        {words.cancelFirst ? [back, yes] : [yes, back]}
      </ComposerMenuSection>
    </div>
  );
}

/** Codex's Plan mode, its own toggle beside the permissions (as `/plan` and
 *  Shift+Tab switch it in Codex's terminal); in the CLI's own mode only. */
export function ChatCodexPlanToggle(props: {
  value: ChatModelAccessValue;
  disabled?: boolean;
  /** Why it cannot be turned on where it runs (it can always be turned off). */
  modesReason?: AppText;
  onChange: (patch: ChatModelAccessPatch) => unknown;
  testId: string;
  /** A narrow composer: its icon, its name in the tooltip. */
  iconOnly?: boolean;
}): JSX.Element | null {
  useLocale();
  const { value } = props;
  // In a composer with a footer it stands beside Send as a switch, with its
  // full name (the User's chosen layout, 2026-11-22).
  const footer = useComposerFooterSlot();
  const plan = chatAccessModeSet("codex-cli").plan;
  if (!plan || !selectedChatAccessOption(value.kind, value.agentMode, value.permissions)) return null;
  const on = codexPlanModeOn(value.kind, value.agentMode, value.permissions);
  const blocked = !on ? props.modesReason : undefined;
  const planLabel = t(plan.label);
  // On where the program cannot run it, it can be turned off; the reason
  // stays in its tooltip (its turns are refused until then).
  const title = props.disabled
    ? t("{label}. {reason}", { label: planLabel, reason: t(TURN_RUNNING_NOTE) })
    : props.modesReason
      ? t("{label}. {reason}", { label: planLabel, reason: t(props.modesReason) })
      : planLabel;
  const iconOnly = props.iconOnly && !footer;
  // The tooltip hangs on a wrapper: a disabled button takes no hover, and its
  // reason is what the tooltip is for.
  const toggle = (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <button type="button" className={`chat-model-chip chat-composer-toggle${on ? " is-on" : ""}${iconOnly ? " is-icon" : ""}${footer ? " is-footer" : ""}`}
            data-testid={`${props.testId}-plan`} aria-pressed={on} aria-label={title} disabled={props.disabled || Boolean(blocked)}
            onClick={() => props.onChange(withCodexPlanMode(value.agentMode, value.permissions, !on))}>
            {footer && <span className="chat-composer-toggle-track" aria-hidden="true" />}
            {iconOnly ? <ComposerControlIcon icon={ClipboardTextIcon} label={planLabel} /> : <span className="chat-composer-control-text">{planLabel}</span>}
          </button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{title}</TooltipContent>
    </Tooltip>
  );
  return footer ? createPortal(toggle, footer) : toggle;
}

/** Said in a menu while its member's turn runs: a CLI's settings apply to
 *  its next turn. */
export const TURN_RUNNING_NOTE = "Its turn is running: change this when it ends.";

/**
 * Whether a CLI takes a new permission mode while its turn runs, as its own
 * terminal does (checked 2026-11-22): Claude Code 2.1.330's Shift+Tab switches
 * it at once, for the rest of that turn (the app sends the CLI's own
 * `set_permission_mode` to its live process). Codex refuses it while a task
 * runs (0.171.0: "Cannot change: a task is running."; its Plan mode,
 * Shift+Tab, did not change mid-turn in 0.155.1), and Antigravity's print
 * mode takes its mode when each run starts: their menus wait.
 */
export function modeChangesWhileTurnRuns(kind: ChatParticipant["kind"]): boolean {
  return kind === "claude-code";
}

/** A member's settings with its CLI's mode set to `option`, Codex's Plan
 *  mode kept as it is (a member saved in Plan from before keeps it too). */
export function applyChatAccessOptionKeepingPlan(value: Pick<ChatModelAccessValue, "kind" | "agentMode" | "permissions">, option: ChatAccessOption): ChatModelAccessPatch {
  const applied = applyChatAccessOption(option, value.permissions);
  if (value.kind !== "codex-cli") return applied;
  return withCodexPlanMode(applied.agentMode, applied.permissions, codexPlanModeOn(value.kind, value.agentMode, value.permissions));
}

/** Why a member cannot have this mode: one the main session made never runs
 *  above the main session's mode and rights as they are now
 *  (memberAsItRunsNow); none otherwise. Said as the sessions view says it,
 *  naming no main session: its mode is the chat's (the main composer's). */
export function accessHeldReason(value: ChatModelAccessValue, option: ChatAccessOption, mainSession: ChatParticipant | undefined): string | undefined {
  if (!value.delegatedByParticipantId || !mainSession || !value.id || mainSession.id === value.id) return undefined;
  const applied = applyChatAccessOption(option, value.permissions);
  const member = { ...value, id: value.id, roleConfigId: "", agentMode: applied.agentMode, permissions: applied.permissions } as ChatParticipant;
  const running = memberAsItRunsNow(member, mainSession);
  // What it may do in the mode (Plan edits nothing either way).
  const edits = (mode: ChatParticipant["agentMode"], permissions: ChatParticipant["permissions"]): boolean =>
    effectiveChatAgentPermissionsForProvider(value.kind, normalizeChatAgentMode(mode), normalizeChatAgentPermissions(permissions)).workspaceWrite;
  const held = normalizeChatAgentMode(running.agentMode) !== normalizeChatAgentMode(applied.agentMode) ||
    edits(running.agentMode, running.permissions) !== edits(applied.agentMode, applied.permissions);
  if (!held) return undefined;
  const mainAccess = selectedChatAccessOption(mainSession.kind, mainSession.agentMode, mainSession.permissions);
  const mainMode = mainAccess ? t(mainAccess.label) : t("Custom");
  return t("Not above the chat's mode ({mode}).", { mode: mainMode });
}
