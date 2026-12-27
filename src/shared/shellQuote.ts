/** One word for a POSIX shell, whatever it holds. Its own module so that
 *  small bundles (a fresh machine's loader) need not pull in what quotes it. */
export function shellQuotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
