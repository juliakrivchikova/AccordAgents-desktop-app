import {
  ArrowsInSimpleIcon,
  CaretDownIcon,
  CaretUpIcon,
  FileTextIcon,
  LightningIcon,
  PlugIcon,
  TargetIcon
} from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatProviderKind } from "../../../shared/types";
import type { ChatSlashSuggestion } from "./chat-composer-draft-utils";
import { ChatProviderMark, ChatProviderMarkSlot } from "./chat-member-mark";
import { chatSlashProviderKinds, slashKindCount, type ChatSlashUnavailable } from "./chat-slash-items";
import { ComposerPopupItem, ComposerPopupRow, type ComposerPopupRowEvents } from "./composer-popup";
import type { SlashKind, SlashMatch, SlashMenuItem } from "./slash-menu-model";

// Fixed columns, so a column of marks reads as "works in" (the User, variant A).
const PROVIDER_COLUMNS: readonly ChatProviderKind[] = ["claude-code", "codex-cli", "gemini-cli"];

export const SlashItemRow = (props: ComposerPopupRowEvents & {
  item: SlashMenuItem<ChatSlashSuggestion>;
  match: SlashMatch;
  unavailable?: ChatSlashUnavailable;
}) => {
  useLocale();
  const { item, match, unavailable, ...events } = props;
  return (
    <ComposerPopupItem
      {...events}
      tone={item.disabled ? "unavailable" : "item"}
      icon={slashItemIcon(item.value)}
      name={<><span className="slash-menu-slash">/</span><SlashName name={item.name} marked={match.name} /></>}
      nameText={`/${item.name}`}
      description={<SlashDescription text={item.description} span={match.description} />}
      descriptionText={item.description}
      unavailableReason={unavailable?.reason}
      trailing={(
        <>
          {unavailable?.short && (
            <span className="slash-menu-status"><i aria-hidden="true" />{unavailable.short}</span>
          )}
          <SlashProviderMarks kinds={chatSlashProviderKinds(item.value)} />
        </>
      )}
    />
  );
};

export const SlashFoldRow = (props: ComposerPopupRowEvents & { kind: SlashKind; count?: number }) => {
  useLocale();
  const { kind, count, ...events } = props;
  return (
    <ComposerPopupRow {...events} tone="fold">
      <span className="slash-menu-icon">{count === undefined ? <CaretUpIcon size={14} /> : <CaretDownIcon size={14} />}</span>
      <span className="slash-menu-name">
        {count === undefined ? t("Show fewer") : t("Show all {items}", { items: slashKindCount(kind, count) })}
      </span>
    </ComposerPopupRow>
  );
};

const SlashName = (props: { name: string; marked: readonly number[] }) => {
  const marked = new Set(props.marked);
  const namespaceEnd = props.name.indexOf(":") + 1;
  const runs: Array<{ text: string; marked: boolean; namespace: boolean }> = [];
  for (let index = 0; index < props.name.length; index += 1) {
    const run = { marked: marked.has(index), namespace: index < namespaceEnd };
    const last = runs[runs.length - 1];
    if (last && last.marked === run.marked && last.namespace === run.namespace) {
      last.text += props.name[index];
    } else {
      runs.push({ ...run, text: props.name[index] });
    }
  }
  return (
    <>
      {runs.map((run, index) => {
        const text = run.marked ? <b>{run.text}</b> : run.text;
        return run.namespace ? <span key={index} className="slash-menu-namespace">{text}</span> : <span key={index}>{text}</span>;
      })}
    </>
  );
};

const SlashDescription = (props: { text: string; span?: readonly [number, number] }) => {
  if (!props.span) {
    return <>{props.text}</>;
  }
  const [start, end] = props.span;
  return <>{props.text.slice(0, start)}<b>{props.text.slice(start, end)}</b>{props.text.slice(end)}</>;
};

const SlashProviderMarks = (props: { kinds: readonly ChatProviderKind[] }) => (
  <span className="slash-menu-marks">
    {PROVIDER_COLUMNS.map((kind) => props.kinds.includes(kind)
      ? <ChatProviderMark key={kind} member={{ kind }} className="is-slash" />
      : <ChatProviderMarkSlot key={kind} />)}
  </span>
);

function slashItemIcon(option: ChatSlashSuggestion): JSX.Element {
  if (option.kind === "command") {
    return option.item.id === "goal" ? <TargetIcon size={14} /> : <ArrowsInSimpleIcon size={14} />;
  }
  if (option.kind === "prompt") {
    return <FileTextIcon size={14} />;
  }
  if (option.kind === "skill") {
    return <LightningIcon size={14} />;
  }
  return option.item.iconUrl ? <img src={option.item.iconUrl} alt="" aria-hidden="true" /> : <PlugIcon size={14} />;
}
