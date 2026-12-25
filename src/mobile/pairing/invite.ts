import { withoutEndSlashes } from "../../shared/hubDeviceClient";
import { isAcceptableHubUrl } from "../../shared/hubProtocol";

/** What a pairing code of the computer says: her server, and a word that lets one phone in. */
export interface Invite {
  hubUrl: string;
  hubId: string;
  token: string;
  /** The link it came in, to try it once more. */
  link: string;
}

/** The code in a link that was opened, pasted or scanned: `…/?pair=server#hub=…&t=…&id=…`. */
export const readInvite = (link: string): Invite | { problem: string } => {
  let hash: string;
  try {
    hash = new URL(link.trim()).hash;
  } catch {
    return { problem: "That link could not be read. Copy it again from the desktop app." };
  }
  const said = new URLSearchParams(hash.slice(1));
  const [hubUrl, token, hubId] = [withoutEndSlashes(said.get("hub") ?? ""), said.get("t"), said.get("id")];
  if (!hubUrl || !token || !hubId || !isAcceptableHubUrl(hubUrl)) return { problem: "That link does not contain pairing details." };
  return { hubUrl, hubId, token, link };
};

/** The links of the relay, which phones were paired with before, carried their secrets in these. */
const SECRETS = [
  "pair", "rid", "rendezvousId", "route", "routingId", "cap", "fingerprint", "relay", "endpoint", "mailbox", "mailboxUrl", "outbox", "outboxUrl",
  "conversationId", "relaySealKey"
];

/** The code this page was opened with. Nothing of it stays in the address, where a screenshot or a shared link would show it. */
export const takeInvite = ({ location, history }: Pick<Window, "location" | "history">): Invite | undefined => {
  const address = new URL(location.href);
  const invite = readInvite(address.href);
  address.hash = "";
  SECRETS.forEach((name) => address.searchParams.delete(name));
  history.replaceState(history.state, "", address.href);
  return "problem" in invite ? undefined : invite;
};
