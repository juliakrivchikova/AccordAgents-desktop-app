import { tagHighlighter, tags } from "@lezer/highlight";

/**
 * Code's colors by what each piece of it is, as classes (file-panel.css
 * colors them from the theme): one set for the panel's editor and for a
 * change shown as the reply recorded it (Review), so both read alike.
 */
export const codeHighlighter = tagHighlighter([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword], class: "code-tok-keyword" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: "code-tok-string" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: "code-tok-number" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: "code-tok-comment" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName], class: "code-tok-function" },
  { tag: [tags.typeName, tags.className, tags.namespace], class: "code-tok-type" },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], class: "code-tok-property" },
  { tag: [tags.meta, tags.processingInstruction, tags.tagName], class: "code-tok-meta" },
  { tag: tags.heading, class: "code-tok-heading" },
  { tag: [tags.link, tags.url], class: "code-tok-link" },
  { tag: tags.emphasis, class: "code-tok-emphasis" },
  { tag: tags.strong, class: "code-tok-strong" },
  { tag: tags.invalid, class: "code-tok-invalid" }
]);
