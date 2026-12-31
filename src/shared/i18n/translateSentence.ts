import { APP_MESSAGES, APP_SENTENCES } from "./sentences";

type Translate = (text: string) => string;

interface Sentence {
  template: string;
  pattern: RegExp;
  values: string[];
}

const NUMBERS = new Set(["count", "left", "done", "total", "submitted", "required", "signed", "percent", "used", "min", "max", "hours", "minutes", "seconds"]);
const NUMBER = "[\\d.,]+[kM]?";
const VALUE = /\{(\w+)\}/g;

function sentence(template: string): Sentence {
  const values: string[] = [];
  // The odd pieces are the values' names.
  const pattern = template.split(VALUE).map((piece, index) => {
    if (index % 2 === 0) return piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    values.push(piece);
    return NUMBERS.has(piece) ? `(${NUMBER})` : "([\\s\\S]+?)";
  }).join("");
  return { template, values, pattern: new RegExp(`^${pattern}$`, "i") };
}

let compiled: { sentences: Sentence[]; messages: Sentence[] } | undefined;

function sentences(): { sentences: Sentence[]; messages: Sentence[] } {
  if (!compiled) {
    const messages = APP_MESSAGES.map(sentence);
    const all = [...messages, ...APP_SENTENCES.map(sentence)];
    // One that starts with somebody's value fits more texts than one that starts with the app's words.
    const wide = (template: string): boolean => {
      const first = /^\W?\{(\w+)\}/.exec(template)?.[1];
      return first !== undefined && !NUMBERS.has(first) && !first.startsWith("own");
    };
    compiled = { sentences: [...all.filter(({ template }) => !wide(template)), ...all.filter(({ template }) => wide(template))], messages };
  }
  return compiled;
}

/** A sentence the app built, put into the language its `translation` and
 *  `translate` (for the app's own words among its values) speak. */
export function translateSentence(source: string, translation: (template: string) => string, translate: Translate): string | undefined {
  // Inside another sentence an app's word may start with a small letter.
  const own = (text: string): string => {
    const said = translate(text);
    const capital = text.charAt(0).toUpperCase() + text.slice(1);
    const saidCapital = said === text && capital !== text ? translate(capital) : capital;
    return saidCapital === capital ? said : saidCapital;
  };
  const steps = stepsText(source, own);
  if (steps !== undefined) return steps;
  for (const { template, pattern, values } of sentences().sentences) {
    const match = pattern.exec(source);
    if (match) return filled(translation(template), values, match.slice(1), (name, value) => valueText(name, value, own));
  }
  const time = whenText(source, own);
  if (time !== undefined) return time;
  // Words of the app side by side ("v3 · fully approved").
  return source.includes(" · ") ? source.split(" · ").map(translate).join(" · ") : undefined;
}

/** A whole message of the app in plain text: one only the app words so, or one
 *  in which only numbers, versions and error codes vary. */
export function translateMessage(source: string, translation: (template: string) => string): string | undefined {
  const { sentences: all, messages } = sentences();
  for (const { template, pattern, values } of all) {
    const match = pattern.exec(source);
    if (!match) continue;
    const found = match.slice(1);
    if (messages.some((message) => message.template === template) || found.every((value) => /^(-?\d[\w.,-]*|[A-Z][A-Z0-9_]+)$/.test(value))) {
      return filled(translation(template), values, found, (_name, value) => value);
    }
  }
  return undefined;
}

function filled(translation: string, names: readonly string[], values: readonly string[], text: (name: string, value: string) => string): string {
  return translation.replace(VALUE, (whole, name: string) => {
    const at = names.indexOf(name);
    return at < 0 ? whole : text(name, values[at]!);
  });
}

function valueText(name: string, value: string, own: Translate): string {
  if (name.startsWith("own")) return own(value);
  if (name.startsWith("when")) return whenText(value, own) ?? value;
  if (name.startsWith("list")) {
    const parts = value.split(/, (?:and )?| and /);
    const said = parts.map(own);
    return said.some((part, index) => part !== parts[index]) ? said.join("、") : value;
  }
  return value;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time as the app writes it: "today at 14:02", "yesterday", "Fri", "Sun 6:00 PM", "12 Nov, 14:02", "28 Sept" (British English), "Nov 22, 2026". */
function whenText(when: string, own: Translate): string | undefined {
  const time = /^(\d{1,2}:\d{2})(?::\d{2})?(?:\s(AM|PM))?$/.exec(when);
  if (time) return time[2] ? `${time[2] === "AM" ? "上午" : "下午"}${time[1]}` : when;
  const day = /^(today|yesterday|sun|mon|tue|wed|thu|fri|sat)(?:,? (?:at )?(.+))?$/i.exec(when);
  if (day) return withTime(own(day[1]!), day[2], own);
  const date = /^(?:(\d{1,2}) ([A-Z][a-z]{2}|Sept)|([A-Z][a-z]{2}) (\d{1,2}))(?:, (\d{4})(?!:))?(?:,? (?:at )?(.+))?$/.exec(when);
  const month = date ? MONTHS.indexOf((date[2] ?? date[3]!).slice(0, 3)) + 1 : 0;
  if (!date || month === 0) return undefined;
  return withTime(`${date[5] ? `${date[5]}年` : ""}${month}月${date[1] ?? date[4]}日`, date[6], own);
}

function withTime(day: string, time: string | undefined, own: Translate): string | undefined {
  if (!time) return day;
  const said = whenText(time, own);
  return said === undefined ? undefined : `${day} ${said}`;
}

const STEPS = /, (?=(?:searched for|read \d|listed \d|called |ran \d))/;

/** "Read 2 files, ran 1 shell command" (claudeStepSummary). */
function stepsText(source: string, own: Translate): string | undefined {
  if (!/^(?:Thought for|Searched for|Read \d|Listed \d|Called )/.test(source) || !STEPS.test(source)) return undefined;
  return source.split(STEPS).map(own).join("，");
}
