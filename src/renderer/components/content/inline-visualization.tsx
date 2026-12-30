import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowsInIcon, ArrowsOutIcon } from "@phosphor-icons/react";
import { LoadingBar } from "@/components/ui/loading-bar";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton } from "../primitives";
import { ROW_RESIZED } from "../chat/chat-timeline-row-resize";
import { visualizationDocument, visualizationTheme } from "./visualization-document";

interface VisualizationProps {
  path: string;
  messageId: string;
}

// The timeline unmounts rows as they scroll away. Keep small selections
// for this window, without putting widget data into the chat or its prompt,
// and heights: a frame off screen does not draw, so it learns its own only
// once the reader is looking at the rows around it.
const remembered = new Map<string, { selection?: string; height?: number }>();

const remember = (stateKey: string, seen: { selection?: string; height?: number }) => {
  const known = remembered.get(stateKey);
  remembered.delete(stateKey);
  if (remembered.size >= 64) remembered.delete(remembered.keys().next().value!);
  remembered.set(stateKey, { ...known, ...seen });
};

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
  useLocale();
  const html = useVisualization(path);
  const name = path.split(/[\\/]/).pop() ?? path;
  const stateKey = JSON.stringify([messageId, path]);
  if (html === undefined) {
    return <div className="relative" style={{ height: remembered.get(stateKey)?.height }}><LoadingBar label={t("Loading visualization")} /></div>;
  }
  if (!html) return <p className="text-ui-13 text-ui-text-3">{t("Visualization unavailable on this computer ({name})", { name })}</p>;
  return <VisualizationFrame html={html} stateKey={stateKey} />;
};

interface FrameProps {
  html: string;
  stateKey: string;
}

const VisualizationFrame = ({ html, stateKey }: FrameProps): JSX.Element => {
  const locale = useLocale();
  const [source] = useState(() => visualizationDocument(html, remembered.get(stateKey)?.selection ?? null));
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pressedAt = useRef(-Infinity);
  const [height, setHeight] = useState(() => remembered.get(stateKey)?.height ?? 240);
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
        // On a display scaled to 150% the two round one width differently.
        if (!data.width || Math.abs(data.width - frame.current.clientWidth) > 1) return;
        const next = Math.min(1200, Math.max(64, Math.ceil(data.height)));
        if (!panel.current!.popover) remember(stateKey, { height: next });
        flushSync(() => setHeight(next));
        panel.current!.dispatchEvent(new CustomEvent(ROW_RESIZED, { bubbles: true, detail: pressedAt.current }));
      } else if (data?.type === "visualization-state" && typeof data.value === "string" && data.value.length <= 32768) {
        remember(stateKey, { selection: data.value });
      } else if (data?.type === "visualization-scroll") {
        // A page can say this at will. All it gets is a chat that stops following its end.
        panel.current!.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      } else if (data?.type === "visualization-press") {
        pressedAt.current = performance.now();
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

  // The frame is not drawn again in another language: that would lose what the reader did in it.
  useEffect(sendTheme, [locale]);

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
  const label = t(expanded ? "Collapse visualization" : "Expand visualization");
  return (
    <div style={{ height: inlineHeight }}>
      <div ref={panel} className="chat-visualization">
        <IconButton floating icon={expanded ? ArrowsInIcon : ArrowsOutIcon} label={label} tooltip={label}
          className="absolute right-2 top-2" onClick={toggle} />
        <iframe ref={frame} title={t("Interactive visualization")} sandbox="allow-scripts" referrerPolicy="no-referrer"
          srcDoc={source} onLoad={sendTheme} className="block w-full border-0" style={{ height }} />
      </div>
    </div>
  );
};
