import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";

import type { ChatParticipant, ChatParticipantConfig, CliProviderHost } from "../../../shared/types";
import type { AddableSavedParticipantConfig, ChatParticipantRuntimeOverride } from "./chat-participant-drafts";
import { isNewChatMainSessionOption } from "./chat-main-session-draft";
import { participantOptionInvalidReason } from "./chat-cli-readiness";
import { ChatParticipantSelectableRosterRow } from "./chat-participant-roster-row";
import { useCloseOnOutside, useNewChatMenuMaxHeight } from "./new-chat-menu-hooks";

export function ParticipantPicker(props: {
  mainSessionParticipant?: ChatParticipantConfig;
  cliProviderHosts: CliProviderHost[];
  savedParticipantOptions: AddableSavedParticipantConfig[];
  selectedParticipantIds: Set<string>;
  selectedParticipantRuntimeOverrides: Record<string, ChatParticipantRuntimeOverride>;
  renderParticipantAvatar: (participant: ChatParticipant) => ReactNode;
  participantRoleLabel: (participant: Pick<ChatParticipant, "roleConfigId">) => string;
  onSelectedParticipantIdsChange: Dispatch<SetStateAction<Set<string>>>;
  onSelectedParticipantRuntimeOverridesChange: Dispatch<SetStateAction<Record<string, ChatParticipantRuntimeOverride>>>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const rootRef = useCloseOnOutside<HTMLDivElement>(open, () => setOpen(false));
  const participantMenuMaxHeight = useNewChatMenuMaxHeight(rootRef, open);
  const participantOptions: Array<AddableSavedParticipantConfig & { locked?: boolean }> = [
    ...(props.mainSessionParticipant ? [{ config: props.mainSessionParticipant, locked: true }] : []),
    ...props.savedParticipantOptions
  ];
  const selectedOptions = participantOptions.filter(({ config, locked }) => locked || props.selectedParticipantIds.has(config.id));
  const selectedCount = selectedOptions.length;
  const label = selectedCount > 0 ? `${selectedCount} member${selectedCount === 1 ? "" : "s"}` : "Add members";

  function toggleParticipant(id: string): void {
    const removing = props.selectedParticipantIds.has(id);
    props.onSelectedParticipantIdsChange((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    if (removing) {
      props.onSelectedParticipantRuntimeOverridesChange((current) => {
        const { [id]: _removed, ...rest } = current;
        return rest;
      });
    }
  }

  function runtimeOverrideFor(participant: ChatParticipantConfig): ChatParticipantRuntimeOverride | undefined {
    return props.selectedParticipantRuntimeOverrides[participant.id];
  }

  function updateRuntime(participant: ChatParticipantConfig, patch: Pick<ChatParticipant, "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch">): void {
    const runtimeOverride: ChatParticipantRuntimeOverride = {
      model: patch.model,
      homeMachineId: patch.homeMachineId,
      cloudRun: patch.cloudRun,
      reasoningEffort: patch.reasoningEffort,
      agentMode: patch.agentMode,
      permissions: patch.permissions,
      remoteExecution: patch.remoteExecution,
      skipToolchainPreflight: patch.skipToolchainPreflight,
      autoWatch: patch.autoWatch
    };
    props.onSelectedParticipantRuntimeOverridesChange((current) => ({
      ...current,
      [participant.id]: runtimeOverride
    }));
    // Changing a member's settings adds it, once it can run where they put it.
    const option = participantOptions.find(({ config }) => config.id === participant.id);
    if (option && !isNewChatMainSessionOption(participant) && !participantOptionInvalidReason(option, runtimeOverride)) {
      props.onSelectedParticipantIdsChange((current) => new Set(current).add(participant.id));
    }
  }

  return (
    <div className="new-chat-participant-picker" ref={rootRef}>
      <button
        type="button"
        className="new-chat-chip new-chat-participant-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="new-chat-avatar-stack" aria-hidden="true">
          {selectedOptions.slice(0, 4).map(({ config }, index) => (
            <span key={config.id} className="new-chat-avatar-stack-item" style={{ marginLeft: index === 0 ? 0 : -9, zIndex: index + 1 }}>
              {props.renderParticipantAvatar(config)}
            </span>
          ))}
        </span>
        <span>{label}</span>
        <CaretDownIcon size={14} aria-hidden />
      </button>
      {open && (
        <div
          className="new-chat-menu new-chat-participant-menu chat-participant-popover"
          role="menu"
          style={participantMenuMaxHeight === undefined ? undefined : { maxHeight: participantMenuMaxHeight }}
        >
          {participantOptions.length === 0 ? (
            <div className="new-chat-menu-empty">No saved members configured.</div>
          ) : participantOptions.map((option) => {
            const { config: participant, locked } = option;
            const selected = Boolean(locked) || props.selectedParticipantIds.has(participant.id);
            const invalidReason = participantOptionInvalidReason(option, runtimeOverrideFor(participant));
            return (
              <ChatParticipantSelectableRosterRow
                key={participant.id}
                participant={participant}
                cliProviderHosts={props.cliProviderHosts}
                selected={selected}
                locked={locked}
                disabledReason={invalidReason}
                // Where it runs stays choosable while only this computer's CLI is not ready.
                controlsDisabled={Boolean(option.configReason)}
                roleLabel={props.participantRoleLabel(participant)}
                runtimeOverride={runtimeOverrideFor(participant)}
                renderParticipantAvatar={props.renderParticipantAvatar}
                onToggleSelected={() => {
                  if (!locked) {
                    toggleParticipant(participant.id);
                  }
                }}
                onRuntimeChange={updateRuntime}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
