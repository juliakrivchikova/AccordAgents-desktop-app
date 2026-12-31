import type { ResolvedLocale } from "../language";
import type { AppText } from "./appText";
import { translateMessage, translateSentence } from "./translateSentence";
import { zhCNDictionary } from "./zhCN";
import { zhTWDictionary } from "./zhTW";

const DICTIONARIES: Record<Exclude<ResolvedLocale, "en">, Record<string, string>> = {
  "zh-CN": zhCNDictionary,
  "zh-TW": zhTWDictionary
};

let activeLocale: ResolvedLocale = "en";
const listeners = new Set<() => void>();

export function getActiveLocale(): ResolvedLocale {
  return activeLocale;
}

export function setActiveLocale(next: ResolvedLocale): void {
  if (activeLocale === next) return;
  activeLocale = next;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const value = lookup(params, key);
    return value === undefined ? match : String(value);
  });
}

function lookup<T>(dict: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

function translated(source: string, locale: Exclude<ResolvedLocale, "en">): string {
  const dict = DICTIONARIES[locale];
  return lookup(dict, source) ?? translateSentence(source, (template) => dict[template] ?? template, (part) => translated(part, locale)) ?? source;
}

/** The app's own words in the chosen language. Text from a CLI, an agent or
 *  the User is no AppText: show it as it is, or give it as a value in `params`. */
export function t(source: AppText, params?: Record<string, string | number>): string {
  if (!source) return source;
  return interpolate(activeLocale === "en" ? source : translated(source, activeLocale), params);
}

/** `t` for a word whose translation depends on where it stands: the word has a
 *  translation of its own, or one for this context. */
export function tc<C extends string, S extends string>(
  context: C,
  source: S & ([`${C}\u0004${Exclude<S, AppText>}`] extends [keyof typeof zhCNDictionary] ? unknown : never),
  params?: Record<string, string | number>
): string {
  if (!source) return source;
  const contextual = activeLocale === "en" ? undefined : lookup(DICTIONARIES[activeLocale], `${context}\u0004${source}`);
  return contextual === undefined ? t(source as string as AppText, params) : interpolate(contextual, params);
}

/** A value that is one of the app's own words, all of them named here ("This
 *  Mac"), or somebody's text or name ("Build box"), which stays as it is. */
export function tOwn(text: string, ...own: readonly AppText[]): string {
  return (own as readonly string[]).includes(text) ? t(text as AppText) : text;
}

/** An error or a status that reached this place as plain text: the app's own
 *  message or somebody else's (a CLI's, the system's). Translated only when the
 *  whole of it is a message of the app, in which only a number, a version or an
 *  error code varies ("Copying the project to the cloud · 42%"), or one of
 *  APP_MESSAGES; anything else stays word for word. Not for what an agent did or
 *  wrote, nor for names. */
export function tMessage(text: string): string {
  if (activeLocale === "en") return text;
  const dict = DICTIONARIES[activeLocale];
  return lookup(dict, text) ?? translateMessage(text, (template) => dict[template] ?? template) ?? text;
}
