import assert from "node:assert/strict";
import test from "node:test";
import { ServerAddressCheck } from "./serverAddressCheck";

const OFFICE = "198.51.100.0/24";
const HOTEL = "203.0.113.42";

/** A check against a server whose list, answer and network the case changes. */
function stand(start: { list?: string[]; answers?: boolean; address?: string | Error }) {
  const at = { list: start.list, answers: start.answers ?? false, address: start.address as string | undefined | Error };
  const said: (string | undefined)[] = [];
  let lookups = 0;
  const check: ServerAddressCheck = new ServerAddressCheck({
    server: async () => ({ url: "https://server.test", allowedAddresses: at.list }),
    addressSeenBy: async () => { lookups += 1; if (at.address instanceof Error) throw at.address; return at.address; },
    onChanged: () => said.push(check.refusedAddress()),
    log: () => undefined,
    fetchImpl: (async () => { if (!at.answers) throw new Error("no answer"); return new Response("{}", { status: 503 }); }) as typeof fetch,
    everyMs: 5
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
  return { at, said, check, settle, lookups: () => lookups };
}

test("a network outside the list is named, and the notice goes once the server answers", async () => {
  const s = stand({ list: [OFFICE], address: HOTEL });
  s.check.start();
  await s.settle();
  assert.equal(s.check.refusedAddress(), HOTEL);
  s.at.answers = true;
  await s.settle();
  assert.equal(s.check.refusedAddress(), undefined);
  assert.deepEqual(s.said, [HOTEL, undefined], "told once per change, not on every check");
});

test("an outage that is not about the address is never called one", async () => {
  const listed = stand({ list: [OFFICE], address: "198.51.100.7" });
  const offline = stand({ list: [OFFICE], address: new Error("offline") });
  // A VPN that carries only the server's traffic: what the server sees is not known.
  const otherWay = stand({ list: [OFFICE] });
  const open = stand({ address: HOTEL });
  const answering = stand({ list: [OFFICE], address: HOTEL, answers: true });
  for (const s of [listed, offline, otherWay, open, answering]) { s.check.start(); await s.settle(); assert.deepEqual(s.said, []); }
  assert.equal(open.lookups() + answering.lookups(), 0, "the address is asked only when a server with a list is silent");
});

test("a refusal stands while the address cannot be asked, and only an answer ends it", async () => {
  const s = stand({ list: [OFFICE], address: HOTEL });
  s.check.start();
  await s.settle();
  s.at.address = new Error("offline");
  await s.settle();
  assert.equal(s.check.refusedAddress(), HOTEL);
  assert.deepEqual(s.said, [HOTEL], "no flicker");
});

test("a check begun before the server changed does not land after it", async () => {
  let answerOld: (address: string) => void = () => undefined;
  let list = [OFFICE];
  const check = new ServerAddressCheck({
    server: async () => ({ url: "https://server.test", allowedAddresses: list }),
    addressSeenBy: () => list[0] === OFFICE ? new Promise((resolve) => { answerOld = resolve; }) : Promise.resolve(HOTEL),
    onChanged: () => undefined,
    log: () => undefined,
    fetchImpl: (async () => { throw new Error("no answer"); }) as typeof fetch
  });
  const turn = () => new Promise((resolve) => setTimeout(resolve, 10));
  check.start();
  await turn();
  list = [`${HOTEL}/32`];
  check.start();
  await turn();
  answerOld(HOTEL);
  await turn();
  assert.equal(check.refusedAddress(), undefined);
});
