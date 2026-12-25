import assert from "node:assert/strict";
import test from "node:test";
import { readInvite, takeInvite } from "./invite";

const APP = "https://mobile.accordagents.com/";
const code = (hub: string, rest = "&t=word&id=hub-1"): string => `${APP}?pair=server#hub=${encodeURIComponent(hub)}${rest}`;
const HERS = { hubUrl: "https://hers.example", hubId: "hub-1", token: "word" };

const LINKS: Array<{ name: string; link: string; invite?: typeof HERS }> = [
  { name: "a code of her computer", link: `  ${code("https://hers.example/")}\n`, invite: HERS },
  { name: "a server on this very machine", link: code("http://localhost:8787"), invite: { ...HERS, hubUrl: "http://localhost:8787" } },
  { name: "a server without encryption", link: code("http://hers.example") },
  { name: "a name that only begins like this machine's", link: code("http://localhost.hers.example") },
  { name: "a script in place of a server", link: code("javascript:alert(1)") },
  { name: "a code without its word", link: code("https://hers.example", "&id=hub-1") },
  { name: "a code that does not name the server", link: code("https://hers.example", "&t=word") },
  { name: "a code of the relay", link: `${APP}?rid=r&route=m&cap=c#k=secret` },
  { name: "words", link: "pair my phone" }
];

for (const { name, link, invite } of LINKS) test(`${name} is ${invite ? "read" : "refused"}`, () => {
  const read = readInvite(link);
  if (invite) assert.deepEqual(read, { ...invite, link });
  else assert.ok("problem" in read);
});

test("the code leaves the address, and what else it says stays", () => {
  const addressAfter = (href: string): { address: string | undefined; invite: unknown } => {
    let address: string | undefined;
    const history = { state: { at: 1 }, replaceState: (_state: unknown, _title: string, next: string) => { address = next; } };
    const invite = takeInvite({ location: { href }, history } as unknown as Window);
    return { address, invite };
  };
  assert.deepEqual(addressAfter(code("https://hers.example")), { address: APP, invite: { ...HERS, link: code("https://hers.example") } });
  assert.deepEqual(addressAfter(`${APP}?rid=r&route=m&cap=c&open=chat-1#k=secret`), { address: `${APP}?open=chat-1`, invite: undefined });
});
