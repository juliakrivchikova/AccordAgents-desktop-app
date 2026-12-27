/** Whether a press is a letter's key: as typed, or by its place where the
 *  layout types a non-Latin letter (Cyrillic, Greek); on Dvorak or Colemak
 *  that place is another Latin letter, and is not taken. */
export function pressesLetter(event: Pick<KeyboardEvent, "key" | "code">, letter: string): boolean {
  const typed = (event.key ?? "").toLowerCase();
  return typed === letter || (event.code === `Key${letter.toUpperCase()}` && !/^[a-z]$/.test(typed));
}
