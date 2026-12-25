import { openPhone } from "../data/phone";
import { workers } from "../data/worker";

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

workers()?.register("service-worker.js")
  .catch((error: unknown) => console.warn("The app will not open without a connection, and no push will come.", error));

// The screens take it from here.
void openPhone();
