# Project files: a project's folder from the sidebar, and its tree in the side panel (mockups v1)

Static HTML on the app's dark tokens and Phosphor icons; `python3 -I build.py` writes the HTML,
`python3 -I build.py --png` also writes `png/NN-*.png` (headless Chrome, 1440x900 @2x, not kept in the
repository). Not app code. Built against `beta` at `01d8872d`.

## What the User asked (2026-12-08)

> On right-click on a project in the left sidebar there should be a way to open the folder (like opening
> files: "open with what"), including in the right sidebar, and there it should look like a folder tree with
> files, as in any IDE like Cursor or WebStorm. Make mockups, describe all screens and states, how it works
> and looks, and don't forget performance optimization.

## What the IDEs do (their docs, read 2026-12-08)

- **VS Code** ([user interface](https://code.visualstudio.com/docs/getstarted/userinterface),
  [settings](https://code.visualstudio.com/docs/getstarted/settings)): folder context menu has Reveal in
  Finder and Open in Integrated Terminal. A single click opens a file in a preview tab, a double click keeps
  it. `.git` is hidden by default (`files.exclude`); `explorer.excludeGitIgnore` can hide ignored files.
  Find in the Explorer is Option+Cmd+F with a highlight or filter mode; folders with matches get a badge.
  File nesting groups derived files. The whole folder is watched recursively by the Parcel watcher
  (FSEvents, ReadDirectoryChangesW, inotify); on Linux the inotify limit is the known failure and
  `node_modules` is excluded by default
  ([file watcher issues](https://github.com/microsoft/vscode/wiki/File-Watcher-Issues),
  [Linux setup](https://code.visualstudio.com/docs/setup/linux)). Git status colors of the tree: not
  confirmed from the pages read.
- **Cursor**: its docs redirect elsewhere now; not confirmed. It is a VS Code fork, so its Explorer is
  expected to be VS Code's.
- **WebStorm** ([Project tool window](https://www.jetbrains.com/help/webstorm/project-tool-window.html),
  [speed search](https://www.jetbrains.com/help/webstorm/speed-search-in-the-tool-windows.html)): context
  menu Open in (Finder, Associated Application, Terminal), Copy Path/Reference (absolute, file name, from
  content root, from repository root...). VCS colors on names: modified blue, added green, unversioned
  red-brown, ignored olive; folders with changes can be highlighted (opt-in). Options: open files with a
  single click, Always Select Opened File, Folders Always on Top. Speed search starts on typing and "works
  only for expanded nodes".

What this design takes: the context menus and Copy path of both; names colored by git status (VS Code's
letters, WebStorm's colors); a filter over the whole project (VS Code), not only expanded folders
(WebStorm); typing jumps to a name (both). What it leaves for later: creating, renaming, deleting and
dragging files in the tree, preview tabs, file nesting.

## What the app already has (and this builds on)

- The file **Open in…** menu (`files/file-open-menu.tsx`): side panel, installed editors, default app,
  Reveal in Finder. The project menu is the same list for a folder.
- **Default file open destination** (Settings, General): "where files open when you click them in chat or
  the side panel". A click in the tree follows it, as a file link does.
- The side panel's file view (`PanelFrame`, `FilePanel`) with its back arrow (**Back to thread**, **Back to
  side panel**): a file opened from the tree is that same view.
- The terminal panel, a shell on this computer in the open chat's project folder (a standing decision in
  `docs/parity-requirements.md`).
- The repository file index the @ search uses (`GitService.listRepoFiles`: `git ls-files`, cached until
  the index changes) and the single-file watcher of the file panel (`filePreview.ts`, `fs.watch` on the
  file's folder, 200 ms debounce).
- Naming: the sessions view's side panel already has a **Files** section (the chat's attachments), so the
  tree is called **Project files** everywhere.

## Screens

1. `01-project-menu`: right click on a project row (or its hover **…**). A flat menu, the same order as a
   file's Open in…: **Open in side panel** (⇧⌘E), each installed editor, **Open in Terminal**, **Open in
   Finder**, then **Copy path**, then **New chat**. The "No project" group has no menu.
2. `02-files-panel`: the tree in the side panel, opened from the menu or the top bar's **Project files**
   button (next to Terminal, pressed while the tree is shown). Header: project name; Filter, Collapse all,
   Open in…, Close. Under it the path with Copy and the git branch.
3. `03-tree-row-menu`: one context menu for every row. A file: Open in side panel, the editors, Open with
   default app, Reveal in Finder, Copy path, Copy relative path, **Add to chat**. A folder: the editors,
   Open in Terminal, Reveal in Finder, Copy path, Copy relative path.
4. `04a`, `04b`, `04c`: what a click on a file does (point 3 of the brief), three variants, below.
5. `05-filter`: the filter over the whole project, results as a tree with the match highlighted.
6. `06-tree-states`: root loading, slow folder, empty folder, a folder it cannot read, a 42,418-file folder,
   links, filter with no results, a binary file, files changing on disk.
7. `07-project-states`: project folder missing (panel and sidebar menu), chat without a project, the open
   file deleted, the hover **…** on a project row, Add to chat in the composer.
8. `08-cloud-member`: a chat with a member on a cloud machine: v1 and the proposal that needs the User.

## How it works

### Entry points

- **Sidebar project row**: right click, or **…** shown on hover before the row's New chat **+** (the same
  menu; hover-only like the **+**). Items:
  - **Open in side panel** (⇧⌘E): shows the project's tree. If the open chat is in this project, the
    panel opens in it. If another project's chat is open, the project's most recent chat opens first and
    the tree opens there (see "Which project the panel shows").
  - **Open in <editor>**: every installed editor from the file menu's list, given the folder (Cursor, VS
    Code, WebStorm, Zed... open a folder as a project).
  - **Open in Terminal**: a new tab of the app's terminal panel in that folder (the same rule as the side
    panel: the project's chat opens first when needed).
  - **Open in Finder** (Show in File Explorer on Windows): opens the folder itself.
  - **Copy path**, **New chat** (the same as the row's **+**).
- **Top bar**: a **Project files** button (folder icon, ⇧⌘E) next to Terminal, pressed while the tree is
  shown; disabled with the reason in its tooltip in a chat without a project. Works in the classic and the
  sessions view.
- **From a file**: **Show in project files** at the end of the path bar's folder list (variant C) opens the
  tree with that file selected and its folders open.

### The panel

- A new kind in the chat's right-hand slot (`{ kind: "project" }` next to `file`, `artifacts`...), so it
  replaces whatever the slot shows and is remembered per chat like the others. Same width as the file panel
  (shared, 460 by default, resizable).
- Header row: the project folder's name; **Filter** (⌥⌘F, VS Code's Explorer find), **Collapse all**,
  **Open in…** (the project menu's items for the root), **Close**.
- Subtitle row: the path from the home folder with **Copy**, and the current branch on the right
  (nothing for a folder that is not a git repository).

### Rows

- 24 px, indent 12 px per level, thin indent guides, chevron, file-type icon (Phosphor: FileTs, FileTsx,
  FileMd, FileCss, FileJs, FileCode, FileImage...; FolderSimple for folders), name. Monochrome icons: color
  is kept for status.
- Order: folders first, then files, each in natural order (`file2` before `file10`), case-insensitive.
- Shown: everything on disk, dot files included. Hidden: `.git` only (as VS Code).
- **Ignored by git**: dimmed (dist, node_modules, .env.local); everything under an ignored folder is dimmed
  without asking git again.
- **Git status (v1)**: a modified file's name and a small **M** in the warning color, a new (untracked) one
  with **U** in the success color; a collapsed folder that contains changes gets a small dot of that color.
  Deleted files are not on disk, so not in the tree (they are in the reply's changes card).
- Hover: the soft row tint. Selected (the file shown, or the row clicked): the selection tint. Keyboard
  focus: a 1 px focus ring. A row whose context menu is open keeps a quiet outline.
- **Links**: the target in quiet text at the row's end; a link to a folder expands like a folder; a link
  that points to a folder above itself (or to itself) never expands, so there are no loops; a broken link
  is dimmed with "Target not found".

### Click and open

- Folder: click toggles. File: click opens it the way **Default file open destination** says (side panel by
  default), through the same path as a file link in a reply: "Ask every time" shows the chooser, and a link
  that leads out of the project asks first, showing where it leads. The panel destination is the tree's own
  file view. The row menu always offers every target, the same items as a file's **Open in…**.
- In the panel the file is today's file view: View / Edit / Changes modes as its kind has them, save state,
  conflicts, read-only reasons, Open in….

**Point 3, three variants:**

- **A** (`04a`): the file replaces the tree; the header's back arrow (**Back to project files**) returns the
  tree with its open folders, selection and scroll. The existing pattern of Back to thread. Weak spot: the
  file has no context, and a sibling needs Back plus a click.
- **B** (`04b`): tree and file side by side in one panel, as in an IDE. Needs about 800 px; on a 1440 px
  screen the chat gets about 390 px, under its own 400 px minimum (`CHAT_MAIN_MIN_WIDTH`). Only for big
  screens or a panel dragged wide.
- **C** (`04c`, recommended): A, plus the path line under the title becomes a path bar from the project
  root (VS Code's breadcrumbs): each segment opens its folder's list with the current file marked, the
  status letters shown, and **Show in project files** at the end. A sibling is one click away, the
  location is always visible, and the panel keeps its height (the path already had its own line). The
  file's name and the folders nearest to it keep their whole names; when the panel is too narrow, the first
  folders fold into one **…** whose list shows each of them in the tree. B can be
  added later as an automatic layout once the panel is wider than about 820 px, if the User wants it.

### Context menus

One `ContextMenu` for the whole tree with event delegation, as the sidebar's chat menu
(`sidebar-session-context-menu.tsx`): rows carry `data-path` and `data-kind`, the menu reads the target on
open. Copy relative path is from the project root. **Add to chat** inserts the file into the composer as
the same @ mention the @ search inserts (`RepoFileMention`), at the caret, and focuses the composer
with the caret right after the mention; with no caret yet (the composer not focused since the chat was
shown) it goes at the end of the draft (the User, 2026-12-09). Nothing is sent. Folders get no Add to chat in v1: mentions take files only.

### Keyboard and accessibility

- `role="tree"` on the list, `treeitem` rows with `aria-level`, `aria-expanded` (folders), `aria-selected`,
  `aria-setsize` and `aria-posinset` (the list is virtual, so these come from the data, not the DOM).
- Roving focus: one row is tabbable; Tab leaves the tree. Up / Down move, Home / End jump, Page Up / Down
  by a screen. Right opens a folder, or moves into it when open; Left closes it, or moves to the parent.
  Enter opens a file (as a click), Space too. Shift+F10 or the context-menu key opens the row menu.
  ⌥⌘F opens the filter, Esc in it clears and returns focus to the row it left.
- Type-ahead: typing letters within 600 ms jumps to the next visible row whose name starts with them (no
  visible box; WebStorm's speed search box is replaced by the real filter).
- The focused row is scrolled into view; a status letter has a label ("Modified", "Untracked").

### Which project the panel shows (point 6)

The tree always shows **the open chat's project**, as an IDE window always shows its own folder. Every
action in the panel (open a file, edit it, Add to chat, Open in Terminal) then has one meaning: the file
is inside this chat's workspace, editable, mentionable. Opening the tree of project B while a chat of
project A is open would make files of B "outside the workspace" for that chat (read-only in the panel,
consent for links, no mentions), a second set of rules for the same screen.

So **Open in side panel** (and Open in Terminal) on another project's row first opens that project's most
recent chat, then the tree. The expanded folders and scroll belong to the project, not the chat: every
chat of the project gets the same tree as it was left.

### States (screens 06, 07)

- **Root loading**: header and path at once; the body stays empty for 400 ms (the kit's
  `LOADING_DELAY_MS`), then `LoadingBar` along its top. No placeholder rows, no "Loading" text (the kit's
  layout rules; a skeleton would flash for a read that takes 1 ms).
- **Slow folder** (a network drive, a cold disk): the chevron turns at once; after 400 ms the kit's 12 px
  `Spinner` at the row's end; children replace it.
- **Empty folder**: one quiet line "Empty" at the children's level.
- **Folder it cannot read**: lock folder icon and "Cannot open: permission denied" inline; nothing else
  is affected.
- **Huge folder**: up to 10,000 entries come at once; a bigger folder comes 10,000 at a time with a row
  "Show the next 10,000 (N left)". The filter covers all of them.
- **Files added, removed, renamed on disk**: rows appear and leave in sorted order, no animation; the
  first visible row stays put (scroll anchored to its path), so nothing moves under the pointer. A renamed
  folder that was open closes (its new name is a new folder).
- **The open file deleted**: the file view's own notice, unsaved text kept with Copy text (unchanged); its
  row leaves the tree; Back still works.
- **Binary or unknown file**: the file view's own "cannot be shown here" with Open with default app.
- **Filter with no results**: one line in the tree area, plus the reminder that ignored files are not
  searched.
- **Project folder missing or moved**: the panel says "Folder not found" with the path, the likely reasons
  and **Try again**. In the sidebar menu a top line says "Folder not found on this computer"; editors,
  Terminal and Finder are disabled, Copy path and New chat stay.
- **Chat without a project**: the top bar button is disabled with "This chat has no project folder"; the
  "No project" group has no folder menu.

### A member on a cloud machine (parity)

The tree is not a member: it shows a folder, and which folder is the question. v1 shows the project folder
**on this computer** in every chat, as the terminal panel does (the User's decision of 2026-10-30), with one
quiet line in a chat with cloud members: "Files on this computer. @builder works in its copy on aws-dev;
its changes reach you as a pull request." That matches the approved exception (cloud code arrives as a pull
request) and invents no new one.

Proposed, **only the User can decide**: a **This computer / <machine>** switch in the panel that reads the
member's copy on its machine, each folder read being one request through the User's server to that machine
(never SSH, never a direct path), and whether files opened from there are editable (as a local member's) or
read-only (as its changed files open today). It would also close the two open defects in
`docs/parity-requirements.md` about cloud members' file links and changed files. Not designed further until
she decides.

## Performance plan

### Measured on this Mac (2026-12-08, this repository and the work `frontend` repository)

| What | Result |
|---|---|
| `readdir` with types, project root (44 entries) | 0.29 ms cold, 0.21 ms warm, 940 bytes as `[name, kind]` |
| `readdir`, `node_modules` (665 entries) | 2.5 ms cold, 0.44 ms warm, 13 KB |
| `readdir` + natural sort + clone, a synthetic 10,000-entry folder | 5-8 ms + 8 ms + 1-3 ms, 209 KB |
| `stat` of 67 links in `node_modules/.bin`, one by one | 26 ms (so links are resolved in parallel, and only links) |
| Files under `node_modules` | 60,790 (never walked) |
| `git status --porcelain=v2 -z --untracked-files=normal` | 26 ms here, 60 ms on `frontend` (3,517 files) |
| the same with `--ignored=traditional` | 283 ms warm, 871 ms cold here (it walks ignored worktrees) |
| `git check-ignore -z --stdin`, root entries / 665 `node_modules` entries | 17 ms / 36 ms |
| `git ls-files --cached --others --exclude-standard` | 23 ms, 2,638 paths, 118 KB here; 100 ms on `frontend` |
| Filter match over 100,000 paths (substring, then subsequence) | 18-23 ms per query, top 500 = 28 KB |

### Design

- **Lazy, per folder, never recursive.** Main reads one folder when it is expanded:
  `readdir(withFileTypes)`, `stat` only for links (in parallel), natural sort with one cached
  `Intl.Collator`. Payload: `[name, kind, flags]` tuples (about 21 bytes an entry). Folders over 10,000
  entries come in pages of 10,000; main keeps the sorted listing until the folder is collapsed.
- **IPC** (one owner service in main, `ProjectTreeService`, ref-counted per window like `filePreview.ts`):
  `projectTree:list { conversationId, dir, page }`, `projectTree:watch / unwatch { dir }`, push
  `projectTree:changed { dir, added, removed }` (batched), `projectTree:git` (status map and branch),
  `projectTree:ignored { dir, names }`, `projectTree:filter { query, limit: 500 }`. Paths are relative to
  the chat's project and resolved by main inside it (the same containment as the file panel). The
  shared types, preload and handlers change together (`src/shared/types/appBridge.ts`).
- **Normalized renderer store**: `dirs: Map<path, { entries, page, error }>`, `expanded: Set<path>`,
  `status: Map<path, letter>`, `ignored: Set<path>`; the visible rows are a pure flatten of those, recomputed
  only when one of them changes (a few thousand rows: about 1 ms). The list is virtual
  (`@tanstack/react-virtual`, fixed 24 px rows, overscan 10), so about 40 row elements exist whatever the
  tree size. Rows are memoized by path; selection and focus are read per row through a selector, so moving
  the focus re-renders two rows, and expanding a folder re-renders only the rows that come into view.
- **Watching: one non-recursive `fs.watch` per expanded folder**, ref-counted, closed on collapse and when
  the panel closes or the chat changes project; 150 ms debounce per folder; the folder is re-read and
  diffed by name, and only the difference is sent. Why not one recursive watcher on the root: the
  number of watches is bounded by what the User opened (usually tens), while a recursive root watcher
  would deliver every event of `node_modules`, `dist` and `.git` to JavaScript (an `npm install` writes
  60,790 files here) only to drop them; on Linux a recursive watch is one inotify watch per subfolder of the
  whole tree, the limit VS Code users hit. (Whether macOS folds many directory watches into one FSEvents
  stream was not measured; the plan does not depend on it.) Per
  folder works the same on macOS, Windows and Linux. Above 256 expanded folders, those far out of view are
  unwatched and re-read when they scroll back. Visible folders are also re-read when the window regains
  focus (cheap insurance against dropped events).
- **Git, never before the first paint**: after the root shows, one `git --no-optional-locks status
  --porcelain=v2 -z --untracked-files=normal` (26-60 ms measured; `--no-optional-locks` so it never takes
  the index lock members' git needs), repeated 1 s after the last change event or `.git/index` change, one at
  a time. Ignored marks from `git check-ignore -z --stdin` per expanded folder's names (17-36 ms), skipped
  under an ignored folder; not `status --ignored`, which costs 10-30 times more here. A folder that is not a
  repository has no status, no dimming and no branch.
- **Filter backed by the existing index**: the same `git ls-files` list the @ search uses (cached until
  the index changes), matched in a worker thread so main stays free (18-23 ms per keystroke on 100,000
  paths, keystrokes debounced 60 ms), top 500 sent with their match ranges. Ignored files are not searched
  (as VS Code's default search). A folder that is not a repository gets a bounded walk (skipping
  `node_modules`, `.git`, `dist`), capped at 50,000 files and kept fresh by the same watchers.
- **Persisted per project** (real path; localStorage, the 50 projects used last): expanded folders (up to
  200), the first visible row and its offset, the selected path. Restored lazily: the root, then the
  expanded folders whose parents exist, in parallel; folders that no longer exist are dropped silently.
- **Memory released**: closing the panel, or switching to a chat of another project, drops every folder
  listing and watcher of the tree; main keeps only the file index it already shares with the @ search.

### Targets and how to measure them

| What | Target | How |
|---|---|---|
| Click to the root's rows (warm) | 50 ms p95 | `performance.mark` from the click to the first commit with rows, 20 opens in a QA instance |
| Root on a cold disk | 150 ms; the loading line only past 400 ms | the same, on a folder not read since the Mac started |
| Expand a folder up to 2,000 entries | 30 ms to rows | marks around expand, on `node_modules` |
| Expand a 10,000-entry folder | 100 ms | a generated fixture folder |
| Git marks on screen | 300 ms after the root | mark when the status map lands |
| Filter, keystroke to results (100,000 files, index warm) | 50 ms; first query 1 s with the loading line | a generated 100,000-file fixture repository |
| Scrolling a 10,000-row tree | 60 fps, at most 60 row elements in the DOM | CDP Performance trace and DOM node count |
| A change on disk to the row | 300 ms | touch a file, mark the event and the commit |
| After closing the panel | 0 watchers, no listings kept | watcher count in the debug log |

A small script would generate the fixtures (a 100,000-file repository with a `node_modules`-like folder and a
10,000-entry folder) and drive the measurements over CDP in a background QA instance.

### What changes in existing code (for the estimate, not a plan)

- `LocalFileOpenerService` and `WorkspaceFileResolver` refuse directories today ("That path is a
  directory, not a file"): opening a folder in an editor, Finder or Terminal needs a folder path through
  the same containment check. The editors' launch arguments already take a plain path.
- `CreateTerminalRequest` has only the project folder: Open in Terminal on a subfolder needs a working
  folder inside it.
- The kit's `context-menu.tsx` has no shortcut slot: the shadcn `ContextMenuShortcut` for "⇧⌘E".

## Decided by the User (2026-12-08)

1. **Point 3: variant C.** A file opens in the panel in place of the tree, with the path bar; Back returns
   the tree as it was. B (side by side) is not built.
2. **Point 6: the tree always shows the open chat's project.** Open in side panel on another project's row
   opens that project's most recent chat first, then its tree.
3. **Cloud: v1 shows the project folder on this computer** in every chat, as the terminal panel does, with
   the quiet line about cloud members' copies. No machine switch in v1.
4. **Git status (M, U, folder dots) and dimming of ignored files are in v1.**

## Defaults taken (not asked; change on the User's word)

- A click on a file follows **Default file open destination**, as file links do (side panel unless she set
  an editor).
- The name **Project files** (the side panel's **Files** section already means attachments) and the
  shortcuts ⇧⌘E (tree) and ⌥⌘F (filter), both VS Code's.
- Left for later: create, rename, delete and drag files in the tree; Changes against git for a modified
  file opened from the tree; Add to chat for folders; compact folder chains outside the filter; file
  nesting; a machine switch for cloud members.
