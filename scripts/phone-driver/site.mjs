/** The site the app comes from, as Cloudflare Pages serves it, with deploys of the next build and without a network. */
import { eventually } from "../phone-browser.mjs";

/** Today a build differs from the one before by its mark: in its worker, and in the address of each file its page asks for. */
function nextBuild(text, number) {
  const [, mark] = /ASSET_VERSION = "([^"]+)"/.exec(text) || /mobile-app\.js\?v=([^"]+)"/.exec(text) || [];
  return mark ? text.replaceAll(mark, `${mark}-and-${number}`) : text;
}

/** Give `intercept` to withPhone. */
export function pagesSite() {
  let deploys = 0;
  let down = false;
  return {
    async intercept(req, res, url) {
      if (down) {
        req.socket.destroy();
        return true;
      }
      // Pages has one address for the page: the other is answered with a redirect, unlike by any plain file server.
      if (url.pathname === "/index.html") {
        res.writeHead(308, { location: `/${url.search}` }).end();
        return true;
      }
      const end = res.end.bind(res);
      if (/\/$|\.(js|css|webmanifest)$/.test(url.pathname)) {
        // The worker also says which deploy it came with, whatever build it is of.
        const says = req.headers["service-worker"] ? `\nself.addEventListener("message", ({ data, ports }) => { if (data === "which deploy?") ports[0].postMessage(${deploys}); });\n` : "";
        res.end = (body) => end(`${deploys ? nextBuild(String(body), deploys) : body}${says}`);
      }
      return false;
    },
    deploy() { deploys += 1; },
    down() { down = true; },
    up() { down = false; },
    /** Waits until the worker of the last deploy is in charge on the phone. */
    taken: (page) => eventually(async () => {
      const at = await page.run(async () => {
        const { active } = await navigator.serviceWorker.getRegistration();
        const { port1, port2 } = new MessageChannel();
        const answer = new Promise((resolve) => { port1.onmessage = ({ data }) => resolve(data); });
        active.postMessage("which deploy?", [port2]);
        return active.state === "activated" ? answer : `none, it is ${active.state}`;
      });
      if (at !== deploys) throw new Error(`the worker in charge is of deploy ${at}, not ${deploys}`);
    })
  };
}
