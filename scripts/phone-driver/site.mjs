/** The site the app comes from, as Cloudflare Pages serves it, with deploys of the next build and without a network. */
import { eventually } from "../phone-browser.mjs";

/** The app's scripts and styles are named by what is in them. */
const NAMED = /-[\w-]{8}\.(?:js|css)$/;

/** The next build has other names for them, in its page, its worker and in one another, and another hash of them all in its worker. */
function nextBuild(text, number, inAssets) {
  const again = `-and-${number}`;
  // The scripts in assets name one another without the folder.
  const names = inAssets ? /((?:assets|\.)\/[\w.-]+-[\w-]{8})(\.(?:js|css))\b/g : /(assets\/[\w.-]+-[\w-]{8})(\.(?:js|css))\b/g;
  return text.replace(/(hash: "[0-9a-f]{16})"/, `$1${again}"`).replace(names, `$1${again}$2`);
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
      const inAssets = url.pathname.startsWith("/assets/");
      if (deploys && inAssets && /\.(?:js|css)$/.test(url.pathname)) {
        const own = url.pathname.replace(`-and-${deploys}.`, ".");
        // What the page of an earlier deploy asks for is not on the site any more.
        if (own === url.pathname && NAMED.test(own)) {
          res.writeHead(404).end("not found");
          return true;
        }
        url.pathname = own;
      }
      const end = res.end.bind(res);
      if (/\/$|\.(js|css|webmanifest)$/.test(url.pathname)) {
        // The worker also says which deploy it came with, whatever build it is of.
        const says = req.headers["service-worker"] ? `\nself.addEventListener("message", ({ data, ports }) => { if (data === "which deploy?") ports[0].postMessage(${deploys}); });\n` : "";
        res.end = (body) => end(`${deploys ? nextBuild(String(body), deploys, inAssets) : body}${says}`);
      }
      return false;
    },
    deploy() { deploys += 1; },
    down() { down = true; },
    up() { down = false; },
    /**
     * Waits until the worker of the last deploy is in charge on the phone.
     * While a new one stands ready the old one is not asked: Chrome puts it
     * aside once it has stopped, and a question that comes as it stops starts
     * it again, over and over.
     */
    taken: (page) => eventually(async () => {
      const at = await page.run(async () => {
        const { installing, waiting, active } = await navigator.serviceWorker.getRegistration();
        const next = installing || waiting;
        if (next) return `${active ? "an earlier one" : "none"}, the next is ${next.state}`;
        if (active.state !== "activated") return `none, it is ${active.state}`;
        const { port1, port2 } = new MessageChannel();
        const answer = new Promise((resolve) => { port1.onmessage = ({ data }) => resolve(data); });
        active.postMessage("which deploy?", [port2]);
        return answer;
      });
      if (at !== deploys) throw new Error(`the worker in charge is of deploy ${at}, not ${deploys}`);
    })
  };
}
