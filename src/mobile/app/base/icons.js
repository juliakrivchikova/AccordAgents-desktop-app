export const SVG_NS = "http://www.w3.org/2000/svg";

/** An outline icon drawn from path data on a 24-unit grid, the stroke in the
 *  text's colour, as the desktop's lucide icons are. */
export function lineIcon(paths, size) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size || 20));
  svg.setAttribute("height", String(size || 20));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
