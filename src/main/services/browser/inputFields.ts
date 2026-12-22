/** Reads one field after another of what the window or a member asked for:
 *  each is what its name says, or the request is refused. */

export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The request must be an object.");
  return value as Fields;
}

export function string(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`"${name}" must be a text.`);
  return value;
}

export function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`"${name}" must be a number.`);
  return value;
}

export function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new Error(`"${name}" must be true or false.`);
  return value;
}

export function oneOf<const Value extends string>(value: unknown, values: readonly Value[], name: string): Value {
  if (!values.includes(value as Value)) throw new Error(`"${name}" must be one of: ${values.join(", ")}.`);
  return value as Value;
}

/** A field that may be left out; clients that fill every field send null. */
export function optional<Value>(value: unknown, name: string, read: (value: unknown, name: string) => Value): Value | undefined {
  return value === undefined || value === null ? undefined : read(value, name);
}
