/**
 * What Playwright's WebKit for Linux gets wrong by itself, as no iPhone does:
 * its network library (libsoup) and its cryptography are not Apple's.
 */

/** About one Ed25519 key in a hundred is not made there: it is asked for again. For a Playwright context, before its first page. */
export const makesEveryKey = (context) => context.addInitScript(() => {
  if (!globalThis.SubtleCrypto) return;
  const make = SubtleCrypto.prototype.generateKey;
  SubtleCrypto.prototype.generateKey = function (...asked) {
    return make.apply(this, asked).catch(() => make.apply(this, asked));
  };
});

/**
 * After dropped connections the process that holds the connections and the
 * storage falls now and then, with what the page was doing. `watch` a page
 * from its start; `broke` tells whether that happened to any of them.
 */
export function engineWatch() {
  const FELL = /WebKit encountered an internal error|An internal error was encountered in the Indexed Database server/;
  let hasFallen = false;
  const hear = (said) => { hasFallen ||= FELL.test(said); };
  return {
    watch(page) {
      page.on("requestfailed", (request) => hear(request.failure()?.errorText));
      page.on("pageerror", (error) => hear(error.message));
      page.on("console", (message) => hear(message.text()));
    },
    broke: () => hasFallen
  };
}
