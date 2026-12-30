// Settings → General → New chats: default provider for a new chat
// (AppSettings.assistantProviderKind), where it runs, whether it compacts its
// context and manages scheduled tasks without asking, and whether any agent
// starts an Accord (src/shared/newChatDefaults.ts). Per-CLI model, effort and
// permission mode defaults live in the Agents section right below so every CLI
// (not only the default one) keeps its own settings.
import { Fragment, type ReactNode } from "react";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";

import type {
  AgentHealth,
  ChatProviderKind,
  NewChatDefaults,
  NewChatDefaultsUpdate,
  ProviderSettings
} from "../../../shared/types";
import { cliProviderMetadata, deriveAgentReadiness, resolveAssistantProviderKind } from "../../../shared/cliReadiness";
import { isChatProviderKind } from "../../../shared/chatProviders";
import { normalizeNewChatDefaults } from "../../../shared/newChatDefaults";
import { AppSelect } from "../primitives";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useMachineList } from "../chat/use-cli-start-defaults";
import { isMacPlatform } from "../../lib/platform";

const SELECT_CLASS_NAME = "assistant-provider-select min-h-7 border-ui-border bg-ui-bg text-ui-13";

/** The select's value for this computer. */
const THIS_COMPUTER = "__this-computer__";

export const COMPACT_WITHOUT_ASKING_DESCRIPTION =
  "In every chat, an agent summarizes the older part of its conversation when the work ahead no longer needs it, for example before a new task or the next stage of a big one, like /compact in Claude Code, and goes on by itself; the agent you talk to compacts the other agents too. Off: no agent compacts on its own, and one that asks shows you a card, unless you chose \"Don't ask again in this chat\" on its card.";

export const SCHEDULE_WITHOUT_ASKING_DESCRIPTION =
  "In every chat, an agent in a mode that runs commands without asking (Auto, Approve for me, Full Access and the like) creates, changes, switches on or off and deletes scheduled tasks on its own; their code runs with your permissions. Off, or in a mode that asks: it asks you first. A task that needs keys still asks for them.";

export const SAVE_ENVIRONMENT_WITHOUT_ASKING_DESCRIPTION =
  "In every chat, an agent in a mode that runs commands without asking saves a new variable into Settings → Environment on its own, without seeing its value. Off, or in a mode that asks: it asks you first. Replacing a variable, and names that change how programs start or which account they use (ANTHROPIC_API_KEY, AWS_*, PATH and the like), always ask.";

export const ACCORD_FROM_ANY_SESSION_DESCRIPTION =
  "In every chat, any agent starts an Accord itself, with the same card as your Accord button. Off: only the agent you talk to does; the others ask it.";

export function providerDisplayLabel(provider: Pick<ProviderSettings, "kind" | "label">): string {
  return isChatProviderKind(provider.kind) ? cliProviderMetadata(provider.kind).label : provider.label;
}

function Row(props: { title: AppText; description?: AppText; children: ReactNode }): JSX.Element {
  useLocale();
  return (
    <div className="gen-row">
      <div className="gen-row-text">
        <div className="gen-row-title">{t(props.title)}</div>
        {props.description && <div className="gen-row-desc">{t(props.description)}</div>}
      </div>
      {props.children}
    </div>
  );
}

export function NewChatDefaultsRows(props: {
  providers: ProviderSettings[];
  agents: AgentHealth[];
  assistantProviderKind?: ChatProviderKind;
  newChatDefaults?: NewChatDefaults;
  setAssistantProviderKind: (kind: ChatProviderKind) => Promise<void>;
  setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void>;
}): JSX.Element {
  useLocale();
  const kind = props.assistantProviderKind ?? resolveAssistantProviderKind({ agents: props.agents, providers: props.providers });
  const defaults = normalizeNewChatDefaults(props.newChatDefaults);
  const machineList = useMachineList();
  const machines = machineList.machines;
  const homeMachineId = defaults.homeMachineId && machines.some((machine) => machine.id === defaults.homeMachineId) ? defaults.homeMachineId : undefined;

  const providerSelect = (
    <AppSelect
      value={props.assistantProviderKind ?? ""}
      options={props.providers.filter((provider) => isChatProviderKind(provider.kind)).map((provider) => {
        const readiness = deriveAgentReadiness(
          props.agents.find((agent) => agent.kind === provider.kind),
          provider.enabled
        );
        const displayLabel = providerDisplayLabel(provider);
        return {
          value: provider.kind,
          label: readiness === "ready" ? displayLabel : t("{provider} (not ready)", { provider: displayLabel }),
          icon: isChatProviderKind(provider.kind) ? <ChatProviderMark member={{ kind: provider.kind }} className="is-mini" /> : undefined,
          disabled: readiness !== "ready"
        };
      })}
      placeholder={t("Choose provider")}
      ariaLabel={t("Provider")}
      testId="assistant-provider-select"
      size="sm"
      className={SELECT_CLASS_NAME}
      onValueChange={(value) => {
        if (isChatProviderKind(value)) {
          void props.setAssistantProviderKind(value);
        }
      }}
    />
  );

  if (!kind) {
    return (
      <Fragment>
        <Row title="Provider" description="The CLI a new chat runs on.">{providerSelect}</Row>
        <div className="gen-card-divider" />
        <CompactRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
        <div className="gen-card-divider" />
        <ScheduleRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
        <div className="gen-card-divider" />
        <SaveEnvironmentRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
        <div className="gen-card-divider" />
        <AccordRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
      </Fragment>
    );
  }

  const thisComputer = t(isMacPlatform() ? "This Mac" : "This computer");

  return (
    <Fragment>
      <Row title="Provider" description="The CLI a new chat runs on.">{providerSelect}</Row>
      <div className="gen-card-divider" />
      <Row title="Runs on">
        <AppSelect
          value={homeMachineId ?? THIS_COMPUTER}
          options={[
            { value: THIS_COMPUTER, label: thisComputer },
            ...machines.map((machine) => ({ value: machine.id, label: machine.name }))
          ]}
          placeholder={t("Choose where it runs")}
          ariaLabel={t("Runs on")}
          testId="new-chat-runs-on-select"
          size="sm"
          className={SELECT_CLASS_NAME}
          disabled={machines.length === 0}
          onValueChange={(value) => {
            const next = value === THIS_COMPUTER ? undefined : value;
            if (next !== homeMachineId) void props.setNewChatDefaults({ homeMachineId: next ?? null });
          }}
        />
      </Row>
      <div className="gen-card-divider" />
      <CompactRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
      <div className="gen-card-divider" />
      <ScheduleRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
      <div className="gen-card-divider" />
      <SaveEnvironmentRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
      <div className="gen-card-divider" />
      <AccordRow defaults={defaults} setNewChatDefaults={props.setNewChatDefaults} />
    </Fragment>
  );
}

function CompactRow(props: { defaults: NewChatDefaults; setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void> }): JSX.Element {
  useLocale();
  return (
    <Row title="Compact without asking" description={COMPACT_WITHOUT_ASKING_DESCRIPTION}>
      <label className="toggle">
        <input
          type="checkbox"
          aria-label={t("Compact without asking")}
          data-testid="new-chat-compact-toggle"
          checked={props.defaults.compactWithoutAsking}
          onChange={(event) => void props.setNewChatDefaults({ compactWithoutAsking: event.target.checked })}
        />
        <span />
      </label>
    </Row>
  );
}

function ScheduleRow(props: { defaults: NewChatDefaults; setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void> }): JSX.Element {
  useLocale();
  return (
    <Row title="Manage scheduled tasks without asking" description={SCHEDULE_WITHOUT_ASKING_DESCRIPTION}>
      <label className="toggle">
        <input
          type="checkbox"
          aria-label={t("Manage scheduled tasks without asking")}
          data-testid="new-chat-schedule-toggle"
          checked={props.defaults.scheduleWithoutAsking === true}
          onChange={(event) => void props.setNewChatDefaults({ scheduleWithoutAsking: event.target.checked })}
        />
        <span />
      </label>
    </Row>
  );
}

function SaveEnvironmentRow(props: { defaults: NewChatDefaults; setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void> }): JSX.Element {
  useLocale();
  return (
    <Row title="Save environment variables without asking" description={SAVE_ENVIRONMENT_WITHOUT_ASKING_DESCRIPTION}>
      <label className="toggle">
        <input
          type="checkbox"
          aria-label={t("Save environment variables without asking")}
          data-testid="new-chat-save-environment-toggle"
          checked={props.defaults.saveEnvironmentWithoutAsking === true}
          onChange={(event) => void props.setNewChatDefaults({ saveEnvironmentWithoutAsking: event.target.checked })}
        />
        <span />
      </label>
    </Row>
  );
}

function AccordRow(props: { defaults: NewChatDefaults; setNewChatDefaults: (update: NewChatDefaultsUpdate) => Promise<void> }): JSX.Element {
  useLocale();
  return (
    <Row title="Any agent can start an Accord" description={ACCORD_FROM_ANY_SESSION_DESCRIPTION}>
      <label className="toggle">
        <input
          type="checkbox"
          aria-label={t("Any agent can start an Accord")}
          data-testid="new-chat-accord-toggle"
          checked={props.defaults.accordFromAnySession === true}
          onChange={(event) => void props.setNewChatDefaults({ accordFromAnySession: event.target.checked })}
        />
        <span />
      </label>
    </Row>
  );
}
