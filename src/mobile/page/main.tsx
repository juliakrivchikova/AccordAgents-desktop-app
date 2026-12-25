import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/phone.css";
import { App } from "../app/app";
import { createNav } from "../app/history";
import { homeOf } from "../app/places";
import { openPhone } from "../data/phone";
import { Button } from "../kit/button";
import { Empty } from "../kit/status";
import { screenOf } from "./screens";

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

navigator.serviceWorker.register("service-worker.js")
  .catch((error: unknown) => console.warn("The app will not open without a connection, and no push will come.", error));

const root = createRoot(document.getElementById("root")!);

openPhone().then(
  (phone) => root.render(<StrictMode><App nav={createNav(window, homeOf(phone?.pairing))} phone={phone} screenOf={screenOf} /></StrictMode>),
  (error: unknown) => {
    console.error("The phone's own storage did not open.", error);
    root.render(<Empty title="AccordAgents did not open" note="This phone did not let it read its storage." action={<Button onClick={() => location.reload()}>Try again</Button>} />);
  }
);
