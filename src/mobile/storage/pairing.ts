import { sealHubDeviceIdentity, signHubRequestWeb, type HubDeviceIdentity } from "../../shared/hubDeviceClient";
import { isHubPhoneScope } from "../../shared/hubProtocol";
import { LostKeyError } from "../protocol/failures";
import { ALL_STORES, META_KEYS, readMeta, RELAY_STORES, type Database } from "./database";
import type { LocalStore, Pairing } from "./local";

interface Stores {
  database: Database;
  local: LocalStore;
}

/** The server this phone is paired with, if it is. */
export const readPairing = (local: LocalStore): Pairing | undefined => {
  const kept = local.read("pairing") as Partial<Pairing> | null | undefined;
  return kept && typeof kept.hubUrl === "string" && typeof kept.hubId === "string" && typeof kept.deviceId === "string"
    ? { ...kept as Pairing, scope: isHubPhoneScope(kept.scope) ? kept.scope : { scope: "device" } }
    : undefined;
};

/** One server is one id at one address: any server can answer with the id hers publishes. */
export const serverName = ({ hubId, hubUrl }: Pick<Pairing, "hubId" | "hubUrl">): string => `${hubId}@${new URL(hubUrl).origin}`;

export const canSign = (identity: HubDeviceIdentity | undefined): identity is HubDeviceIdentity => Boolean(identity?.privateKey || identity?.privateKeyDerBase64);

/** The key this phone signs with, read once. It is never made again here: a phone without it has to be paired. */
export const signingIdentity = (database: Database): (() => Promise<HubDeviceIdentity>) => {
  let reading: Promise<HubDeviceIdentity> | undefined;
  return () => {
    reading ??= readMeta(database, "hub-identity").then((identity) => {
      if (!canSign(identity)) throw new LostKeyError();
      return identity.privateKeyDerBase64 ? sealInPlace(database, identity) : identity;
    }).catch((error: unknown) => {
      reading = undefined;
      throw error;
    });
    return reading;
  };
};

/**
 * A key kept as text, as phones paired before 2026-10-31 have it, becomes one
 * that no script can read out: the same key, so nothing is paired again. The
 * text comes back when this browser could not keep the key in its new form,
 * and signs in any case.
 */
const sealInPlace = async (database: Database, identity: HubDeviceIdentity): Promise<HubDeviceIdentity> => {
  const put = (next: HubDeviceIdentity): Promise<void> => database.write(["meta"], async (transaction) => {
    const [kept, offered] = [await transaction.get("meta", "hub-identity"), await transaction.get("meta", "hub-identity-pending")];
    // Another tab may have paired meanwhile.
    if (kept && "deviceId" in kept && kept.deviceId === identity.deviceId) transaction.put("meta", { ...next, key: "hub-identity" });
    // The same key again, of the pairing it is held by.
    if (offered && "identity" in offered && offered.identity.deviceId === identity.deviceId) transaction.remove("meta", "hub-identity-pending");
  });
  try {
    await put(await sealHubDeviceIdentity(identity));
    const stored = await readMeta(database, "hub-identity");
    if (!stored) throw new Error("The key is not there any more.");
    await signHubRequestWeb(stored, { method: "GET", pathWithQuery: "/v1/key-check" });
    return stored;
  } catch (error) {
    console.warn("The key of this phone stays in the form it was kept in.", error);
    await put(identity).catch((again: unknown) => console.warn("Nor could it be written back.", again));
    return identity;
  }
};

/**
 * Keeps the key and the pairing, for this page and for the push worker, or
 * leaves all as it was. `anew`: nothing of the server before is left.
 */
export const keepPairing = async ({ database, local }: Stores, { identity, pairing, anew }: { identity: HubDeviceIdentity; pairing: Pairing; anew: boolean }): Promise<void> => {
  const { hubUrl, hubId, deviceId } = pairing;
  const before = readPairing(local);
  try {
    await database.write(anew ? ALL_STORES : ["meta"], (transaction) => {
      if (anew) ALL_STORES.forEach(transaction.clear);
      transaction.put("meta", { ...identity, key: "hub-identity" });
      transaction.put("meta", { hubUrl, hubId, deviceId, key: "hub-pairing" });
      transaction.remove("meta", "hub-identity-pending");
      transaction.remove("meta", "hub-identity-revoked");
      // In here, so that the database keeps nothing of a pairing the page could not keep.
      if (!local.write("pairing", pairing)) throw new Error("This phone's storage is full or blocked.");
    });
  } catch (error) {
    if (before) local.write("pairing", before);
    else local.remove("pairing");
    throw error;
  }
  if (anew) local.clear();
  local.remove("pairedTheOldWay");
};

/** Takes off what is left of a pairing through the relay. A phone that is paired with a server too keeps all of that one. */
export const retireRelay = async ({ database, local }: Stores): Promise<void> => {
  if (local.read("relayPairing") === undefined) return;
  await database.write([...RELAY_STORES, "meta", "outbox"], async (transaction) => {
    RELAY_STORES.forEach(transaction.clear);
    for (const key of await transaction.keys("meta")) if (!(String(key) in META_KEYS)) transaction.remove("meta", key);
    // The type knows only what is written for a server.
    for (const entry of await transaction.all("outbox")) if (!(entry as { hub?: true }).hub) transaction.remove("outbox", entry.eventId);
  });
  if (!readPairing(local)) local.write("pairedTheOldWay", "1");
  // Last: while it is there, the next start does it again.
  local.remove("relayCursor");
  local.remove("relayPairing");
};
