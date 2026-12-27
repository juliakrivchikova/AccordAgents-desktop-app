const EMOJI = String.raw`\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*`;

/** Emoji joined into one, and a line's end as Windows writes it, are left as they are. What follows them in the pattern draws nothing, or turns the text around it. */
const HIDDEN = new RegExp(String.raw`(${EMOJI}(?:\u200D${EMOJI})+|\r\n)|(?![\n\t\p{Variation_Selector}])[\p{Cc}\p{Default_Ignorable_Code_Point}\u2028\u2029]`, "gu");

const escapeOf = (character: string): string => {
  const code = character.codePointAt(0)!.toString(16).toUpperCase();
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};

/** What she is asked to allow, with every character in it that could make it read differently from what runs: U+202E as \u202E. */
export const visible = (text: string): string => text.replace(HIDDEN, (match, kept?: string) => kept ?? escapeOf(match));
