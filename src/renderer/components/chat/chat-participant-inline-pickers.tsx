import { useMemo, useState } from "react";
import type React from "react";
import { CheckIcon, CaretDownIcon } from "@phosphor-icons/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatProviderKind } from "../../../shared/types";
import { modelCatalogStatus, useProviderModelCatalog, type ProviderModelCatalogHost } from "./use-provider-model-catalog";
import { savedModelId } from "../../../shared/geminiModels";
import { chatModelDefaultLabel } from "./chat-participant-drafts";

export function ChatParticipantSpecRow(props: {
  label: string;
  children: React.ReactNode;
}): JSX.Element {
  useLocale();
  return (
    <div className="chat-app-tool-review-spec-row">
      <span>{t(props.label)}</span>
      {props.children}
    </div>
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
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();
  const visibleOptions = useMemo(() => {
    if (!props.searchable || !normalizedQuery) {
      return props.options;
    }
    return props.options.filter(
      (option) => option.label.toLowerCase().includes(normalizedQuery) || t(option.label).toLowerCase().includes(normalizedQuery)
    );
  }, [locale, normalizedQuery, props.options, props.searchable]);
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
        <span>{t(option.label)}</span>
        {option.value === props.current && <CheckIcon size={14} aria-hidden />}
      </button>
    ))
  ) : (
    <span className="chat-app-tool-inline-empty">{t(props.emptyLabel ?? "No options found")}</span>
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

  const loweredLabel = t(props.label).toLowerCase();
  const filterLabel = t("Filter {label}", { label: loweredLabel });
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
          <button type="button" className="chat-app-tool-inline-edit" aria-label={t("Change {label}", { label: loweredLabel })}>
            <span>{t(props.value)}</span>
            <CaretDownIcon size={14} aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={6} className={contentClassName}>
          {props.searchable && (
            <div className="chat-app-tool-inline-search">
              <input
                value={query}
                autoFocus
                aria-label={filterLabel}
                placeholder={props.searchPlaceholder ? t(props.searchPlaceholder) : filterLabel}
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
  useLocale();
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
    <ChatParticipantSpecRow label={t("Model")}>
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
          <button type="button" className="chat-app-tool-inline-edit" aria-label={t("Change model")}>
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
            {listStatus && <span className="chat-app-tool-inline-empty" role="status">{t(listStatus)}</span>}
          </div>
          <form
            className="chat-app-tool-inline-manual"
            onSubmit={(event) => {
              event.preventDefault();
              props.onSelect(manual.trim() || undefined);
              setOpen(false);
            }}
          >
            <input value={manual} placeholder={t("Custom model id")} spellCheck={false} onChange={(event) => setManual(event.currentTarget.value)} />
            <button type="submit">{t("Set")}</button>
          </form>
        </PopoverContent>
      </Popover>
    </ChatParticipantSpecRow>
  );
}
