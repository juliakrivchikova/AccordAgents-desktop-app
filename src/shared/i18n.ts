export {
  APP_LANGUAGES,
  LANGUAGE_STORAGE_KEY,
  normalizeAppLanguage,
  resolveAppLanguage,
  resolveSystemLocale,
  type AppLanguage,
  type ResolvedLocale
} from "./language";

export {
  getActiveLocale,
  interpolate,
  setActiveLocale,
  subscribeLocale,
  t,
  tc
} from "./i18n/runtime";
