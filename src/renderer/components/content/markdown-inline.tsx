import { MarkdownLine } from "@/components/content/markdown";
import { useMarkdownParts } from "./markdown-text";

/** One line of markdown without blocks (a checklist item): links, code,
 *  bold and mentions as a message shows them. */
export const MarkdownInline = ({ text }: { text: string }): JSX.Element => <MarkdownLine text={text} parts={useMarkdownParts()} />;
