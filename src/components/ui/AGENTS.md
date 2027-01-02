# UI kit rules

This folder is the UI kit: domain-agnostic components built on shadcn and Radix (`radix-ui`), styled only with the app's tokens. Every renderer screen is composed from it. Read this file before adding or changing anything here, and before building UI in a feature. The process for writing renderer code is the `renderer-ui-code` skill.

## Where things live

- `src/components/ui/*`: the kit. One component per job (`Button`, `Select`, `Dialog`, `Popover`, `Tooltip`, `Switch`, `Spinner`, `LoadingBar`, `Delayed`...). No imports from features, `src/shared` or the IPC bridge, and no props named after business entities.
- `src/renderer/components/primitives/*`: app-level compositions of the kit that every feature shares (`AppSelect`, `IconButton`, `SidePanelIcon`, `Notice`, `EmptyState`, `FormRow`...). Import them from `../primitives` (the index).
- `src/renderer/components/<feature>/*`: domain components, composed from the two above.
- Tokens: `src/renderer/styles/app-theme.css` (`--ui-*`, light in `:root`, dark in `.dark`, exposed to Tailwind through `@theme inline`). The `--app-*` names are legacy aliases: read them, do not add new ones.

## Extending the kit

1. Look for an existing component first (`grep -rn "@/components/ui/<name>" src`). A variant of the same job is a new `variant` or `size`, a slot or `children`, never a behavior-changing boolean flag. A different job is a new kit component.
2. New props are optional with defaults, so no consumer changes by accident. Before changing a default or style, inspect its consumers to identify the usages affected.
3. Design the API for the use case in front of you; generalize when a second real use appears.
4. Keep the shadcn file shape (`data-slot`, `cn()`, `cva` variants) so upstream updates stay mergeable.

## Tokens only

- Colors: `bg-ui-*`, `text-ui-*`, `border-ui-*`, or `var(--ui-*)` in CSS. No hex, `rgb()` or `hsl()` in features; `make lint-colors` enforces it.
- No `:has()` that reaches from a wide ancestor into what is under it (`body:has(.x) .y`, Tailwind's `group-has-*`): every letter typed anywhere then styles the whole window again, 14ms in a long paper (2027-01-02). Give the element an attribute, or set a token on the ancestor. `:has()` on the styled element itself is fine.
- Text: `text-ui-11/12/13/14/16/20`. Body and controls are 13, chat text and the composer 14, view titles 16, a screen's one heading 20. Weights 400, 500 for labels and buttons, 600 for headings.
- Radii: `rounded-ui-8` for every control, row, list item, menu item, icon button, option and card; `rounded-ui-12` for overlays (popover, context menu, select content, dialog) and the composer; `rounded-ui-6` only for a segmented tab inside an 8px track. Small marks (code, kbd, avatars) keep their own. One exception (the User, 2026-11-30): the sidebar's Update button is a filled circle in the primary color, as in Claude's desktop app (`IconButton` `tone="primary"`).
- Motion explains a change of state or place; nothing decorative, staggered or bouncing. Three durations, one curve: `--ui-duration-fast` (120ms) for hover, press and what leaves, `--ui-duration-base` (160ms) for what enters, `--ui-duration-slow` (200ms) for a panel sliding in; `--ui-ease-out` (`duration-120 ease-ui-out`). Distances are 4 to 8px (a panel's 24px), scale from 0.97.
  - Only `transform` and `opacity` (`translate`, `scale`) move. A layout change happens once, at once, and the thing slides over it (`usePanelMotion`). Never animate width, height, position, margins, shadows or blur; the one exception is `Fold`'s height, for short content outside the timeline. No `will-change`, no animation library, no per-frame script.
  - One implementation per kind, all in `src/renderer/styles/motion.css`: popups, menus and tooltips `ui-motion-popup`, dialogs `ui-motion-dialog` over `ui-motion-fade` (the kit's components have them), what arrives in a list `useSettled` and `useArrivalClass`, folds `Fold` with `FoldCaret` (`motion="fade"` in the timeline), segmented tabs `useTabSlide`, side panels and the terminal `usePanelMotion`. A fold or a button that leaves with a motion stays for it by `usePresence`.
  - A layer that holds focus or keys (menu, submenu, select, popover, dialog, the chat search, `ComposerMenu`) opens with its motion and closes at once: on screen a moment longer, it would take the Enter, Escape or text meant for what is under it.
  - Tooltips, folds, notices, toasts and panels may leave with a motion. State changes at once: what leaves is only a picture, `inert` where it has controls. The browser panel closes at once: its page is a native view that cannot fade.
  - What a chat, a screen or a scrolled-back row brings with it stands at once: only a change made while it is on screen moves. Message rows and streaming text never animate. The global reduced-motion rule stays in force.

## Sizes

- 28px (`h-7`, `size="sm"`, `IconButton` default) for toolbars, settings rows, list rows and selects; 24px (`xs`) for dense rows; 32px (`default`) for dialog actions.
- Icons: 14px in 28px controls, 16px in headers and empty states, 12px in list marks.
- Title rows are `--app-header-height` tall (46px in the window, 34px inside the inset workspace) so their middle stays level with the macOS traffic lights.

## Hover, selection, focus

- Hover on rows, list items, menu items and ghost buttons: `hover:bg-ui-row-hover`, a soft brand tint. Never a gray hover.
- Selected: `bg-ui-row-active text-ui-select-fg`. Cards: `--ui-card-hover-bg` and `--ui-card-hover-border` on hover.
- Focus: `focus-visible:ring-2 focus-visible:ring-ui-focus-ring`, with `ring-offset-2 ring-offset-ui-bg` on filled controls.
- The composer is the exception: no border or ring while typing, the caret is enough.

## Icons

- Phosphor only (`@phosphor-icons/react`, the `...Icon` names), regular weight; `fill` marks a pressed or open state. No `lucide-react`.
- The side panel toggle is `SidePanelIcon`; reuse it rather than mirroring an icon again.

## A paper's name

A paper's name that opens the paper looks the same everywhere: the chip with the papers icon and the name it has now, `ArtifactLink` on the desktop and `PaperChip` on the phone (the User, 2027-01-02). A row or a card that opens the paper as a whole, and the title of the paper that is open, keep their own look.

## Popups and tooltips

- Tooltips are the kit `Tooltip` (provider delay 600ms, 300ms between neighbours). Pass `tooltip` to `IconButton` when a label needs one.
- No native `title` on interactive controls: it shows at once and looks foreign. Hover cards open after 500ms.
- Every hover-triggered popup is delayed, so nothing pops up on a pointer passing by; an explicit click or keyboard activation responds at once.

## Select

One select everywhere: the kit `Select` (shadcn on our tokens). Features use `AppSelect` from primitives: options with an optional icon, `size="sm"` in settings rows, content opens under the trigger at its width, radius 12, and the chosen item shows only a check. Do not build dropdown menus out of buttons for a choice of values.

## Loading and layout stability

The User finds flicker and jumping unacceptable (2026-11-22). The rules:

- No loading card or "Loading…" text over content. Opening something keeps the old content on screen until the new one is in.
- A wait shows nothing for its first `LOADING_DELAY_MS` (400ms). Wrap any loading mark (a spinner in a button, a "Loading" line, a placeholder) in `Delayed`, or use `useDelayedFlag`.
- An area that loads for longer gets `LoadingBar`: a thin moving line along its top edge.
- A click never adds a mark that pushes text aside. Marks sit after the title (a row's spinner and dots are at its end), and a control keeps its position across states (the sidebar toggle stands in the same place open and closed).
- Show a press at once through the control itself (selected row, disabled button), not through a new element.

## Spinner

- Only the kit `Spinner`: the six-ray star the User chose (variant B). All spinners share one phase.
- Its color comes from where it sits: the link color in text and rows, the button's color inside a button. Sizes: 12 in list rows, 14 in buttons and status lines, 16 on its own.
- Give it `label` when it is the only sign of the state; otherwise it is hidden from screen readers.
- It is for work that is going on (a running chat, a long install), not for a quick request; wrap the quick case in `Delayed`.

## Scrollbars

Scrollbars are hidden until their area is hovered (global rule in `app-foundation.css`). Do not restyle them per component, and do not set `scrollbar-width`: it makes macOS show classic, always-visible bars.

## Copy

UI text is English. No em dashes and no middle dots as separators: use commas, colons, parentheses or separate elements.

The app is shown in English, Simplified and Traditional Chinese. It translates its own words and nothing else: what a CLI, an agent or the User wrote (output, commands, step descriptions, titles, names, paths, model names) is shown exactly as it came, in the row and in its tooltip alike. The type `AppText` keeps the two apart: `t()` takes only that, and a plain `string` does not compile.

- `t("Delete {name}?", { name })` from `src/renderer/lib/i18n.tsx`: a text of the app. The English text is the key, and it compiles only with its entries in `src/shared/i18n/zhCN/` and `src/shared/i18n/zhTW/` (Taiwan terms), added in the same change. Foreign text goes in as a value. `tc(context, text)` is for a short word with several meanings.
- `appSentence(...)`: a sentence that `src/shared` or the main process builds from values and a screen translates later. It needs its template in `src/shared/i18n/sentences.ts` and both dictionaries. Never mark a text from elsewhere with it.
- `tOwn(text, "This Mac", ...)`: a value that is either one of the named words of the app or somebody's own name.
- `tMessage(text)`: an error or a status that arrives as plain text and may be the app's or somebody else's.
- A prop or a field that holds a text already in the User's language, or a foreign one, is a `string` and is rendered as it is; one typed `AppText` is translated where it is rendered.

Prompts to agents, logs and what is stored or sent to other devices stay English.

## Before a kit change is done

Exercise the affected kit variants and representative consumers. Select renderer checks, themes and window sizes using the closing guidance in `renderer-ui-code`. No tests that pin class names, copy or snapshots.
