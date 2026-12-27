import assert from "node:assert/strict";
import test from "node:test";
import type { Session } from "electron";
import { BrowserTab } from "./browserTab";
import type { PageHost } from "./tabContents";

test("a link opens in the tab that shows its address, one with a sign-in only where that sign-in was used", () => {
  const nothing = (): void => undefined;
  const tab = (url: string) => new BrowserTab({ id: "1", url, session: () => ({}) as Session, host: {} as PageHost, onChanged: nothing, onNavigated: nothing });
  const plain = "https://example.com/report";
  const [ann, bob] = ["https://ann:one@example.com/report", "https://bob:two@example.com/report"] as const;
  const ofAnn = tab(ann);
  assert.equal(ofAnn.isAt(ann), true);
  assert.equal(ofAnn.isAt(bob), false, "it shows Ann's page");
  assert.equal(ofAnn.isAt(plain), true);
  assert.equal(tab(plain).isAt(ann), false);
  assert.equal(tab(plain).isAt(`${plain}?page=2`), false);
  assert.doesNotMatch(JSON.stringify(ofAnn.state()), /one/);
});
