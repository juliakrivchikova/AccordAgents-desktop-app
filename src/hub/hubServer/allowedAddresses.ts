import { existsSync, readFileSync } from "node:fs";
import { isAllowedAddressList } from "../../shared/hubSetup";

/**
 * The only addresses the server answers, beside AWS's firewall that the
 * setup command set to the same list (a second layer: a firewall rule
 * changed by hand, or IPv6, still reaches nothing here). Read once at start;
 * setup writes the file and restarts the service.
 *
 * No file: any address. A file that cannot be read: no address, so a
 * damaged list never opens the server (setup writes it again).
 */
export function readAllowedAddresses(file: string | undefined, log: (event: string, payload: Record<string, unknown>) => void): readonly string[] | undefined {
  if (!file || !existsSync(file)) return undefined;
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as { addresses?: unknown };
    if (isAllowedAddressList(value.addresses)) return value.addresses;
  } catch {
    // Read as unreadable below.
  }
  log("hub.allowed-addresses.unreadable", {});
  return [];
}

/** What anyone may still get on plain HTTP: the certificate check, which
 *  Let's Encrypt makes from addresses it does not publish. The whole path as
 *  sent, a token alone: no dot segment or escape that routes elsewhere. */
export function isCertificateCheck(url: string | undefined): boolean {
  return /^\/\.well-known\/acme-challenge\/[A-Za-z0-9_-]{8,128}$/.test(url ?? "");
}
