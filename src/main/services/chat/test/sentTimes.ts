/** A member's prompt without when its messages were sent (chat/turns/sentTime.ts),
 *  for a test of everything else in it. */
export function withoutSentTimes(prompt: string): string {
  return prompt
    .replace(/, \d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d\d:\d\d(?=>>>|\])/g, "")
    .replace(/\n\n<<<APP ([0-9a-f]{8})>>>\nSent [^\n]+\n<<<END APP \1>>>/g, "")
    .replace(/(<<<APP [0-9a-f]{8}>>>\n)Sent [^\n]+\n\n/g, "$1");
}
