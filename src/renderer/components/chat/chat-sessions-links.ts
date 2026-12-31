import { createContext, useContext, useMemo, useRef } from "react";

import { sessionsViewLabel, sessionsViewNames, sessionsViewText, type SessionsViewNames } from "../../../shared/sessionsViewText";
import type { ChatProviderKind } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";

/**
 * How the sessions view names and reaches members (docs/main-session.md):
 * no handles there, as in T3 Code. A member is its provider's logo and its
 * task's title, and a mention of it in a message is a chip that opens its
 * session at the message the mention is about. Absent in the classic view.
 */
export interface ChatSessionsMemberLink {
  id: string;
  /** Its current or latest task's short title (sessionsMemberTitle). */
  title: string;
  kind?: ChatProviderKind;
  hostLabel?: string;
  /** Where a click opens its session: its reply to its latest task, else
   *  that task. */
  focusMessageId?: string;
}

export interface ChatSessionsLinks {
  mainSessionId: string;
  /** The main session's handle, written by nobody in this view. */
  mainHandle?: string;
  /** Members and former members, by lower-case handle. */
  byHandle: ReadonlyMap<string, ChatSessionsMemberLink>;
  openMember: (participantId: string, focusMessageId?: string) => void;
}

export const ChatSessionsLinksContext = createContext<ChatSessionsLinks | undefined>(undefined);

export function useChatSessionsLinks(): ChatSessionsLinks | undefined {
  return useContext(ChatSessionsLinksContext);
}

/** The sessions view's names (shared/sessionsViewText.ts), from its links. */
export function sessionsViewNamesFromLinks(links: ChatSessionsLinks | undefined): SessionsViewNames | undefined {
  if (!links) return undefined;
  return sessionsViewNames(links.mainHandle, [...links.byHandle].map(([handle, member]) => [handle, member.title] as const));
}

/** The names, the same object while no member's handle or title changed: the
 *  rows that read them are drawn again only when a name changes, not on every
 *  update of the chat (its links are made anew on each). */
export function useStableSessionsViewNames(links: ChatSessionsLinks | undefined): SessionsViewNames | undefined {
  const signature = links
    ? JSON.stringify([links.mainHandle ?? "", [...links.byHandle].map(([handle, member]) => [handle, member.title])])
    : "";
  // The signature stands for the links' names: the memo keeps one object
  // while it is the same.
  const latest = useRef(links);
  latest.current = links;
  return useMemo(() => sessionsViewNamesFromLinks(latest.current), [signature]);
}

/** How the sessions view names members, for the app's own words; absent in
 *  the classic view. Separate from the links so a row that only words text is
 *  not drawn again whenever the links are made anew. */
export const ChatSessionsNamesContext = createContext<SessionsViewNames | undefined>(undefined);

export function useSessionsViewNames(): SessionsViewNames | undefined {
  return useContext(ChatSessionsNamesContext);
}

const asWritten = (text: string): string => text;

/** The main session's name for a sentence in Chinese; one still in English
 *  keeps the English rules (sessionsViewText). */
export const mainSessionNameIn = (text: string): string | undefined => (/\p{Script=Han}/u.test(text) ? t("main session") : undefined);

/** Text the app wrote, as this chat's view shows it: in the sessions view
 *  without handles (sessionsViewText), elsewhere as written. Translate first:
 *  the dictionaries know the sentence as it was written, with its handles. */
export function useSessionsViewText(): (text: string) => string {
  const names = useSessionsViewNames();
  const locale = useLocale();
  return useMemo(() => (names ? (text: string) => sessionsViewText(text, names, locale === "en" ? undefined : mainSessionNameIn(text)) : asWritten), [names, locale]);
}

/** Who a label names, as this chat's view shows it: in the sessions view the
 *  main session by nothing ("") and a member by its task's title; elsewhere
 *  the label as given. */
export function useSessionsViewLabel(): (label: string) => string {
  const names = useSessionsViewNames();
  return useMemo(() => (names ? (label: string) => (label.trim().startsWith("@") ? sessionsViewLabel(label, names) : label) : asWritten), [names]);
}

/** The same links object while mainSessionId, mainHandle, openMember and every
 *  handle's entry stay equal by value (MarkdownText subscribes to this context). */
export function useStableSessionsLinks(links: ChatSessionsLinks | undefined): ChatSessionsLinks | undefined {
  const ref = useRef<{ signature: string; openMember?: ChatSessionsLinks["openMember"]; value: ChatSessionsLinks | undefined }>({
    signature: "",
    openMember: undefined,
    value: undefined
  });
  if (!links) {
    ref.current = { signature: "", openMember: undefined, value: undefined };
    return undefined;
  }
  const signature = JSON.stringify([
    links.mainSessionId,
    links.mainHandle ?? "",
    [...links.byHandle].map(([handle, member]) => [
      handle,
      member.id,
      member.title,
      member.kind ?? "",
      member.hostLabel ?? "",
      member.focusMessageId ?? ""
    ])
  ]);
  if (ref.current.value && ref.current.signature === signature && ref.current.openMember === links.openMember) {
    return ref.current.value;
  }
  ref.current = { signature, openMember: links.openMember, value: links };
  return links;
}

/** The same map as long as its entries are the same: the roster's states are
 *  worked out anew on every update of the chat, and every row that reads
 *  them would otherwise draw again (its markdown too) on every token. */
export function useStableMap<K, V>(map: ReadonlyMap<K, V>): ReadonlyMap<K, V> {
  const ref = useRef(map);
  const previous = ref.current;
  if (previous !== map && (previous.size !== map.size || [...map].some(([key, value]) => previous.get(key) !== value))) {
    ref.current = map;
  }
  return ref.current;
}

/** Keeps the previous value identity while its JSON signature is unchanged. */
export function useStableJsonValue<T>(value: T, signature: string): T {
  const ref = useRef<{ signature: string; value: T }>({ signature, value });
  if (ref.current.signature !== signature) {
    ref.current = { signature, value };
  }
  return ref.current.value;
}
