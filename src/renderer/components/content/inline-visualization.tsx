import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowsInIcon, ArrowsOutIcon } from "@phosphor-icons/react";
import { LoadingBar } from "@/components/ui/loading-bar";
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

export const InlineVisualization = ({ path, messageId }: VisualizationProps): JSX.Element => {
  const html = useVisualization(path);
  const name = path.split(/[\\/]/).pop();
  if (html === undefined) return <div className="relative"><LoadingBar label="Loading visualization" /></div>;
  if (!html) return <p className="text-ui-13 text-ui-text-3">Visualization unavailable on this computer ({name})</p>;
  return <VisualizationFrame html={html} stateKey={JSON.stringify([messageId, path])} />;
};

interface FrameProps {
  html: string;
  stateKey: string;
}

const VisualizationFrame = ({ html, stateKey }: FrameProps): JSX.Element => {
  const [source] = useState(() => visualizationDocument(html, selections.get(stateKey) ?? null));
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
