import type { PagePoint } from "../../../shared/pageView";
import type { Send } from "./pageGuard";

const COPY = 1;
/** Files let go on a page are heard at once, or went elsewhere. */
const DROP_WAIT_MS = 1_000;
/** What a page sees of the User's files before she lets them go: that there is one. */
export const FILES_TO_COME = ["/file"];
/** Chromium's own cancel does not tell the page that they left. */
export const OUTSIDE: PagePoint = { x: -1, y: -1 };

/** Files of this machine over a page (`dragEnter`, `dragOver`), or let go there (`drop`). */
export function dragFiles(send: Send, type: string, at: PagePoint, files: string[], text?: string): Promise<unknown> {
  const items = text ? [{ mimeType: "text/plain", data: text }] : [];
  return send("Input.dispatchDragEvent", { type, ...at, data: { items, files, dragOperationsMask: COPY } });
}

/** Files of this machine pasted into a field; true: the page left the rest to
 *  the browser. Chrome's clipboard takes none from outside: they are let go on
 *  the field, and the guard there makes a paste of it (GUARD in pageGuard.ts).
 *  Only so does the page get all that is in a folder. */
export async function pasteFiles(send: Send, field: string, files: string[], text?: string): Promise<boolean> {
  const call = async (body: string, objectId: string, args: object[] = [], returnByValue = true): Promise<any> =>
    (await send("Runtime.callFunctionOn", { functionDeclaration: `function (given, text) { ${body} }`, objectId, arguments: args, returnByValue, awaitPromise: true, userGesture: true })).result;
  try {
    const { objectId: paste } = await call("return { paste: accordagentsPaste.next(this) };", field, [], false);
    // A field that is out of sight, or under something, gets them by the page around it.
    const around = async (): Promise<PagePoint | undefined> => {
      const { value: place } = await call("return this.paste.openPlace;", paste);
      const { objectId } = await call("return this.paste.outer.document.documentElement;", paste, [], false);
      const corner = await quadOf(send, objectId);
      return place && corner && { x: corner[0]! + place.x, y: corner[1]! + place.y };
    };
    for (const placeOf of [() => middleOf(send, field), around]) {
      const at = await placeOf();
      if (!at) continue;
      await call("this.paste.came = false;", paste);
      await dragFiles(send, "dragEnter", at, FILES_TO_COME);
      if ((await call("return this.paste.came;", paste)).value) {
        await dragFiles(send, "dragOver", at, files, text);
        await dragFiles(send, "drop", at, files, text);
        // A page that has them may be gone at once; one that moved the field meanwhile has none.
        const left = await call(`return Promise.race([this.paste.promise, new Promise((end) => setTimeout(end, ${DROP_WAIT_MS}))]);`, paste).then(({ value }) => value as boolean | undefined, () => false);
        if (left !== undefined) return left;
      }
      await dragFiles(send, "dragOver", OUTSIDE, FILES_TO_COME);
    }
  } finally {
    await call("accordagentsPaste.next();", field).catch(() => undefined);
  }
  // Out of reach in another site's frame: the page gets the files, but of a folder only its name.
  const { objectId } = await call(`return Object.assign(document.createElement("input"), { type: "file", multiple: true });`, field, [], false);
  await send("DOM.setFileInputFiles", { files, objectId });
  return (await call("return accordagentsPaste.files(this, given, text);", field, [{ objectId }, { value: text }])).value;
}

async function quadOf(send: Send, objectId: string): Promise<number[] | undefined> {
  const { quads } = await send("DOM.getContentQuads", { objectId }).catch(() => ({ quads: [] })) as { quads: number[][] };
  return quads[0];
}

/** Of what is seen of it. */
async function middleOf(send: Send, objectId: string): Promise<PagePoint | undefined> {
  const quad = await quadOf(send, objectId);
  if (!quad) return undefined;
  const { cssLayoutViewport: { clientWidth, clientHeight } } = await send("Page.getLayoutMetrics");
  const middle = (places: number[], end: number): number => {
    const from = Math.max(0, Math.min(...places));
    const to = Math.min(end, Math.max(...places));
    return from <= to ? (from + to) / 2 : NaN;
  };
  const at = { x: middle(quad.filter((_, index) => index % 2 === 0), clientWidth), y: middle(quad.filter((_, index) => index % 2 === 1), clientHeight) };
  return Number.isNaN(at.x + at.y) ? undefined : at;
}
