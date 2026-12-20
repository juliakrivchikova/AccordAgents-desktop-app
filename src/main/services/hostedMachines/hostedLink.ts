import {
  HUB_MACHINE_JOIN_PATH, isMachineJoinPackage, parseMachineServerLink,
  type HubMachineClaimState, type HubMachineJoinCheckResponse, type MachineJoinPackage
} from "../../../shared/machineJoin";
import { openChannelPayload } from "../machineChannelSealing";
import { machineJoinKeys } from "../machineJoinCrypto";

/**
 * A Server link pasted on this Mac (mockup A3), checked with the server it
 * names before a machine is created with it: whose server it is and how long
 * the link still works. Checking spends nothing. The link stays in this
 * process's memory only, never in a file, a log or Lima's settings.
 */
export interface CheckedServerLink {
  link: string;
  hubUrl: string;
  token: string;
  package: MachineJoinPackage;
  state: "open" | HubMachineClaimState;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean; status: number; json(): Promise<unknown>;
}>;

export async function checkServerLink(text: string, fetchImpl: Fetch = fetch as unknown as Fetch): Promise<CheckedServerLink> {
  const parsed = parseMachineServerLink(text);
  if (!parsed) throw new Error("This is not a Server link. Its owner gets one in AccordAgents: Machines → Add machine → Remote VM.");
  const keys = machineJoinKeys(parsed.secret);
  let response: Awaited<ReturnType<Fetch>>;
  try {
    response = await fetchImpl(`${parsed.hubUrl}${HUB_MACHINE_JOIN_PATH}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: keys.token }),
      signal: AbortSignal.timeout(20_000)
    });
  } catch {
    throw new Error("The link's server does not answer. Check this Mac's internet connection, or ask the link's owner whether the server runs.");
  }
  if (response.status === 404 || response.status === 410) throw new Error("This link has expired or was used. Ask its owner for a new one.");
  if (!response.ok) {
    const detail = await response.json().catch(() => ({})) as { error?: unknown };
    throw new Error(typeof detail.error === "string" ? detail.error : `The link's server answered ${response.status}.`);
  }
  const checked = await response.json() as HubMachineJoinCheckResponse;
  let opened: unknown;
  try { opened = await openChannelPayload(checked.sealedPackage, keys.sealKey); } catch { opened = undefined; }
  if (!isMachineJoinPackage(opened) || opened.inviteId !== checked.invite?.inviteId) {
    throw new Error("This link does not match what its server holds. Ask its owner for a new one.");
  }
  return { link: text.trim(), hubUrl: parsed.hubUrl, token: keys.token, package: opened, state: checked.state };
}

/** The owner as "Lena’s server" says it: the first word of the name. */
export function serverOwnerName(pkg: MachineJoinPackage): string {
  return pkg.ownerName.trim().split(/\s+/)[0] || "Its owner";
}
