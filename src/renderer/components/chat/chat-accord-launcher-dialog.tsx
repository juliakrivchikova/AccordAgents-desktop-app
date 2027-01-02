import React from "react";
import { CheckIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import type { AccordProviderChoice, AttachedInputs, ChatParticipant, ChatProviderKind, EffectiveSubagentProvider } from "../../../shared/types";
import {
  type AccordLauncherChoices,
  accordAgentOrder,
  accordLauncherSelection,
  newAccordLauncherChoices,
  withAccordAgentRuntime,
  withAccordAgentToggled,
  withAccordFacilitator,
  withAccordMemberToggled
} from "../../../shared/accordLauncherSelection";
import { subagentMemberRuntime } from "../../../shared/subagentProviders";
import {
  type AccordLauncherPreferences,
  nextAccordSubjectHistory,
  preferredAccordFacilitator
} from "../../../shared/accordLauncherPreferences";
import {
  persistAccordLauncherPreferences,
  readAccordLauncherPreferences
} from "../../app/storage";
import { AppSelect, FormRow } from "../primitives";
import { t, tc, useLocale, type AppText } from "@/renderer/lib/i18n";
import { chatParticipantDisplayName, isChatAssistantParticipant } from "../conversation/conversation-display";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark, ChatProviderMark, ChatSessionsPresentationContext } from "./chat-member-mark";
import { AccordMergeIcon } from "./accord-merge-icon";
import { ChatAccordAgentPickers } from "./chat-accord-agent-pickers";
import { providerLabel } from "./chat-conversation-data";
import { useSendSpoken } from "./speaking-field";
import { useAttachedFiles } from "./use-attached-files";
import { WritingField } from "./writing-field";
import { sessionsViewLabel, type SessionsViewNames } from "../../../shared/sessionsViewText";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";

export interface ChatAccordLauncherPayload {
  facilitatorParticipantId: string;
  targetParticipantIds: string[];
  targetProviderKinds: ChatProviderKind[];
  /** The model and effort chosen for some of those CLIs. */
  targetProviderChoices: AccordProviderChoice[];
  subject: string;
  attached?: AttachedInputs;
}

/** The chat's main session as the window needs it: its CLI's new agent is
 *  listed last, unchecked, and new agents start on its model as delegation
 *  gives them (subagentMemberRuntime), where it runs. */
export type ChatAccordMainSession = Pick<ChatParticipant,
  "kind" | "model" | "reasoningEffort" | "hostId" | "hostLabel" | "hostVendor" | "homeMachineId" | "cloudRun">;

interface ChatAccordLauncherProps {
  open: boolean;
  participants: ChatParticipant[];
  /** A chat with a main session: its Agents-list CLIs with no member yet,
   *  each made a member when the Accord starts (accordCandidates). */
  providers?: readonly EffectiveSubagentProvider[];
  mainSession?: ChatAccordMainSession;
  disabled?: boolean;
  participantRoleLabel: (participant: ChatParticipant) => string;
  onOpenChange: (open: boolean) => void;
  onStart: (payload: ChatAccordLauncherPayload) => Promise<boolean>;
  /** Opened from a chat shown in the sessions view: members by provider logo. */
  sessions?: boolean;
  /** The sessions view's names (no handles there): a member by its task, the
   *  main session by its CLI alone. */
  sessionsNames?: SessionsViewNames;
}

export function ChatAccordLauncherDialog(props: ChatAccordLauncherProps): JSX.Element {
  useLocale();
  const [saving, setSaving] = React.useState(false);
  return (
    <ChatSessionsPresentationContext.Provider value={props.sessions === true}>
    <Dialog open={props.open} onOpenChange={(open) => {
      if (!saving) {
        props.onOpenChange(open);
      }
    }}>
      <DialogContent
        className="chat-accord-dialog"
        data-testid="chat-accord-dialog"
      >
        <DialogHeader className="chat-accord-header">
          <DialogTitle className="chat-accord-title">
            <AccordMergeIcon className="chat-accord-title-icon" />
            {t("Start Accord")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("Write the subject, choose who leads, and pick the members who will reach one decision together.")}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted while the window is open (its content is not kept when
            closed): what she types and chooses lives there, so the chat's
            updates never start it over; only opening it again does. */}
        <ChatAccordLauncherForm {...props} saving={saving} setSaving={setSaving} />
      </DialogContent>
    </Dialog>
    </ChatSessionsPresentationContext.Provider>
  );
}

function ChatAccordLauncherForm(props: ChatAccordLauncherProps & { saving: boolean; setSaving: (saving: boolean) => void }): JSX.Element {
  useLocale();
  const { saving, setSaving } = props;
  const participants = React.useMemo(
    () => props.participants.filter((participant) => !isChatAssistantParticipant(participant)),
    [props.participants]
  );
  const names = props.sessionsNames;
  const nameOf = (participant: ChatParticipant): string =>
    names ? sessionsViewLabel(participant.handle, names) : chatParticipantDisplayName(participant);
  const main = props.mainSession;
  const mainKind = main?.kind;
  // Seeded once, as the window opens: the lead she chose last time.
  const [preferences, setPreferences] = React.useState<AccordLauncherPreferences>(() => readAccordLauncherPreferences());
  const [choices, setChoices] = React.useState<AccordLauncherChoices>(
    () => newAccordLauncherChoices(preferredAccordFacilitator(participants, preferences)?.id ?? "")
  );
  const agents = accordAgentOrder(props.providers ?? NO_PROVIDERS, mainKind);
  const selection = accordLauncherSelection(choices, participants, agents, mainKind, preferredAccordFacilitator(participants, preferences)?.id);
  const resolvedFacilitatorId = selection.facilitatorId;
  const targetOptions = participants.filter((participant) => participant.id !== resolvedFacilitatorId);
  const facilitator = participants.find((participant) => participant.id === resolvedFacilitatorId);
  const subject = choices.subject;
  const validation = validationMessage(resolvedFacilitatorId, selection.targetIds.length + selection.agentKinds.length, subject);
  const name = React.useId();
  const spoken = useSendSpoken(name, () => void submit());
  const { files, attached, isReady } = useAttachedFiles();
  const canSubmit = !saving && !props.disabled && isReady && (!validation || (spoken.isSpeaking && validation === SUBJECT_REQUIRED));
  const locked = saving || props.disabled;

  // Saved at once, not in a state update: a start from New chat leaves its
  // screen (this window with it) before the subject is added.
  const updatePreferences = (updater: (current: AccordLauncherPreferences) => AccordLauncherPreferences): void => {
    const next = updater(readAccordLauncherPreferences());
    persistAccordLauncherPreferences(next);
    setPreferences(next);
  };

  const setFacilitator = (value: string): void => {
    setChoices((current) => withAccordFacilitator({ ...current, facilitatorId: resolvedFacilitatorId }, value, participants));
    const selected = participants.find((participant) => participant.id === value);
    if (selected) {
      updatePreferences((current) => ({
        ...current,
        lastFacilitatorParticipantId: selected.id,
        lastFacilitatorHandle: selected.handle
      }));
    }
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit || validation) {
      return;
    }
    setSaving(true);
    try {
      const started = await props.onStart({
        facilitatorParticipantId: resolvedFacilitatorId,
        targetParticipantIds: selection.targetIds,
        targetProviderKinds: selection.agentKinds,
        targetProviderChoices: selection.agentChoices,
        subject: subject.trim(),
        ...(attached ? { attached } : {})
      });
      if (started) {
        updatePreferences((current) => ({
          ...current,
          ...(facilitator ? {
            lastFacilitatorParticipantId: facilitator.id,
            lastFacilitatorHandle: facilitator.handle
          } : {}),
          subjects: nextAccordSubjectHistory(current.subjects, subject)
        }));
        props.onOpenChange(false);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
        <div className="chat-accord-form">
          <FormRow className="chat-accord-field" label={t("Subject")} htmlFor="chat-accord-subject">
            <p className="chat-accord-hint" id="chat-accord-subject-hint">
              {t("What should the members agree on? Each one answers on its own first, then they settle on one resolution that everyone signs.")}
            </p>
            <WritingField
              id="chat-accord-subject"
              className="min-h-14"
              value={subject}
              rows={3}
              placeholder={t("Decision or topic to resolve")}
              aria-describedby="chat-accord-subject-hint"
              disabled={locked}
              data-testid="chat-accord-subject"
              names={[name]}
              files={files}
              onValueChange={(value) => setChoices((current) => ({ ...current, subject: value }))}
            />
            {preferences.subjects.length > 0 && (
              <div className="chat-accord-subject-history" data-testid="chat-accord-subject-history">
                {preferences.subjects.map((recentSubject) => (
                  <button
                    type="button"
                    className="chat-accord-subject-chip"
                    disabled={locked}
                    title={recentSubject}
                    key={recentSubject}
                    onClick={() => setChoices((current) => ({ ...current, subject: recentSubject }))}
                  >
                    {recentSubject}
                  </button>
                ))}
              </div>
            )}
          </FormRow>

          <FormRow className="chat-accord-field" label={t("Led by")}>
            <p className="chat-accord-hint">
              {t("Collects the proposals, writes the resolution and asks everyone to sign. It can ask the chosen members without your approval.")}
            </p>
            <AppSelect
              value={resolvedFacilitatorId}
              options={participants.map((participant) => {
                const displayName = nameOf(participant) || providerLabel(participant.kind);
                return {
                  value: participant.id,
                  label: displayName,
                  icon: <ChatMemberMark className="chat-accord-select-avatar" markClassName="is-mini" avatar={avatarForChatParticipant(participant, displayName)} member={participant} tooltip={null} />
                };
              })}
              placeholder={t("Choose who leads")}
              ariaLabel={t("Accord lead")}
              testId="chat-accord-facilitator"
              disabled={locked}
              onValueChange={setFacilitator}
            />
          </FormRow>

          <FormRow className="chat-accord-field" label={props.sessions === true ? tc("accord", "Sessions") : t("Members")}>
            <div className="chat-accord-target-list" data-testid="chat-accord-targets">
              {targetOptions.map((participant) => {
                const checked = selection.targetIds.includes(participant.id);
                const named = nameOf(participant);
                const displayName = named || providerLabel(participant.kind);
                return (
                  <label className={`chat-accord-target${checked ? " is-selected" : ""}`} key={participant.id}>
                    <input
                      className="chat-accord-target-checkbox"
                      type="checkbox"
                      checked={checked}
                      disabled={locked}
                      aria-label={t("Select {name}", { name: displayName })}
                      onChange={() => setChoices((current) => withAccordMemberToggled(current, participant.id))}
                    />
                    <span className="chat-accord-target-check" aria-hidden="true">
                      <CheckIcon size={12} />
                    </span>
                    <ChatMemberMark className="chat-accord-target-avatar" markClassName="is-mini" avatar={avatarForChatParticipant(participant, displayName)} member={participant} tooltip={null} />
                    <span className="chat-accord-target-title" title={props.participantRoleLabel(participant)}>
                      <strong>{displayName}</strong>
                      {named && <span>- {providerLabel(participant.kind)}</span>}
                    </span>
                  </label>
                );
              })}
              {agents.map((provider) => {
                const checked = selection.agentKinds.includes(provider.kind);
                const label = CLI_PROVIDER_SETUP[provider.kind].label;
                // What it will run on: chosen here, else what the main session's member for a task gets.
                const runtime = subagentMemberRuntime(provider, main, choices.agents[provider.kind]?.runtime);
                const viaMainHost = Boolean(runtime.hostId);
                return (
                  <div className={`chat-accord-target is-new-agent${checked ? " is-selected" : ""}`} key={provider.kind}
                    data-testid="chat-accord-new-agent" data-provider-kind={provider.kind}>
                    <label className="chat-accord-target-pick">
                      <input
                        className="chat-accord-target-checkbox"
                        type="checkbox"
                        checked={checked}
                        disabled={locked}
                        aria-label={t("Select {name}", { name: label })}
                        onChange={() => setChoices((current) => withAccordAgentToggled(current, provider.kind, mainKind))}
                      />
                      <span className="chat-accord-target-check" aria-hidden="true">
                        <CheckIcon size={12} />
                      </span>
                      <ChatProviderMark member={{ kind: provider.kind }} className="is-mini" tile={props.sessions !== true} />
                      <span className="chat-accord-target-title" title={t("From the side panel's Agents list: joins the chat when the Accord starts.")}>
                        <strong>{label}</strong>
                        <span>{t("- New agent")}</span>
                      </span>
                    </label>
                    <ChatAccordAgentPickers
                      testId="chat-accord-new-agent-pickers"
                      disabled={locked}
                      value={{
                        kind: provider.kind,
                        model: runtime.model,
                        reasoningEffort: runtime.reasoningEffort,
                        hostId: runtime.hostId,
                        hostLabel: viaMainHost ? main?.hostLabel : undefined,
                        hostVendor: viaMainHost ? main?.hostVendor : undefined,
                        homeMachineId: main?.homeMachineId,
                        cloudRun: main?.cloudRun
                      }}
                      onChange={(chosen) => setChoices((current) => withAccordAgentRuntime(current, provider.kind, chosen))}
                    />
                  </div>
                );
              })}
              {targetOptions.length === 0 && agents.length === 0 && (
                <div className="chat-accord-empty">{t("Add another member to start Accord.")}</div>
              )}
            </div>
          </FormRow>
          {/* An empty subject only keeps Start Accord disabled; the hint above already says what goes there. */}
          {validation && validation !== SUBJECT_REQUIRED && <div className="chat-accord-validation">{t(validation)}</div>}
        </div>

        <DialogFooter className="chat-accord-footer">
          <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => props.onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button type="button" size="sm" disabled={!canSubmit} data-testid="chat-accord-start" onClick={spoken.send}>
            {saving && <Delayed><Spinner size={14} /></Delayed>}
            {t("Start Accord")}
          </Button>
        </DialogFooter>
    </>
  );
}

const SUBJECT_REQUIRED = "Enter a subject.";

const NO_PROVIDERS: readonly EffectiveSubagentProvider[] = [];

function validationMessage(facilitatorId: string, targetCount: number, subject: string): AppText | undefined {
  if (!facilitatorId) {
    return "Choose who leads.";
  }
  if (targetCount === 0) {
    return "Choose at least one member.";
  }
  if (!subject.trim()) {
    return SUBJECT_REQUIRED;
  }
  return undefined;
}
