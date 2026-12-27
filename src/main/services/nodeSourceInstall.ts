/** The Node the User's server and her machines run. */
export const NODE_MAJOR = 22;
export const MIN_NODE_MAJOR = 20;

/** Installs Node from NodeSource's signed apt repository (not a script piped
 *  to a shell) when there is none or an old one. The caller sets `$APT`. */
export function nodeSourceInstallLines(): string[] {
  return [
    "NODE_HAVE=$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\\1/' || true)",
    `if [ -z "$NODE_HAVE" ] || [ "$NODE_HAVE" -lt ${MIN_NODE_MAJOR} ]; then`,
    "  install -d -m 755 /etc/apt/keyrings",
    "  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg",
    `  echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main' > /etc/apt/sources.list.d/nodesource.list`,
    "  $APT update >/dev/null && $APT install nodejs >/dev/null",
    "fi"
  ];
}
