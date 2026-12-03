import { useMemo, useState } from "react";
import type React from "react";
import { CheckIcon, CaretDownIcon, ShieldCheckIcon, SparkleIcon } from "@phosphor-icons/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  effectiveChatAgentPermissionsForProvider,
  normalizeChatAgentMode,
  normalizeChatAgentPermissions,
  normalizeChatParticipantRequestPermission,
  normalizeChatRoleManagementPermission,
  normalizeOptionalChatParticipantRequestPermission,
  resolveChatManageRolesParticipantsPermission
} from "../../../shared/agentPermissions";
import type {
  AgentHealth,
  AppSettings,
  ChatAgentPermissions,
  ChatParticipantRequestPermission,
  ChatProviderKind,
  ChatRoleParticipantDefaults,
  ChatRosterChangeParticipantInput
} from "../../../shared/types";
import { modelCatalogStatus, useProviderModelCatalog, type ProviderModelCatalogHost } from "./use-provider-model-catalog";
import { savedModelId } from "../../../shared/geminiModels";
import { withClassicChatPermissions } from "../../../shared/chatAccessModes";
import { Avatar } from "../avatar/avatar";
import { AvatarStudioDialog } from "../avatar/avatar-studio-dialog";
import { useCustomAvatarLibrary } from "../avatar/custom-avatars";
import { customAvatarId } from "../../../shared/avatarStudio";
import { avatarForChatAvatarOption, avatarForChatParticipant, chatAvatarOptionsForKind, normalizedChatAvatarId } from "./chat-avatars";
import { chatAgentModeLabel, chatModelDefaultLabel } from "./chat-participant-drafts";
import { COMPACTION_RIGHT_OPTIONS, compactionRightLabel, compactionRightOption, compactionRightSummary, useChatCompactionRight } from "./chat-compaction-right";

const PARTICIPANT_REQUEST_PERMISSION_OPTIONS: Array<{ value: ChatParticipantRequestPermission; label: string }> = [
  { value: "ask", label: "Always ask approval" },
  { value: "allow", label: "Allow without approval" },
  { value: "deny", label: "Deny" }
];
export function ChatParticipantSpecRow(props: {
  label: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div className="chat-app-tool-review-spec-row">
      <span>{props.label}</span>
      {props.children}
    </div>
  );
}

export function ChatParticipantAvatarField(props: {
  kind: ChatProviderKind;
  handle: string;
  avatarId?: string;
  /** Drawing a new avatar needs the member's role for context and the ready CLIs. */
  roleLabel?: string;
  settings?: AppSettings;
  agents?: AgentHealth[];
  onSelect: (avatarId: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const currentId = normalizedChatAvatarId(props.kind, props.avatarId, props.handle);
  const options = chatAvatarOptionsForKind(props.kind);
  const customAvatars = props.settings?.chatCustomAvatars ?? [];
  useCustomAvatarLibrary(customAvatars);
  const canDraw = Boolean(props.settings && props.agents);
  const spec = avatarForChatParticipant(
    { id: props.handle, handle: props.handle, kind: props.kind, avatarId: props.avatarId },
    props.handle
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="chat-app-tool-inline-avatar" aria-label="Change avatar">
          <Avatar className="chat-app-tool-review-avatar" spec={spec} />
          <span className="chat-app-tool-inline-avatar-badge" aria-hidden>
            <CaretDownIcon size={11} />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="chat-app-tool-avatar-menu">
        <div className="chat-app-tool-avatar-grid" role="radiogroup" aria-label="Member avatar">
          {canDraw && (
            <button
              type="button"
              className="chat-app-tool-avatar-choice is-create"
              data-testid="avatar-create-tile"
              title="Draw an avatar"
              aria-label="Draw an avatar"
              onClick={() => {
                setOpen(false);
                setStudioOpen(true);
              }}
            >
              <SparkleIcon size={16} aria-hidden />
              <span>Create</span>
            </button>
          )}
          {customAvatars.map((custom) => {
            const id = customAvatarId(custom.id);
            const selected = id === currentId;
            return (
              <button
                type="button"
                key={id}
                className={`chat-app-tool-avatar-choice ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                title={custom.label}
                onClick={() => {
                  props.onSelect(id);
                  setOpen(false);
                }}
              >
                <Avatar
                  className="chat-app-tool-avatar-choice-img"
                  spec={avatarForChatParticipant({ id: custom.id, handle: props.handle, kind: props.kind, avatarId: id }, custom.label)}
                />
              </button>
            );
          })}
          {options.map((option) => {
            const selected = option.id === currentId;
            return (
              <button
                type="button"
                key={option.id}
                className={`chat-app-tool-avatar-choice ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                title={option.label}
                onClick={() => {
                  props.onSelect(option.id);
                  setOpen(false);
                }}
              >
                <Avatar className="chat-app-tool-avatar-choice-img" spec={avatarForChatAvatarOption(option)} />
              </button>
            );
          })}
        </div>
      </PopoverContent>
      {canDraw && props.settings && props.agents && (
        <AvatarStudioDialog
          open={studioOpen}
          member={{ handle: props.handle, roleLabel: props.roleLabel, kind: props.kind }}
          settings={props.settings}
          agents={props.agents}
          onOpenChange={setStudioOpen}
          onUseAvatar={props.onSelect}
        />
      )}
    </Popover>
  );
}

export function ChatParticipantInlineSelectRow(props: {
  label: string;
  value: string;
  current: string;
  options: { value: string; label: string }[];
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  onSelect: (value: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();
  const visibleOptions = useMemo(() => {
    if (!props.searchable || !normalizedQuery) {
      return props.options;
    }
    return props.options.filter((option) => option.label.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, props.options, props.searchable]);
  const contentClassName = props.searchable
    ? "chat-app-tool-inline-menu is-searchable"
    : "chat-app-tool-inline-menu";
  const optionsContent = visibleOptions.length > 0 ? (
    visibleOptions.map((option) => (
      <button
        type="button"
        key={option.value || "__default__"}
        className={`chat-app-tool-inline-option ${option.value === props.current ? "selected" : ""}`}
        onClick={() => {
          props.onSelect(option.value);
          setOpen(false);
          setQuery("");
        }}
      >
        <span>{option.label}</span>
        {option.value === props.current && <CheckIcon size={14} aria-hidden />}
      </button>
    ))
  ) : (
    <span className="chat-app-tool-inline-empty">{props.emptyLabel ?? "No options found"}</span>
  );
  const usePersistentScrollArea = props.searchable && visibleOptions.length > 7;
  function scrollPersistentOptions(event: React.WheelEvent<HTMLDivElement>): void {
    const viewport = event.currentTarget.querySelector<HTMLElement>("[data-slot='scroll-area-viewport']");
    if (!viewport) {
      return;
    }
    const deltaY = event.deltaMode === 1
      ? event.deltaY * 16
      : event.deltaMode === 2
        ? event.deltaY * viewport.clientHeight
        : event.deltaY;
    const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const nextScrollTop = Math.max(0, Math.min(maxScrollTop, viewport.scrollTop + deltaY));
    if (nextScrollTop === viewport.scrollTop) {
      return;
    }
    viewport.scrollTop = nextScrollTop;
    event.stopPropagation();
  }

  return (
    <ChatParticipantSpecRow label={props.label}>
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setQuery("");
          }
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" className="chat-app-tool-inline-edit" aria-label={`Change ${props.label.toLowerCase()}`}>
            <span>{props.value}</span>
            <CaretDownIcon size={14} aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={6} className={contentClassName}>
          {props.searchable && (
            <div className="chat-app-tool-inline-search">
              <input
                value={query}
                autoFocus
                aria-label={`Filter ${props.label.toLowerCase()}`}
                placeholder={props.searchPlaceholder ?? `Filter ${props.label.toLowerCase()}`}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </div>
          )}
          {usePersistentScrollArea ? (
            <ScrollArea type="hover" className="chat-app-tool-inline-options-scroll" onWheelCapture={scrollPersistentOptions}>
              <div className="chat-app-tool-inline-options">{optionsContent}</div>
            </ScrollArea>
          ) : (
            <div className="chat-app-tool-inline-options">{optionsContent}</div>
          )}
        </PopoverContent>
      </Popover>
    </ChatParticipantSpecRow>
  );
}

export function ChatParticipantInlineModelRow(props: {
  kind: ChatProviderKind;
  host?: ProviderModelCatalogHost;
  model?: string;
  onSelect: (model: string | undefined) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState("");
  const value = savedModelId(props.kind, props.model);
  const host = props.host && props.host.cli === props.kind ? props.host : undefined;
  const { catalog, loading, error } = useProviderModelCatalog(props.kind, host);

  const models = catalog?.models ?? [];
  const inheritedLabel = chatModelDefaultLabel(props.kind, host);
  // Without this the list is just the inherited setting until the CLI answers.
  const listStatus = modelCatalogStatus(catalog, loading, error);

  return (
    <ChatParticipantSpecRow label="Model">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setManual(value ?? "");
          }
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" className="chat-app-tool-inline-edit" aria-label="Change model">
            <span>{value ?? inheritedLabel}</span>
            <CaretDownIcon size={14} aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={6} className="chat-app-tool-inline-menu chat-app-tool-inline-model-menu">
          <div className="chat-app-tool-inline-options">
            <button
              type="button"
              className={`chat-app-tool-inline-option ${!value ? "selected" : ""}`}
              onClick={() => {
                props.onSelect(undefined);
                setOpen(false);
              }}
            >
              <span>{inheritedLabel}</span>
              {!value && <CheckIcon size={14} aria-hidden />}
            </button>
            {models.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`chat-app-tool-inline-option ${item.id === value ? "selected" : ""}`}
                onClick={() => {
                  props.onSelect(item.id);
                  setOpen(false);
                }}
              >
                <span>{item.label}</span>
                {item.id === value && <CheckIcon size={14} aria-hidden />}
              </button>
            ))}
            {listStatus && <span className="chat-app-tool-inline-empty" role="status">{listStatus}</span>}
          </div>
          <form
            className="chat-app-tool-inline-manual"
            onSubmit={(event) => {
              event.preventDefault();
              props.onSelect(manual.trim() || undefined);
              setOpen(false);
            }}
          >
            <input value={manual} placeholder="Custom model id" spellCheck={false} onChange={(event) => setManual(event.currentTarget.value)} />
            <button type="submit">Set</button>
          </form>
        </PopoverContent>
      </Popover>
    </ChatParticipantSpecRow>
  );
}

export function ChatParticipantInlinePermissionsRow(props: {
  participant: ChatRosterChangeParticipantInput;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  const mode = normalizeChatAgentMode(props.participant.agentMode);
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const basePermissionsLocked = mode !== "default";
  const lockedTitle = `${chatAgentModeLabel(mode)} manages runtime access. Switch to Custom access to edit these permissions.`;
  const toggles: Array<{
    key: string;
    label: string;
    checked: boolean;
    next: (value: boolean) => ChatAgentPermissions;
  }> = [
    // Classic toggles mean what they say: a CLI mode chosen in the picker ends.
    { key: "repoRead", label: "repo read", checked: permissions.repoRead, next: (value) => withClassicChatPermissions(permissions, { repoRead: value }, props.participant.kind) },
    { key: "workspaceWrite", label: "file editing", checked: permissions.workspaceWrite, next: (value) => withClassicChatPermissions(permissions, { workspaceWrite: value }, props.participant.kind) },
    { key: "webAccess", label: "web access", checked: permissions.webAccess, next: (value) => withClassicChatPermissions(permissions, { webAccess: value }, props.participant.kind) },
    { key: "shell", label: "shell access", checked: permissions.shell.enabled, next: (value) => withClassicChatPermissions(permissions, { shell: { ...permissions.shell, enabled: value } }, props.participant.kind) }
  ];
  return (
    <ChatParticipantSpecRow label="Permissions">
      <div className="chat-app-tool-permission-panel">
        <div className="chat-app-tool-permission-pills" aria-label="Base permissions">
          {toggles.map((toggle) => {
            const className = [
              "chat-app-tool-permission-pill",
              !basePermissionsLocked && toggle.checked ? "is-selected" : "",
              basePermissionsLocked ? "is-locked" : ""
            ].filter(Boolean).join(" ");
            return (
              <button
                type="button"
                key={toggle.key}
                className={className}
                aria-pressed={basePermissionsLocked ? undefined : toggle.checked}
                disabled={basePermissionsLocked}
                title={basePermissionsLocked ? lockedTitle : undefined}
                onClick={() => props.onChange(toggle.next(!toggle.checked))}
              >
                <ShieldCheckIcon className="chat-app-tool-permission-pill-icon" size={12} aria-hidden />
                {toggle.label}
              </button>
            );
          })}
        </div>
      </div>
    </ChatParticipantSpecRow>
  );
}

export function ChatParticipantInlineRequestParticipantsRow(props: {
  participant: Pick<ChatRosterChangeParticipantInput, "permissions">;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const current = permissions.requestParticipants;
  const value = participantRequestPermissionLabel(current);
  return (
    <ChatParticipantInlineSelectRow
      label="Request members"
      value={value}
      current={current}
      options={PARTICIPANT_REQUEST_PERMISSION_OPTIONS}
      onSelect={(requestParticipants) => props.onChange({ ...permissions, requestParticipants: requestParticipants as ChatParticipantRequestPermission })}
    />
  );
}

/** As in Settings (the switch decides, the User, 2026-12-03) or Deny; its
 *  value says what the member does now (chat-compaction-right.ts). */
export function ChatParticipantInlineRequestCompactionRow(props: {
  participant: Pick<ChatRosterChangeParticipantInput, "permissions">;
  /** A member already in the chat: her answer on its own card shows. */
  participantId?: string;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const stored = normalizeChatParticipantRequestPermission(permissions.requestCompaction);
  const right = useChatCompactionRight();
  return (
    <ChatParticipantInlineSelectRow
      label="Request compaction"
      value={compactionRightLabel(stored, props.participantId, right)}
      current={compactionRightOption(stored)}
      options={[...COMPACTION_RIGHT_OPTIONS]}
      onSelect={(requestCompaction) => props.onChange({
        ...permissions,
        requestCompaction: requestCompaction as ChatParticipantRequestPermission
      })}
    />
  );
}

export function ChatParticipantInlineManageRolesParticipantsRow(props: {
  participant: Pick<ChatRosterChangeParticipantInput, "permissions">;
  roleDefaults?: ChatRoleParticipantDefaults;
  onChange: (permissions: ChatAgentPermissions) => void;
}): JSX.Element {
  const permissions = normalizeChatAgentPermissions(props.participant.permissions);
  const explicit = normalizeOptionalChatParticipantRequestPermission(permissions.manageRolesParticipants);
  const roleDefault = normalizeChatRoleManagementPermission(props.roleDefaults?.manageRolesParticipants);
  const resolution = resolveChatManageRolesParticipantsPermission(roleDefault, explicit);
  const current = resolution.effective;
  return (
    <ChatParticipantInlineSelectRow
      label="Manage roles & members"
      value={participantRequestPermissionLabel(resolution.effective)}
      current={current}
      options={PARTICIPANT_REQUEST_PERMISSION_OPTIONS}
      onSelect={(manageRolesParticipants) =>
        props.onChange({
          ...permissions,
          manageRolesParticipants: manageRolesParticipants as ChatParticipantRequestPermission
        })
      }
    />
  );
}

export function ChatParticipantInlineAutoWatchRow(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  description?: string;
}): JSX.Element {
  return (
    <ChatParticipantSpecRow label="Auto-watch">
      <label className={`chat-app-tool-review-toggle ${props.disabled ? "is-disabled" : ""}`}>
        <input
          type="checkbox"
          checked={props.checked}
          disabled={props.disabled}
          onChange={(event) => props.onChange(event.currentTarget.checked)}
        />
        <span className={`chat-app-tool-review-switch ${props.checked ? "on" : ""}`} aria-hidden>
          <span />
        </span>
        <span className="chat-app-tool-review-toggle-text">
          <strong>{props.checked ? "On" : "Off"}</strong>
          <span>{props.description ?? "Watch new chat activity."}</span>
        </span>
      </label>
    </ChatParticipantSpecRow>
  );
}

export function rosterPermissionGrantLabels(participant: ChatRosterChangeParticipantInput): string[] {
  const permissions = effectiveChatAgentPermissionsForProvider(
    participant.kind,
    normalizeChatAgentMode(participant.agentMode),
    normalizeChatAgentPermissions(participant.permissions)
  );
  const labels: string[] = [];
  if (permissions.repoRead) {
    labels.push("repo read");
  }
  if (permissions.workspaceWrite) {
    labels.push("file editing");
  }
  if (permissions.webAccess) {
    labels.push("web access");
  }
  if (permissions.shell.enabled) {
    labels.push(permissions.shell.rules.length > 0 ? "shell rules" : "shell access");
  }
  if (permissions.requestParticipants === "allow") {
    labels.push("request members");
  } else if (permissions.requestParticipants === "deny") {
    labels.push("member requests denied");
  }
  // A stored allow follows the switch like ask (the User, 2026-12-03).
  const compaction = compactionRightSummary(normalizeChatParticipantRequestPermission(permissions.requestCompaction), undefined, undefined);
  if (compaction) labels.push(compaction);
  if (permissions.manageRolesParticipants === "allow") {
    labels.push("manage members");
  } else if (permissions.manageRolesParticipants === "ask") {
    labels.push("manage asks");
  } else if (permissions.manageRolesParticipants === "deny") {
    labels.push("management denied");
  }
  const claudeToolCount = permissions.providerNative?.["claude-code"]?.allowedTools.length ?? 0;
  if (claudeToolCount > 0) {
    labels.push(claudeToolCount === 1 ? "Claude tool" : `${claudeToolCount} Claude tools`);
  }
  return labels;
}

export function participantPermissionSummaryLabels(participant: ChatRosterChangeParticipantInput): string[] {
  const labels = rosterPermissionGrantLabels(participant);
  return labels.length > 0 ? labels : ["No extra permissions"];
}

export function participantRequestPermissionLabel(value: ChatParticipantRequestPermission): string {
  if (value === "allow") {
    return "Allow without approval";
  }
  if (value === "deny") {
    return "Deny";
  }
  return "Always ask approval";
}
