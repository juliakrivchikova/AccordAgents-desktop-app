import { CopyButton } from "../kit/copy";

/** Words of a request as they were written, whole: a command, a path, a text to be put in a file. */
export const Quote = ({ children, copies = false }: { children: string; copies?: boolean }): JSX.Element => (
  <div className="flex items-start rounded-ui-8 border border-ui-border bg-ui-code px-3 font-mono text-command">
    <pre dir="ltr" className="min-w-0 flex-1 whitespace-pre-wrap py-3 font-mono wrap-anywhere">{children}</pre>
    {copies && <CopyButton text={children} className="-me-3" />}
  </div>
);
