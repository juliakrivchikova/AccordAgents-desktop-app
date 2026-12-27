import type { BrowserWindow, HandlerDetails, LoadURLOptions, WebContents } from "electron";
import { isBrowserPageUrl, isLocalHost, type BrowserShortcut } from "../../../shared/browser";
import { showNewWindow, showOnCreate } from "../backgroundTestCopy";
import { showPageMenu } from "./pageMenu";

/** What a page asks of the browser around it. */
export interface PageHost {
  window(): BrowserWindow | undefined;
  openTab(url: string, options?: { background?: boolean }): void;
  /** A tab the page itself opens. `request`: what it sends along, a form's fields for one. */
  pageOpensTab(url: string, options: { background: boolean; request: LoadURLOptions }): void;
  closeTab(): void;
  openOutside(url: string): void;
  /** Whether a member acts on the page now. */
  memberActs(): boolean;
  /** Whether the key that comes is a member's. */
  memberTypes(): boolean;
  shortcut(shortcut: BrowserShortcut): void;
}

/** Only pages: a page cannot send its tab to an app's own scheme. */
function keepToPages(contents: WebContents): void {
  const guard = (event: { url: string; isMainFrame: boolean; preventDefault: () => void }): void => {
    if (event.isMainFrame && !isBrowserPageUrl(event.url) && !event.url.startsWith("blob:")) event.preventDefault();
  };
  contents.on("will-frame-navigate", guard);
  contents.on("will-redirect", guard);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // "Leave site?" has no place to be asked in a pane; Electron would keep
  // the page without a word.
  contents.on("will-prevent-unload", (event) => event.preventDefault());
  // A dev server's own certificate is self-signed; any other bad one is refused.
  contents.on("certificate-error", (event, url, _error, _certificate, accept) => {
    if (!isLocalHost(new URL(url).hostname)) return;
    event.preventDefault();
    accept(true);
  });
}

/** What a page's link or form sends to the new tab it opens. */
function requestOf({ referrer, postBody }: HandlerDetails): LoadURLOptions {
  return {
    ...(referrer.url ? { httpReferrer: referrer } : {}),
    ...(postBody ? {
      postData: postBody.data as LoadURLOptions["postData"],
      extraHeaders: `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ""}`
    } : {})
  };
}

/** `window.open` with a size (a sign-in's window) gets a real window, which
 *  the page that opened it can talk to; any other new page is a new tab. */
function openWindows(contents: WebContents, host: PageHost): void {
  contents.setWindowOpenHandler((details) => {
    const { url, disposition } = details;
    if (disposition === "new-window" && (isBrowserPageUrl(url) || url === "")) {
      return { action: "allow", overrideBrowserWindowOptions: { show: showOnCreate(), autoHideMenuBar: true } };
    }
    if (isBrowserPageUrl(url)) host.pageOpensTab(url, { background: disposition === "background-tab", request: requestOf(details) });
    return { action: "deny" };
  });
  contents.on("did-create-window", (window) => {
    showNewWindow(window);
    // It ends with its tab, and with the app's window: left alone, it would
    // keep the Dock icon from bringing that window back.
    const appWindow = host.window();
    const close = (): void => { if (!window.isDestroyed()) window.close(); };
    contents.once("destroyed", close);
    appWindow?.once("closed", close);
    window.once("closed", () => {
      contents.off("destroyed", close);
      appWindow?.off("closed", close);
    });
    keepToPages(window.webContents);
    openWindows(window.webContents, host);
  });
}

function pageShortcuts(contents: WebContents, host: PageHost): void {
  contents.on("before-input-event", (event, input) => {
    const mac = process.platform === "darwin";
    const command = mac ? input.meta && !input.control : input.control && !input.meta;
    // Windows and Linux go back and forward with Alt and an arrow (navigation-shortcut.ts), a Mac with Cmd and a bracket.
    const history = !mac && input.alt && !input.control && !input.meta && !input.shift;
    // A member's keys are for the page: they never close the User's tab.
    if (input.type !== "keyDown" || (input.alt ? !history : !command) || host.memberTypes()) return;
    const actions: Record<string, () => void> = history
      ? { ArrowLeft: () => contents.navigationHistory.goBack(), ArrowRight: () => contents.navigationHistory.goForward() }
      : input.shift
      ? { KeyB: () => host.shortcut("toggle-panel"), KeyS: () => host.shortcut("pick-element"), KeyR: () => contents.reloadIgnoringCache() }
      : {
        KeyL: () => host.shortcut("focus-address"),
        KeyT: () => {
          host.openTab("");
          host.shortcut("focus-address");
        },
        KeyW: () => host.closeTab(),
        KeyR: () => contents.reload(),
        ...(mac ? { BracketLeft: () => contents.navigationHistory.goBack(), BracketRight: () => contents.navigationHistory.goForward() } : {})
      };
    const action = actions[input.code];
    if (!action) return;
    event.preventDefault();
    action();
  });
}

function contextMenu(contents: WebContents, host: PageHost): void {
  contents.on("context-menu", (_event, page) => {
    // A member's right click is for the page: no menu comes up at the User's pointer.
    if (host.memberActs()) return;
    const history = contents.navigationHistory;
    showPageMenu(host.window(), {
      link: page.linkURL, image: page.mediaType === "image", editable: page.isEditable, selection: page.selectionText.trim() !== "",
      canGoBack: history.canGoBack(), canGoForward: history.canGoForward()
    }, {
      openLink: (url) => host.openTab(url, { background: true }),
      openOutside: (url) => host.openOutside(url),
      copyImage: () => contents.copyImageAt(page.x, page.y),
      goBack: () => history.goBack(), goForward: () => history.goForward(), reload: () => contents.reload(),
      inspect: () => contents.inspectElement(page.x, page.y)
    });
  });
}

/** Everything a tab's page may and may not do, set once when it is made. */
export function hostPage(contents: WebContents, host: PageHost): void {
  keepToPages(contents);
  openWindows(contents, host);
  pageShortcuts(contents, host);
  contextMenu(contents, host);
}
