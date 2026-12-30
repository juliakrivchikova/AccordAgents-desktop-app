import type { ResolvedLocale } from "../language";
import { translateByPattern } from "./patterns";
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

function translateRaw(source: string, locale: Exclude<ResolvedLocale, "en">): string {
  const dict = DICTIONARIES[locale];
  const exact = lookup(dict, source);
  if (exact !== undefined) return exact;

  const literal = (part: string) => lookup(dict, part) ?? part;
  const translatePart = (part: string) => lookup(dict, part) ?? translateByPattern(part, locale, literal) ?? part;
  const byPattern = translateByPattern(source, locale, translatePart);
  if (byPattern !== undefined) return byPattern;

  const trimmed = source.trim();
  if (trimmed && trimmed !== source) {
    const leading = source.slice(0, source.indexOf(trimmed));
    const trailing = source.slice(source.indexOf(trimmed) + trimmed.length);
    const inner = lookup(dict, trimmed) ?? translateByPattern(trimmed, locale, literal);
    if (inner !== undefined) {
      return `${leading}${inner}${trailing}`;
    }
  }
  return source;
}

export function t(source: string, params?: Record<string, string | number>): string {
  if (!source) return source;
  if (activeLocale === "en") {
    return interpolate(source, params);
  }
  const translated = translateRaw(source, activeLocale);
  return interpolate(translated, params);
}

export function tc(context: string, source: string, params?: Record<string, string | number>): string {
  if (!source) return source;
  if (activeLocale === "en") {
    return interpolate(source, params);
  }
  const dict = DICTIONARIES[activeLocale];
  const contextual = lookup(dict, `${context}\u0004${source}`);
  if (contextual !== undefined) {
    return interpolate(contextual, params);
  }
  return t(source, params);
}
