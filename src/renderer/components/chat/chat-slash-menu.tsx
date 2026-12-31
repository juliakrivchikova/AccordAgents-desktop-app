import { MagnifyingGlassIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatSlashSuggestion } from "./chat-composer-draft-utils";
import { ChatProviderMark } from "./chat-member-mark";
import { providerLabel } from "./chat-conversation-data";
import {
  CHAT_SLASH_NO_TARGET,
  SLASH_KIND_TITLES,
  chatSlashUnavailable,
  slashSearchedSummary,
  type ChatSlashItem,
  type ChatSlashTarget,
  type ChatSlashUnavailable
} from "./chat-slash-items";
import { SlashFoldRow, SlashItemRow } from "./chat-slash-menu-rows";
import { ComposerPopup, ComposerPopupFooter, ComposerPopupGroup, ComposerPopupList } from "./composer-popup";
import type { SlashMenu, SlashMenuNav } from "./slash-menu-model";

export interface ChatSlashMenuProps {
  menu: SlashMenu<ChatSlashSuggestion>;
  activeIndex: number;
  items: readonly ChatSlashItem[];
  query: string;
  /** The search has not answered yet: who the items are for is unknown. */
  searching: boolean;
  target?: ChatSlashTarget;
  onActivate: (nav: number) => void;
  onHover: (nav: number) => void;
}

/** The "/" popup over the composer, grouped by kind, long groups folded. */
export const ChatSlashMenu = (props: ChatSlashMenuProps) => {
  useLocale();
  const hasTarget = Boolean(props.target);
  const canInsert = props.menu.nav.length > 0;
  const unavailable = unavailableFor(props.menu.nav[props.activeIndex], hasTarget);
  return (
    <ComposerPopup>
      {canInsert
        ? (
          <ComposerPopupList
            label={t("Commands, prompts, skills and plugins")}
            activeIndex={props.activeIndex}
            count={props.menu.nav.length}
            onHover={props.onHover}
          >
            {(onHover) => props.menu.rows.map((row) => {
              if (row.type === "header") {
                return <ComposerPopupGroup key={`group:${row.kind}`} title={t(SLASH_KIND_TITLES[row.kind])} count={row.count} />;
              }
              const events = { index: row.nav, active: row.nav === props.activeIndex, onActivate: props.onActivate, onHover };
              if (row.type === "item") {
                return (
                  <SlashItemRow
                    key={row.item.key}
                    {...events}
                    item={row.item}
                    match={row.match}
                    unavailable={unavailableFor(row, hasTarget)}
                  />
                );
              }
              return <SlashFoldRow key={`${row.type}:${row.kind}`} {...events} kind={row.kind} count={row.type === "more" ? row.count : undefined} />;
            })}
          </ComposerPopupList>
        )
        : <SlashMenuEmpty query={props.query} items={props.items} />}
      <ComposerPopupFooter canInsert={canInsert}>
        {unavailable
          ? <span className="slash-menu-status is-reason"><i aria-hidden="true" /><span>{unavailable.reason}</span></span>
          : props.target ? <SlashMenuFor target={props.target} /> : !props.searching && t(CHAT_SLASH_NO_TARGET)}
      </ComposerPopupFooter>
    </ComposerPopup>
  );
};

const SlashMenuFor = (props: { target: ChatSlashTarget }) => {
  useLocale();
  return (
    <span className="slash-menu-for">
      {t("For")}
      <b>
        {props.target.handles.length > 0
          ? props.target.handles.map((handle) => `@${handle}`).join(", ")
          : props.target.providerKinds.map(providerLabel).join(", ")}
      </b>
      {props.target.providerKinds.map((kind) => <ChatProviderMark key={kind} member={{ kind }} className="is-slash" />)}
    </span>
  );
};

const SlashMenuEmpty = (props: { query: string; items: readonly ChatSlashItem[] }) => {
  useLocale();
  const searched = slashSearchedSummary(props.items);
  return (
    <div className="slash-menu-empty" role="status">
      <MagnifyingGlassIcon size={16} aria-hidden="true" />
      <div>
        <div>{props.query ? t("No matches for “{query}”", { query: props.query }) : t("No commands, prompts, skills or plugins here yet")}</div>
        {props.query && searched && <div className="slash-menu-empty-detail">{t("Searched the names and descriptions of {searched}.", { searched })}</div>}
      </div>
    </div>
  );
};

function unavailableFor(entry: SlashMenuNav<ChatSlashSuggestion> | undefined, hasTarget: boolean): ChatSlashUnavailable | undefined {
  return entry?.type === "item" && entry.item.value.kind === "skill"
    ? chatSlashUnavailable(entry.item.value.item, hasTarget)
    : undefined;
}
