import { clipboard, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { browserSite, isBrowserPageUrl, isLocalHost } from "../../../shared/browser";
import { t, type AppText } from "../../../shared/i18n";

type EditItem = "cut" | "copy" | "paste" | "selectAll";

/** What was right-clicked on a page, and what can be done there. */
export interface PageMenuPlace {
  link?: string;
  image: boolean;
  editable: boolean;
  selection: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** The page is on a machine: a local address of it is not this computer's. */
  machine?: boolean;
}

export interface PageMenuActions {
  /** Beside the page, in the background. */
  openLink(url: string): void;
  openOutside(url: string): void;
  copyImage(): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  /** What an edit item does; none: what it does in the app's own pages. */
  edit?(item: EditItem): void;
  /** None for a page on a machine (docs/parity-requirements.md). */
  inspect?(): void;
}

const EDIT_ITEMS: Record<EditItem, { label: AppText; accelerator: string }> = {
  cut: { label: "Cut", accelerator: "CommandOrControl+X" }, copy: { label: "Copy", accelerator: "CommandOrControl+C" },
  paste: { label: "Paste", accelerator: "CommandOrControl+V" }, selectAll: { label: "Select All", accelerator: "CommandOrControl+A" }
};

/** Whether this computer's own browser can open an address of a page. */
export function opensOutside(url: string, onMachine: boolean): boolean {
  return browserSite(url) !== undefined && !(onMachine && isLocalHost(new URL(url).hostname));
}

/** The menu of a right click on a page, at the User's pointer. */
export function showPageMenu(window: BrowserWindow | undefined, place: PageMenuPlace, actions: PageMenuActions): void {
  const { link: url = "", image, editable, selection, canGoBack, canGoForward, machine = false } = place;
  const separator: MenuItemConstructorOptions = { type: "separator" };
  const editItem = (item: EditItem): MenuItemConstructorOptions => {
    const { edit } = actions;
    return edit
      ? { label: t(EDIT_ITEMS[item].label), accelerator: EDIT_ITEMS[item].accelerator, registerAccelerator: false, click: () => edit(item) }
      : { role: item, label: t(EDIT_ITEMS[item].label) };
  };
  const link: MenuItemConstructorOptions[] = isBrowserPageUrl(url) ? [
    { label: t("Open Link in New Tab"), click: () => actions.openLink(url) },
    { label: t("Open Link in Default Browser"), enabled: opensOutside(url, machine), click: () => actions.openOutside(url) },
    { label: t("Copy Link"), click: () => clipboard.writeText(url) },
    separator
  ] : [];
  const edit = editable ? [...(["cut", "copy", "paste", "selectAll"] as const).map(editItem), separator] : selection ? [editItem("copy"), separator] : [];
  const { inspect } = actions;
  const items: MenuItemConstructorOptions[] = [
    ...link,
    ...(image ? [{ label: t("Copy Image"), click: () => actions.copyImage() }, separator] : []),
    ...edit,
    ...(link.length || edit.length ? [] : [
      { label: t("Back"), enabled: canGoBack, click: () => actions.goBack() },
      { label: t("Forward"), enabled: canGoForward, click: () => actions.goForward() },
      { label: t("Reload"), click: () => actions.reload() },
      separator
    ]),
    ...(inspect ? [{ label: t("Inspect Element"), click: () => inspect() }] : [])
  ];
  // Electron leaves out a separator at either end.
  Menu.buildFromTemplate(items).popup(window ? { window } : {});
}
