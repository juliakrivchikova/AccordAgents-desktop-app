import { useState, type ReactNode } from "react";
import { CaretDownIcon, CheckIcon } from "@phosphor-icons/react";

import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { mainSessionProviderKey, type MainSessionProviderOption } from "../../../shared/mainSessionProviders";
import type { ChatParticipant, ChatReasoningEffort, ProviderModel, ProviderModelCatalog } from "../../../shared/types";
import { TURN_RUNNING_NOTE } from "./chat-access-controls";
import { ChatProviderMark } from "./chat-member-mark";
import { buildModelMenuEntries, type ModelMenuEntry, type ModelMenuSelection } from "./chat-model-groups";
import type { ProviderSwitchChoice } from "./chat-provider-switch-dialog";
import { ProviderSwitchModels, type ProviderSwitchMenu } from "./chat-provider-switch-menu";

export interface ChatModelDropdownProps {
  value: Pick<ChatParticipant, "kind" | "hostId">;
  providers?: readonly MainSessionProviderOption[];
  onProviderChange?: (option: MainSessionProviderOption) => void;
  /** An existing member: its providers to look at, and the models of the one
   *  looked at that its session can move to (docs/design/provider-switch). */
  providerSwitch?: ProviderSwitchMenu;
  onSwitchChoice?: (choice: ProviderSwitchChoice) => void;
  catalog: ProviderModelCatalog | undefined;
  model: string | undefined;
  defaultModel: ProviderModel | undefined;
  defaultLabel: string;
  models: readonly ProviderModel[];
  savedEffort: ChatReasoningEffort | undefined;
  configEffort: ChatReasoningEffort | undefined;
  loading?: boolean;
  /** Disables choices inside the menu (a running turn still lets the user inspect them). */
  disabled?: boolean;
  /** Disables the trigger button itself (used in Accord dialog when locked). */
  triggerDisabled?: boolean;
  title: string;
  label: ReactNode;
  testId: string;
  align?: "start" | "end";
  onSelect: (selection: ModelMenuSelection) => void;
}

interface ModelEntryRowProps {
  entry: ModelMenuEntry;
  disabled?: boolean;
  onSelectEntry: (selection: ModelMenuSelection) => void;
  onQuickSelectRow: (selection: ModelMenuSelection) => void;
}

const ModelEntryRow = ({ entry, disabled, onSelectEntry, onQuickSelectRow }: ModelEntryRowProps): JSX.Element => {
  useLocale();
  if (entry.options.length === 0) {
    return (
      <DropdownMenuItem
        data-testid="chat-model-option"
        data-value={entry.value}
        role="menuitemradio"
        aria-checked={entry.selected}
        disabled={disabled}
        className={cn("min-h-7 gap-2 px-2 py-1", entry.description && "items-start py-1.5", entry.selected && "bg-ui-row-active text-ui-select-fg font-medium")}
        onSelect={() => onSelectEntry(entry.rowSelection)}
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate">{entry.label}</span>
            {entry.effortHint && <span className="shrink-0 text-ui-12 font-normal text-ui-text-3">{entry.effortHint}</span>}
          </span>
          {entry.description && <span className="block text-ui-12 leading-snug font-normal text-ui-text-3">{entry.description}</span>}
        </span>
        {entry.selected && <CheckIcon className="ml-auto size-3.5 text-ui-select-fg" aria-hidden />}
      </DropdownMenuItem>
    );
  }

  const hasOptionDescriptions = entry.options.some((option) => Boolean(option.description));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        data-testid="chat-model-option"
        data-value={entry.value}
        aria-current={entry.selected ? "true" : undefined}
        className={cn("min-h-7 gap-2 px-2 py-1", entry.description && "items-start py-1.5", disabled && "opacity-50", entry.selected && "bg-ui-row-active data-[state=open]:bg-ui-row-active")}
        onClick={(event) => {
          if (disabled) return;
          // Direct mouse click chooses the model with its displayed default/compatible effort;
          // hover and keyboard ArrowRight/Enter still open the effort submenu.
          event.preventDefault();
          onQuickSelectRow(entry.rowSelection);
        }}
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className={cn("truncate", entry.selected && "font-medium text-ui-select-fg")}>{entry.label}</span>
            {entry.effortHint && <span className="shrink-0 text-ui-12 font-normal text-ui-text-3">{entry.effortHint}</span>}
          </span>
          {entry.description && <span className="block text-ui-12 leading-snug font-normal text-ui-text-3">{entry.description}</span>}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        data-testid="chat-model-effort-submenu"
        className={cn("min-w-[172px]", hasOptionDescriptions && "w-[228px]")}
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        {entry.submenuLabel && <DropdownMenuLabel>{entry.submenuLabel}</DropdownMenuLabel>}
        {entry.options.map((option) => (
          <DropdownMenuItem
            key={option.key}
            data-testid="chat-effort-option"
            data-value={option.value}
            data-model-value={option.catalogModelId}
            role="menuitemradio"
            aria-checked={option.selected}
            disabled={disabled}
            className={cn("min-h-7 gap-2 px-2 py-1", option.description && "items-start py-1.5", option.selected && "bg-ui-row-active text-ui-select-fg font-medium")}
            onSelect={() => onSelectEntry(option.selection)}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{option.label}</span>
              {option.description && <span className="block text-ui-12 leading-snug font-normal text-ui-text-3">{option.description}</span>}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {option.hint && (!option.selected || option.value === "") && <span className="text-ui-12 font-normal text-ui-text-3">{option.hint}</span>}
              {option.selected && <CheckIcon className="size-3.5 text-ui-select-fg" aria-hidden />}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
};

/** The Provider section: New chat's provider, or the providers an existing
 *  member's session can move to, the one looked at checked. */
const ProviderRows = (props: {
  options: readonly MainSessionProviderOption[];
  checkedKey: string;
  disabled?: boolean;
  onPick: (option: MainSessionProviderOption, event: Event) => void;
}): JSX.Element => {
  useLocale();
  return (
    <>
      <DropdownMenuLabel>{t("Provider")}</DropdownMenuLabel>
      <DropdownMenuGroup>
        {props.options.map((option) => {
          const key = mainSessionProviderKey(option);
          const selected = key === props.checkedKey;
          return (
            <DropdownMenuItem
              key={key} data-testid="chat-model-provider" data-value={key} role="menuitemradio" aria-checked={selected} disabled={props.disabled}
              className={cn("min-h-7 gap-2 px-2 py-1", selected && "bg-ui-row-active text-ui-select-fg font-medium")}
              onSelect={(event) => props.onPick(option, event)}
            >
              <ChatProviderMark member={{ kind: option.kind, hostLabel: option.hostLabel }} className="is-mini" />
              <span className="truncate">{option.label}</span>
              {selected && <CheckIcon className="ml-auto size-3.5 text-ui-select-fg" aria-hidden />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  );
};

/** Unified model + effort popover built on UI kit DropdownMenu with cascading effort/variant and More models submenus. */
export const ChatModelDropdown = (props: ChatModelDropdownProps): JSX.Element => {
  useLocale();
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState<MainSessionProviderOption>();
  const itemsDisabled = Boolean(props.disabled || props.triggerDisabled);
  const built = buildModelMenuEntries({
    kind: props.value.kind, catalog: props.catalog, model: props.model, defaultModel: props.defaultModel,
    defaultLabel: props.defaultLabel, models: props.models, savedEffort: props.savedEffort, configEffort: props.configEffort, hostId: props.value.hostId
  });
  const activeOlder = built.older.find((entry) => entry.selected);
  const currentProviderKey = mainSessionProviderKey(props.value);
  const handleQuickSelectRow = (selection: ModelMenuSelection): void => { props.onSelect(selection); setOpen(false); };

  return (
    <DropdownMenu open={open} onOpenChange={(next) => { setOpen(next); if (!next) setBrowsing(undefined); }}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="chat-model-chip composer-menu-trigger" data-testid={props.testId} aria-label={props.title} disabled={props.triggerDisabled}>
          {props.label}
          <CaretDownIcon className="composer-menu-chevron" size={12} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top" align={props.align ?? "end"} sideOffset={6} collisionPadding={8}
        data-testid={`${props.testId}-menu`} className="w-[272px] max-w-[calc(100vw-16px)]"
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        {props.providers && props.onProviderChange && (
          <ProviderRows options={props.providers} checkedKey={currentProviderKey} disabled={itemsDisabled} onPick={(option) => props.onProviderChange?.(option)} />
        )}
        {props.providerSwitch && props.providerSwitch.options.length > 1 && (
          <ProviderRows options={props.providerSwitch.options} checkedKey={browsing ? mainSessionProviderKey(browsing) : currentProviderKey} disabled={itemsDisabled}
            onPick={(option, event) => { event.preventDefault(); setBrowsing(mainSessionProviderKey(option) === currentProviderKey ? undefined : option); }} />
        )}
        {browsing && props.providerSwitch ? (
          <ProviderSwitchModels provider={browsing} switcher={props.providerSwitch} disabled={itemsDisabled} onChoose={(choice) => props.onSwitchChoice?.(choice)} />
        ) : <>
        <DropdownMenuLabel>{t("Model")}</DropdownMenuLabel>
        {props.disabled && <p className="px-2 py-1 text-ui-12 leading-snug text-ui-text-3" data-testid="chat-model-busy">{t(TURN_RUNNING_NOTE)}</p>}
        <DropdownMenuGroup>
          {built.latest.map((entry) => <ModelEntryRow key={entry.key} entry={entry} disabled={itemsDisabled} onSelectEntry={props.onSelect} onQuickSelectRow={handleQuickSelectRow} />)}
          {built.unlisted && <ModelEntryRow key={built.unlisted.key} entry={built.unlisted} disabled={itemsDisabled} onSelectEntry={props.onSelect} onQuickSelectRow={handleQuickSelectRow} />}
        </DropdownMenuGroup>
        {built.older.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                data-testid="chat-model-more"
                className={cn("min-h-7 gap-2 px-2 py-1 text-ui-text-2", itemsDisabled && "opacity-50", activeOlder && "bg-ui-row-active text-ui-select-fg data-[state=open]:bg-ui-row-active")}
              >
                <span className="shrink-0">{t("More models")}</span>
                {activeOlder && <span className="truncate text-ui-12 font-normal text-ui-text-3">{activeOlder.label}</span>}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent data-testid="chat-model-more-submenu" className="w-[240px]" onEscapeKeyDown={(event) => event.stopPropagation()}>
                <DropdownMenuLabel>{t("Older models")}</DropdownMenuLabel>
                {built.older.map((entry) => <ModelEntryRow key={entry.key} entry={entry} disabled={itemsDisabled} onSelectEntry={props.onSelect} onQuickSelectRow={handleQuickSelectRow} />)}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        )}
        {props.loading && <Delayed><p className="px-2 py-1 text-ui-12 leading-snug text-ui-text-3">{t("Reading the models…")}</p></Delayed>}
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
