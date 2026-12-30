// Settings → General → Agents: each CLI's default model, effort and permission
// mode for new chats and delegated tasks (src/shared/subagentProviders.ts).
// A chat can still override its agents' model and effort in its side panel.
import { Fragment, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t, useLocale } from "@/renderer/lib/i18n";

import type { MachineListResult } from "../../../shared/machineLink";
import type { AgentHealth, ChatProviderKind, ProviderSettings, SubagentDefaultUpdate, SubagentProviderEntry } from "../../../shared/types";
import { CLI_PROVIDER_DISPLAY_ORDER, cliProviderMetadata, readinessForProvider } from "../../../shared/cliReadiness";
import {
  chatAccessMenuOptions,
  chatAccessModeSet,
  accessConfirmation,
  machineModesUnavailableReason,
  confirmsBeforeChoosing,
  startChatAccessOption,
  type ChatAccessOption
} from "../../../shared/chatAccessModes";
import { savedModelId } from "../../../shared/geminiModels";
import { AppSelect } from "../primitives";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { chipModelLabel, memberDefaultModelName, useMemberModelCatalog } from "../chat/chat-member-model-name";
import { defaultModelOf, effortOptions, explicitModels } from "../chat/chat-model-access-picker";
import { machineOf, useCliStartDefaults, useMachineList } from "../chat/use-cli-start-defaults";
import { effortText } from "../chat/use-model-effort-choices";

/** New chats' select, filling its column so every CLI's pickers line up. */
const SELECT_CLASS_NAME = "assistant-provider-select min-h-7 w-full border-ui-border bg-ui-bg text-ui-13";
const MODE_SELECT_CLASS_NAME = `${SELECT_CLASS_NAME} gen-subagent-mode-select`;

/** The select's value for "the CLI's own" (a select has no empty value). */
const CLI_OWN = "__cli-own__";

export const SUBAGENT_DEFAULTS_DESCRIPTION =
  "Model and effort for each CLI in new chats and delegated tasks, and the default permission mode for new chats. A chat can change its agents' model and effort in its side panel.";

export function SubagentDefaultsRows(props: {
  providers: ProviderSettings[];
  agents: AgentHealth[];
  subagentDefaults?: SubagentProviderEntry[];
  homeMachineId?: string;
  setSubagentDefault: (update: SubagentDefaultUpdate) => Promise<void>;
}): JSX.Element {
  useLocale();
  const machines = useMachineList();
  const [confirming, setConfirming] = useState<{ kind: ChatProviderKind; option: ChatAccessOption }>();
  // The question in the words of the CLI whose mode it is (Codex or Claude
  // Code), kept while the dialog closes.
  const [confirmKind, setConfirmKind] = useState<ChatProviderKind>("codex-cli");
  const words = accessConfirmation(confirmKind);
  const resolvedMachineId = props.homeMachineId && machines.machines.some((machine) => machine.id === props.homeMachineId)
    ? props.homeMachineId
    : undefined;
  return (
    <>
      {CLI_PROVIDER_DISPLAY_ORDER.map((kind, index) => (
        <Fragment key={kind}>
          {index > 0 && <div className="gen-card-divider" />}
          <SubagentDefaultRow
            kind={kind}
            // A CLI that is not ready here has no list to read yet.
            ready={readinessForProvider(kind, props.agents, props.providers) === "ready"}
            entry={props.subagentDefaults?.find((item) => item.kind === kind)}
            machines={machines}
            homeMachineId={resolvedMachineId}
            setSubagentDefault={props.setSubagentDefault}
            onConfirmFullAccess={(option) => { setConfirmKind(kind); setConfirming({ kind, option }); }}
          />
        </Fragment>
      ))}
      <Dialog open={Boolean(confirming)} onOpenChange={(open) => { if (!open) setConfirming(undefined); }}>
        <DialogContent className="settings-delete-dialog" showCloseButton={false} data-testid="new-chat-full-access-confirm">
          <DialogHeader>
            <DialogTitle>{t(words.title)}</DialogTitle>
            <DialogDescription>{t(words.body)}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              autoFocus={words.cancelFirst === true}
              onClick={() => setConfirming(undefined)}
              data-testid="new-chat-full-access-cancel"
            >
              {t(words.cancel.label)}
            </Button>
            <Button
              type="button"
              size="sm"
              autoFocus={words.cancelFirst !== true}
              data-testid="new-chat-full-access-yes"
              onClick={() => {
                const pending = confirming;
                setConfirming(undefined);
                if (pending) void props.setSubagentDefault({ kind: pending.kind, access: pending.option.id });
              }}
            >
              {t(words.confirm.label)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SubagentDefaultRow(props: {
  kind: ChatProviderKind;
  ready: boolean;
  entry?: SubagentProviderEntry;
  machines: MachineListResult;
  homeMachineId?: string;
  setSubagentDefault: (update: SubagentDefaultUpdate) => Promise<void>;
  onConfirmFullAccess: (option: ChatAccessOption) => void;
}): JSX.Element {
  useLocale();
  const { kind, entry } = props;
  const label = cliProviderMetadata(kind).label;
  const { catalog } = useMemberModelCatalog({ kind }, props.ready);
  // What the User's own config starts the CLI on where a new chat runs.
  const start = useCliStartDefaults(props.ready ? { kind, homeMachineId: props.homeMachineId } : undefined, props.machines);
  const model = savedModelId(kind, entry?.model);
  const defaultModel = defaultModelOf(catalog, start?.model);
  const models = explicitModels(catalog, defaultModel);
  const unlisted = model && !models.some((item) => item.id === model) ? model : undefined;
  const modelOptions = [
    { value: CLI_OWN, label: memberDefaultModelName({ kind }, catalog, start) },
    ...models.map((item) => ({ value: item.id, label: chipModelLabel(item) })),
    ...(unlisted ? [{ value: unlisted, label: unlisted }] : [])
  ];
  const efforts = effortOptions(kind, catalog, model ?? defaultModel?.id);
  const effort = entry?.reasoningEffort;
  const configEffort = !model ? efforts.find((item) => item.id === start?.reasoningEffort) : undefined;
  const effortSelectOptions = [
    { value: CLI_OWN, label: configEffort ? t("Default ({effort})", { effort: effortText(configEffort.label) }) : t("Default") },
    ...efforts.map((item) => ({ value: item.id, label: effortText(item.label) })),
    // A saved effort the model no longer lists is still shown, not hidden behind Default.
    ...(effort && !efforts.some((item) => item.id === effort) ? [{ value: effort, label: effort }] : [])
  ];
  const savedAccess = entry?.access ? startChatAccessOption(kind, entry.access) : undefined;
  const nativeAccess = startChatAccessOption(kind, start?.access);
  const access = savedAccess ?? nativeAccess;
  const modesReason = machineModesUnavailableReason({ kind, homeMachineId: props.homeMachineId }, machineOf(props.machines, props.homeMachineId));
  const defaultAccessLabel = nativeAccess.label.toLowerCase() === "default" ? t("CLI default") : t("Default ({mode})", { mode: t(nativeAccess.label) });
  const accessSelectOptions = [
    { value: CLI_OWN, label: defaultAccessLabel },
    ...chatAccessMenuOptions(kind, access).map((option) => ({
      value: option.id,
      label: t(option.label),
      disabled: option.agentMode === "full-access" && option.id !== savedAccess?.id && Boolean(modesReason)
    }))
  ];
  return (
    <div className="gen-row gen-subagent-row" data-testid="subagent-default-row" data-provider-kind={kind}>
      <ChatProviderMark member={{ kind }} className="is-mini" />
      <div className="gen-row-text">
        <div className="gen-row-title">{label}</div>
        {modesReason && <div className="gen-row-desc">{t(modesReason)}</div>}
      </div>
      <div className="gen-subagent-controls">
        <AppSelect
          value={model ?? CLI_OWN}
          options={modelOptions}
          placeholder={t("Choose model")}
          ariaLabel={t("{provider} model", { provider: label })}
          testId="subagent-default-model"
          size="sm"
          className={SELECT_CLASS_NAME}
          onValueChange={(value) => {
            const next = value === CLI_OWN ? undefined : value;
            if (next === model) return;
            // A model without the chosen effort takes the CLI's own effort, so
            // its CLI is never given one the model does not have.
            const nextEfforts = effortOptions(kind, catalog, next ?? defaultModel?.id);
            const dropEffort = Boolean(effort) && !nextEfforts.some((item) => item.id === effort);
            void props.setSubagentDefault({ kind, model: next ?? null, ...(dropEffort ? { reasoningEffort: null } : {}) });
          }}
        />
        {/* Antigravity runs its model's own effort: column 2 stays empty so Mode lines up. */}
        {efforts.length > 0 && (
          <AppSelect
            value={effort ?? CLI_OWN}
            options={effortSelectOptions}
            placeholder={t("Choose effort")}
            ariaLabel={t("{provider} effort", { provider: label })}
            testId="subagent-default-effort"
            size="sm"
            className={SELECT_CLASS_NAME}
            onValueChange={(value) => {
              const next = value === CLI_OWN ? undefined : value;
              if (next !== effort) void props.setSubagentDefault({ kind, reasoningEffort: (next ?? null) as SubagentDefaultUpdate["reasoningEffort"] });
            }}
          />
        )}
        <AppSelect
          value={savedAccess?.id ?? CLI_OWN}
          options={accessSelectOptions}
          placeholder={t("Choose mode")}
          ariaLabel={t("{provider} {modeTitle}", { provider: label, modeTitle: t(chatAccessModeSet(kind).title).toLowerCase() })}
          testId="subagent-default-mode"
          size="sm"
          className={MODE_SELECT_CLASS_NAME}
          onValueChange={(value) => {
            if (value === CLI_OWN) {
              if (savedAccess) void props.setSubagentDefault({ kind, access: null });
              return;
            }
            const option = chatAccessMenuOptions(kind, access).find((item) => item.id === value);
            if (!option || option.id === savedAccess?.id) return;
            if (confirmsBeforeChoosing(kind, option)) props.onConfirmFullAccess(option);
            else void props.setSubagentDefault({ kind, access: option.id });
          }}
        />
      </div>
    </div>
  );
}
