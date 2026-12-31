export type AppLanguage = "system" | "en" | "zh-CN" | "zh-TW";
export type ResolvedLocale = "en" | "zh-CN" | "zh-TW";

export const LANGUAGE_STORAGE_KEY = "accordagents-language";

export const APP_LANGUAGES: readonly AppLanguage[] = ["system", "en", "zh-CN", "zh-TW"];

export function normalizeAppLanguage(value: unknown): AppLanguage {
  if (typeof value !== "string") return "system";
  const cleaned = value.trim();
  if (cleaned === "system" || cleaned === "en" || cleaned === "zh-CN" || cleaned === "zh-TW") {
    return cleaned;
  }
  const lower = cleaned.toLowerCase().replace(/_/g, "-");
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "zh" || lower.startsWith("zh-")) {
    return /(?:^|-)(?:hant|tw|hk|mo)(?:$|-)/.test(lower) ? "zh-TW" : "zh-CN";
  }
  return "system";
}

export function resolveSystemLocale(preferredLanguages: readonly string[]): ResolvedLocale {
  for (const raw of preferredLanguages) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!tag) continue;
    if (tag === "en" || tag.startsWith("en-")) {
      return "en";
    }
    if (tag === "zh" || tag.startsWith("zh-")) {
      return /(?:^|-)(?:hant|tw|hk|mo)(?:$|-)/.test(tag) ? "zh-TW" : "zh-CN";
    }
  }
  return "en";
}

export function resolveAppLanguage(language: unknown, preferredLanguages: readonly string[]): ResolvedLocale {
  const normalized = normalizeAppLanguage(language);
  return normalized === "system" ? resolveSystemLocale(preferredLanguages) : normalized;
}
