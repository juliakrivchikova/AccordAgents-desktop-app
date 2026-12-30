import { CODEX_CHART_ROOT } from "../../../shared/filePreview";
import { sha256 } from "../filePreview";

// The published Plot and controls bundles are standalone ES modules. Only
// download these exact assets on request. No URL or data comes from the file.
const modules = {
  "plot.js": "0e18471ff907f74f47f6be94a0d31a3b38696ee9ee0ae83fb75c87970ac28058",
  "controls.js": "048505da237f938ba765f95f20f1b5cfdecc868202e62cd254dfbc1adea2ceca"
};

let pending: Promise<Record<string, string>> | undefined;

export function codexChartModules(): Promise<Record<string, string>> {
  return pending ??= Promise.all(Object.entries(modules).map(async ([name, digest]) => {
    const url = CODEX_CHART_ROOT + name;
    const response = await fetch(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Could not download the Codex chart library.");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== digest) throw new Error("The Codex chart library failed verification.");
    return [url, "data:text/javascript;base64," + bytes.toString("base64")] as const;
  })).then((entries) => Object.fromEntries(entries)).catch((error) => {
    pending = undefined;
    throw error;
  });
}
