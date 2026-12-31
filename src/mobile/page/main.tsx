import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/phone.css";
import { App } from "../app/app";
import { createNav } from "../app/history";
import { homeOf } from "../app/places";
import { useStore } from "../data/store";
import { registerWorker } from "../data/worker";
import { createEntrance } from "../pairing/entrance";
import { takeInvite } from "../pairing/invite";
import { phoneNameFrom } from "../pairing/pair";
import { DidNotOpen, PairingScreen } from "../pairing/pairing-screen";
import { ALL_STORES, openDatabase } from "../storage/database";
import { openLocalStore } from "../storage/local";
import { readPairing } from "../storage/pairing";
import { loadTheRest, screenOf } from "./screens";

const RELOADED_FROM = "accordagents.mobile.reloadedFrom";

// A page open since before an update asks for a part the site no longer has. A
// new page has it; once for each build, so that a part missing from the new
// one does not reload it for ever.
window.addEventListener("vite:preloadError", (event) => {
  if (sessionStorage.getItem(RELOADED_FROM) === import.meta.url) return;
  sessionStorage.setItem(RELOADED_FROM, import.meta.url);
  event.preventDefault();
  location.reload();
});

registerWorker()
  .catch((error: unknown) => console.warn("The app will not open without a connection, and no push will come.", error));

const openPage = async (): Promise<() => JSX.Element> => {
  // Before anything reads the address, or another program sees it.
  const invite = takeInvite(window);
  const local = openLocalStore(localStorage);
  const pairing = readPairing(local);
  const home = homeOf(pairing);
  // Any start of a phone of all chats begins at the chats; only one of a single chat goes on in its thread or session.
  const nav = createNav(window, home, { pairedAt: pairing?.pairedAt, goesOn: home.kind === "chat" });
  const entrance = createEntrance({ database: openDatabase(indexedDB, ALL_STORES), local, nav, phoneName: phoneNameFrom(navigator.userAgent) });
  await entrance.start(invite);
  return () => {
    const now = useStore(entrance.state);
    return now.at === "app"
      ? <App nav={nav} phone={now.phone} screenOf={screenOf} />
      : <App nav={nav} phone={undefined} screenOf={screenOf} instead={<PairingScreen entrance={entrance} />} />;
  };
};

const root = createRoot(document.getElementById("root")!);

openPage().then(
  (Page) => {
    root.render(<StrictMode><Page /></StrictMode>);
    loadTheRest();
  },
  (error: unknown) => {
    console.error("The phone's own storage did not open.", error);
    root.render(<div className="phone"><div className="phone-usable"><section className="phone-screen"><DidNotOpen /></section></div></div>);
  }
);
