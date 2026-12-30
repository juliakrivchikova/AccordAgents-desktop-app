import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowsInIcon, ArrowsOutIcon } from "@phosphor-icons/react";
import { LoadingBar } from "@/components/ui/loading-bar";
import { Button } from "@/components/ui/button";
import { CODEX_CHART_ROOT } from "../../../shared/filePreview";
import { IconButton } from "../primitives";
import { visualizationDocument, visualizationTheme } from "./visualization-document";

interface VisualizationProps {
  path: string;
  messageId: string;
}

// The timeline unmounts rows as they scroll away. Keep small selections
// for this window, without putting widget data into the chat or its prompt.
const selections = new Map<string, string>();

const useVisualization = (path: string) => {
  const [html, setHtml] = useState<string | null>();
  useEffect(() => {
    let active = true;
    void window.consensus.readVisualization(path).then((content) => {
      if (active) setHtml(content);
    }, () => { if (active) setHtml(null); });
    return () => { active = false; };
  }, [path]);
  return html;
};

let chartImports: Record<string, string> | undefined;

export const InlineVisualization = ({ path, messageId }: VisualizationProps): JSX.Element => {
  const stateKey = JSON.stringify([messageId, path]);
  const html = useVisualization(path);
  const [library, setLibrary] = useState<Record<string, string> | "idle" | "loading" | "failed">(() => chartImports ?? "idle");
  const name = path.split(/[\\/]/).pop();
  if (html === undefined) return <div className="relative"><LoadingBar label="Loading visualization" /></div>;
  if (!html) return <p className="text-ui-13 text-ui-text-3">Visualization unavailable on this computer ({name})</p>;
  const chart = html.includes(CODEX_CHART_ROOT);
  if (chart && typeof library === "string") {
    const load = async () => {
      setLibrary("loading");
      try {
        chartImports = await window.consensus.loadCodexChartModules();
        setLibrary(chartImports);
      } catch {
        setLibrary("failed");
      }
    };
    return (
      <div className="relative flex flex-wrap items-center gap-2 rounded-ui-8 border border-ui-border p-3 text-ui-13">
        {library === "loading" && <LoadingBar label="Loading chart library" />}
        <span>{library === "failed" ? "Could not load the chart library." : "This chart needs the Codex chart library from OpenAI."}</span>
        <Button size="sm" variant="outline" disabled={library === "loading"} onClick={load}>Load chart</Button>
      </div>
    );
  }
  return <VisualizationFrame html={html} imports={chart && typeof library !== "string" ? library : undefined} stateKey={stateKey} />;
};

interface FrameProps {
  html: string;
  imports?: Record<string, string>;
  stateKey: string;
}

const VisualizationFrame = ({ html, imports, stateKey }: FrameProps): JSX.Element => {
  const [source] = useState(() => visualizationDocument(html, selections.get(stateKey) ?? null, imports));
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(240);
  const [inlineHeight, setInlineHeight] = useState<number>();
  const expanded = inlineHeight !== undefined;
  const sendTheme = () => frame.current?.contentWindow?.postMessage(visualizationTheme(), "*");

  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const data = event.data;
      if (data?.type === "visualization-height" && Number.isFinite(data.height)) {
        // A resize posted from the expanded frame can arrive after collapse.
        // Applying that stale height makes the timeline jump to the bottom.
        if (!data.width || data.width !== frame.current.clientWidth) return;
        setHeight(Math.min(1200, Math.max(64, Math.ceil(data.height))));
      } else if (data?.type === "visualization-state" && typeof data.value === "string" && data.value.length <= 32768) {
        selections.delete(stateKey);
        if (selections.size >= 64) selections.delete(selections.keys().next().value!);
        selections.set(stateKey, data.value);
      }
    };
    const observer = new MutationObserver(sendTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-appearance-rev"] });
    window.addEventListener("message", receive);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", receive);
    };
  }, [stateKey]);

  // Use the browser's top layer. Moving the iframe to a portal would
  // reload it and lose the selection the user wanted to inspect.
  const toggle = () => {
    const node = panel.current!;
    if (expanded) {
      node.hidePopover();
      return;
    }
    // Setting popover hides the inline element immediately, before showPopover.
    setInlineHeight(node.offsetHeight);
    node.popover = "auto";
    node.addEventListener("toggle", function changed() {
      if (node.matches(":popover-open")) return;
      node.removeEventListener("toggle", changed);
      node.removeAttribute("popover");
      setHeight(height);
      setInlineHeight(undefined);
    });
    node.showPopover();
  };
  const label = expanded ? "Collapse visualization" : "Expand visualization";
  return (
    <div style={{ height: inlineHeight }}>
      <div ref={panel} className="chat-visualization">
        <IconButton floating icon={expanded ? ArrowsInIcon : ArrowsOutIcon} label={label} tooltip={label}
          className="absolute right-2 top-2" onClick={toggle} />
        <iframe ref={frame} title="Interactive visualization" sandbox="allow-scripts" referrerPolicy="no-referrer"
          srcDoc={source} onLoad={sendTheme} className="block w-full border-0" style={{ height }} />
      </div>
    </div>
  );
};
