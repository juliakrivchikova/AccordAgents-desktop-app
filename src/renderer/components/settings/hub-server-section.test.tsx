import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HubServerSection } from "./hub-server-section";
import { requestServerSetup } from "../../app/server-setup-request";
import type { HubInstallRequest, HubSetupState } from "../../../shared/hubSetup";

assert.ok(
  (globalThis as unknown as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  "this test needs a DOM installed before its imports — run it via `npm run test:renderer-components`"
);

const LINE = `accord-hub-v1:${btoa(JSON.stringify({ version: 1, region: "us-east-1", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", nonce: "abcdefghijklmnop1234" }))}`;

function button(testId: string): HTMLButtonElement | undefined {
  return document.querySelector(`[data-testid=${testId}]`) as HTMLButtonElement | undefined;
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

async function mount(initial: HubSetupState, install: (request: HubInstallRequest) => Promise<HubSetupState>) {
  const calls: HubInstallRequest[] = [];
  const regions: string[] = [];
  let emit: (state: HubSetupState) => void = () => undefined;
  (globalThis as unknown as { window: { consensus: unknown } }).window.consensus = {
    getHubSetupState: async () => initial,
    getHubSetupCommand: async (request: { region: string }) => { regions.push(request.region); return { command: "bash <<'ACCORDAGENTS_HUB'\nset -e\nACCORDAGENTS_HUB", region: request.region }; },
    installHub: async (request: HubInstallRequest) => { calls.push(request); return install(request); },
    onHubSetupProgress: (callback: (state: HubSetupState) => void) => { emit = callback; return () => undefined; }
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<TooltipProvider><HubServerSection /></TooltipProvider>); });
  await settle();
  return { calls, regions, emit: (state: HubSetupState) => act(async () => { emit(state); }), unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

function paste(text: string): Promise<void> {
  return act(async () => {
    const area = document.querySelector("[data-testid=hub-server-paste]") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("a server another computer set up is started over only after the User agrees", async () => {
  const view = await mount({ status: "none", bundledVersion: "1.0.0" }, async (request) => request.startOver
    ? { status: "ready", url: "https://203.0.113.10", bundledVersion: "1.0.0", server: { version: 1, region: "us-east-1", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", installedVersion: "1.0.0" } }
    : { status: "failed", phase: "owner", reason: "another-owner", message: "This server was set up from another computer.", bundledVersion: "1.0.0" });
  assert.equal(button("hub-server-setup")?.textContent, "Set up…");
  await act(async () => { button("hub-server-setup")!.click(); });
  await settle();
  assert.match(document.querySelector("[data-testid=hub-server-command]")?.textContent ?? "", /^bash/);
  await paste(LINE);
  assert.equal(document.querySelector("[data-testid=hub-server-destination]")?.textContent, "Installs on accordagents-hub at 203.0.113.10 (us-east-1).");
  await act(async () => { button("hub-server-install")!.click(); });
  await settle();
  assert.deepEqual(view.calls, [{ blob: LINE }]);
  assert.ok(button("hub-server-start-over"), "she is asked, not overridden");
  assert.match(document.querySelector("[data-testid=hub-server-error]")?.textContent ?? "", /another computer/);
  await act(async () => { button("hub-server-start-over")!.click(); });
  await settle();
  assert.deepEqual(view.calls.at(-1), { blob: LINE, startOver: true });
  assert.match(document.querySelector("[data-testid=hub-server-status]")?.textContent ?? "", /Running at https:\/\/203\.0\.113\.10/);
  await view.unmount();
});

test("a failed step is marked where it stopped, and setup copies no chats of its own", async () => {
  const view = await mount({ status: "none", bundledVersion: "1.0.0" }, async () => ({ status: "failed", bundledVersion: "1.0.0" }));
  await act(async () => { button("hub-server-setup")!.click(); });
  await view.emit({ status: "failed", phase: "certificate", message: "too many certificates", bundledVersion: "1.0.0" });
  const steps = [...document.querySelectorAll("[data-testid=hub-server-progress] li")];
  const certificate = steps.find((item) => item.textContent?.includes("Certificate"));
  assert.ok(certificate?.classList.contains("is-failed"));
  assert.match(certificate?.textContent ?? "", /✕/);
  assert.equal(steps.some((item) => item.textContent?.includes("Chats")), false, "the chats move through the link, not as a setup step");
  assert.equal(button("hub-server-setup")?.textContent, "Try again…");
  await view.unmount();
});

test("a server running an older hub than this app offers the update, which needs no line", async () => {
  const server = { version: 1 as const, region: "us-east-1", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", installedVersion: "0.9.0" };
  const view = await mount({ status: "ready", url: "https://203.0.113.10", server, bundledVersion: "1.0.0" },
    async () => ({ status: "ready", url: "https://203.0.113.10", server: { ...server, installedVersion: "1.0.0" }, bundledVersion: "1.0.0" }));
  assert.equal(button("hub-server-setup")?.textContent, "Update…");
  await act(async () => { button("hub-server-setup")!.click(); });
  await settle();
  assert.deepEqual(view.calls, [{}]);
  assert.equal(button("hub-server-setup")?.textContent, "Set up again…");
  await view.unmount();
});

test("a server this computer is not reaching is said so, and a new one is offered in the region AWS is used in", async () => {
  const server = { version: 1 as const, region: "us-east-1", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", installedVersion: "1.0.0" };
  const down = await mount({ status: "ready", url: "https://203.0.113.10", server, reachable: false, bundledVersion: "1.0.0" }, async () => ({ status: "ready", bundledVersion: "1.0.0" }));
  assert.match(document.querySelector("[data-testid=hub-server-unreachable]")?.textContent ?? "", /not reaching the server/);
  await down.unmount();
  const fresh = await mount({ status: "none", defaultRegion: "eu-west-2", bundledVersion: "1.0.0" }, async () => ({ status: "none", bundledVersion: "1.0.0" }));
  assert.equal(document.querySelector("[data-testid=hub-server-unreachable]"), null);
  await act(async () => { button("hub-server-setup")!.click(); });
  await settle();
  assert.equal((document.querySelector("[aria-label='AWS region']") as HTMLInputElement).value, "eu-west-2");
  assert.deepEqual(fresh.regions, ["eu-west-2"]);
  await fresh.unmount();
});

test("a network the server does not let in is named, and the sidebar's button opens the setup with it added to the list", async () => {
  const server = { version: 1 as const, region: "eu-west-2", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", installedVersion: "0.9.0", allowedAddresses: ["198.51.100.0/24"] };
  const refused: HubSetupState = { status: "ready", url: "https://203.0.113.10", server, reachable: false, refusedAddress: "203.0.113.42", bundledVersion: "1.0.0" };
  requestServerSetup();
  const asked = await mount(refused, async () => refused);
  assert.match(document.querySelector("[data-testid=hub-server-refused]")?.textContent ?? "", /203\.0\.113\.42, is not among the allowed ones/);
  assert.equal(document.querySelector("[data-testid=hub-server-unreachable]"), null, "one reason, not two");
  assert.equal((document.querySelector("[data-testid=hub-server-addresses]") as HTMLInputElement).value, "198.51.100.0/24, 203.0.113.42/32");
  assert.deepEqual(asked.regions, ["eu-west-2"]);
  await asked.unmount();
  // Opened from Settings itself: nothing opens on its own, and a setup that
  // stopped is still said, with the address's own reason.
  const stopped = await mount({ ...refused, status: "failed", phase: "connecting", message: "ssh: timed out" }, async () => refused);
  assert.equal(document.querySelector("[data-testid=hub-server-addresses]"), null);
  assert.match(document.querySelector("[data-testid=hub-server]")?.textContent ?? "", /Setup stopped: ssh: timed out.*203\.0\.113\.42, is not among/);
  assert.equal(button("hub-server-setup")?.textContent, "Allow this address…");
  await stopped.unmount();
});

test("asked for while an update runs, the setup starts from the server's list once it ends, and keeps what was typed after", async () => {
  const server = { version: 1 as const, region: "eu-west-2", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", installedVersion: "0.9.0", allowedAddresses: ["198.51.100.0/24"] };
  const base = { url: "https://203.0.113.10", refusedAddress: "203.0.113.42", bundledVersion: "1.0.0" };
  const addresses = (): string => (document.querySelector("[data-testid=hub-server-addresses]") as HTMLInputElement).value;
  requestServerSetup();
  const view = await mount({ status: "installing", phase: "connecting", ...base }, async () => ({ status: "failed", bundledVersion: "1.0.0" }));
  assert.equal(addresses(), "");
  await view.emit({ status: "failed", phase: "connecting", message: "ssh: timed out", server, ...base });
  assert.equal(addresses(), "198.51.100.0/24, 203.0.113.42/32");
  await act(async () => {
    const field = document.querySelector("[data-testid=hub-server-addresses]") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "192.0.2.0/24");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await view.emit({ status: "installing", phase: "connecting", ...base });
  await view.emit({ status: "failed", phase: "connecting", message: "ssh: timed out", server, ...base });
  assert.equal(addresses(), "192.0.2.0/24");
  await view.unmount();
});

test("an update that fails says so without the dialog open", async () => {
  const server = { version: 1 as const, region: "us-east-1", instanceName: "accordagents-hub", ip: "203.0.113.10", user: "ubuntu", installedVersion: "0.9.0" };
  const view = await mount({ status: "ready", url: "https://203.0.113.10", server, bundledVersion: "1.0.0" }, async () => { throw new Error("This computer does not know the server's keys."); });
  await act(async () => { button("hub-server-setup")!.click(); });
  await settle();
  assert.equal(document.querySelector("[data-testid=hub-server-dialog]"), null);
  assert.match(document.querySelector("[data-testid=hub-server]")?.textContent ?? "", /does not know the server's keys/);
  await view.unmount();
});

test("the start-over question stays with the line it was asked about", async () => {
  const other = `accord-hub-v1:${btoa(JSON.stringify({ version: 1, region: "us-east-1", instanceName: "accordagents-hub", ip: "203.0.113.11", user: "ubuntu", nonce: "abcdefghijklmnop1234" }))}`;
  const view = await mount({ status: "none", bundledVersion: "1.0.0" }, async () => ({ status: "failed", phase: "owner", reason: "another-owner", message: "This server was set up from another computer.", bundledVersion: "1.0.0" }));
  await act(async () => { button("hub-server-setup")!.click(); });
  await settle();
  await paste(LINE);
  await act(async () => { button("hub-server-install")!.click(); });
  await settle();
  assert.ok(button("hub-server-start-over"));
  await paste(other);
  assert.equal(button("hub-server-start-over"), null, "another line is installed, and asked about, on its own");
  assert.ok(button("hub-server-install"));
  await view.unmount();
});

test("what this computer's link says is shown under the server, and only once it is set up", async () => {
  const lines = ["2 changes from this computer are waiting to reach the server.", "Last attempt: The hub could not be reached."];
  const ready = { status: "ready" as const, url: "https://3.14.15.92", reachable: false, notices: lines, bundledVersion: "1.0.0" };
  const view = await mount(ready, async () => ready);
  assert.deepEqual([...document.querySelectorAll("[data-testid=hub-server-notice]")].map((item) => item.textContent), lines);
  assert.match(document.querySelector("[data-testid=hub-server-unreachable]")?.textContent ?? "", /not reaching the server/);
  await view.unmount();
});
