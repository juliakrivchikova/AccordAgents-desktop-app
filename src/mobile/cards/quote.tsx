import { CopyButton } from "../kit/copy";
import { visible } from "../view/visible";

/** A browser breaks a line after a hyphen, in the middle of `--no-verify` too: a word with one stays whole for as long as a line holds it. */
const PIECES = /(\S*-\S*)/;

/** Words of a request as they were written, whole: a command, a path, a text to be put in a file. It is copied as it runs. */
export const Quote = ({ children, copies = false }: { children: string; copies?: boolean }): JSX.Element => (
  <div className="flex items-start rounded-ui-8 border border-ui-border bg-ui-code px-3 font-mono text-command">
    <pre dir="ltr" className="min-w-0 flex-1 whitespace-pre-wrap py-3 font-mono wrap-anywhere [font-variant-ligatures:none]">
      {visible(children).split(PIECES).map((piece, index) => index % 2 === 1 ? <span key={index} className="inline-block max-w-full">{piece}</span> : piece)}
    </pre>
    {copies && <CopyButton text={children} className="-me-3" />}
  </div>
);
