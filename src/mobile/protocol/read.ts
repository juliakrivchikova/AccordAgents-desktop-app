import { isChatProviderKind } from "../../shared/chatProviders";
import type { ChatProviderKind } from "../../shared/types";

/**
 * How an answer of the server becomes the phone's own data. The server is a
 * separate program, older or newer than this app: a field this app does not
 * know is not taken, a broken one counts as absent, and a row that lacks what
 * it cannot be shown without is dropped alone.
 */
export type Reader<T> = (value: unknown) => T | undefined;

type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
type RequiredKeys<T> = Exclude<keyof T, OptionalKeys<T>>;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Any text, the empty one too. */
export const words: Reader<string> = (value) => typeof value === "string" ? value : undefined;

/** Text that says something: an empty one counts as absent. */
export const name: Reader<string> = (value) => typeof value === "string" && value.trim() ? value : undefined;

export const moment: Reader<string> = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : undefined;

export const count: Reader<number> = (value) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const yes: Reader<true> = (value) => value === true ? true : undefined;

export const yesOrNo: Reader<boolean> = (value) => typeof value === "boolean" ? value : undefined;

export const oneOf = <T extends string>(...known: readonly T[]): Reader<T> => (value) => known.find((item) => item === value);

export const providerKind: Reader<ChatProviderKind> = (value) => isChatProviderKind(value) ? value : undefined;

/** A record of the server's own types, taken as it is: only its being a record is checked. */
export const asSent = <T extends object>(): Reader<T> => (value) => isRecord(value) ? value as T : undefined;

export const or = <T>(reader: Reader<T>, missing: T): Reader<T> => (value) => reader(value) ?? missing;

/** A list whose broken items are left out; what is no list is absent. */
export const list = <T>(item: Reader<T>): Reader<T[]> => (value) =>
  Array.isArray(value) ? value.flatMap((one: unknown) => item(one) ?? []) : undefined;

/**
 * One record. Both tables together name every field of the server's type, so a
 * field added there does not compile until this app takes it. Without a needed
 * one there is no record.
 */
export const shape = <T extends object>(
  needed: { [K in RequiredKeys<T>]: Reader<T[K]> },
  optional: { [K in OptionalKeys<T>]-?: Reader<NonNullable<T[K]>> }
): Reader<T> => (value) => {
  if (!isRecord(value)) return undefined;
  const read: Record<string, unknown> = {};
  for (const [field, reader] of Object.entries<Reader<unknown>>(needed)) {
    const found = reader(value[field]);
    if (found === undefined) return undefined;
    read[field] = found;
  }
  for (const [field, reader] of Object.entries<Reader<unknown>>(optional)) {
    const found = reader(value[field]);
    if (found !== undefined) read[field] = found;
  }
  return read as T;
};
