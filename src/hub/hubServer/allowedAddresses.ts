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

/** Whether a connection's address is in the list (IPv4 ranges). An IPv6
 *  address never is, but for an IPv4 one written the IPv6 way. */
export function addressAllowed(allowed: readonly string[], remote: string | undefined): boolean {
  const address = ipv4Number((remote ?? "").replace(/^::ffff:/i, ""));
  if (address === undefined) return false;
  return allowed.some((range) => {
    const [base, bits] = range.split("/");
    const start = ipv4Number(base);
    const size = Number(bits);
    if (start === undefined) return false;
    const mask = size === 0 ? 0 : (~0 << (32 - size)) >>> 0;
    return ((address & mask) >>> 0) === ((start & mask) >>> 0);
  });
}

function ipv4Number(text: string): number | undefined {
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return undefined;
  return parts.reduce((total, part) => total * 256 + Number(part), 0);
}

/** What anyone may still get on plain HTTP: the certificate check, which
 *  Let's Encrypt makes from addresses it does not publish. The whole path as
 *  sent, a token alone: no dot segment or escape that routes elsewhere. */
export function isCertificateCheck(url: string | undefined): boolean {
  return /^\/\.well-known\/acme-challenge\/[A-Za-z0-9_-]{8,128}$/.test(url ?? "");
}
