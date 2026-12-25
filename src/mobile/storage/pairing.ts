import type { HubDeviceIdentity } from "../../shared/hubDeviceClient";
import { isHubPhoneScope } from "../../shared/hubProtocol";
import { LostKeyError } from "../protocol/failures";
import { readMeta, type Database } from "./database";
import type { LocalStore, Pairing } from "./local";

/** The server this phone is paired with, if it is. */
export const readPairing = (local: LocalStore): Pairing | undefined => {
  const kept = local.read("pairing") as Partial<Pairing> | null | undefined;
  return kept && typeof kept.hubUrl === "string" && typeof kept.hubId === "string" && typeof kept.deviceId === "string"
    ? { ...kept as Pairing, scope: isHubPhoneScope(kept.scope) ? kept.scope : { scope: "device" } }
    : undefined;
};

/** The key this phone signs with, read once. It is never made again here: a phone without it has to be paired. */
export const signingIdentity = (database: Database): (() => Promise<HubDeviceIdentity>) => {
  let reading: Promise<HubDeviceIdentity> | undefined;
  return () => {
    reading ??= readMeta(database, "hub-identity").then((identity) => {
      if (!identity || !(identity.privateKey || identity.privateKeyDerBase64)) throw new LostKeyError();
      return identity;
    }).catch((error: unknown) => {
      reading = undefined;
      throw error;
    });
    return reading;
  };
};
