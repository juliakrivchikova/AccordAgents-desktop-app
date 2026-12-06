import { useState, type CSSProperties } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";

export interface AppearanceCodePreviewProps {
  /** Scoped CSS variables when previewing the inactive System palette. */
  previewStyle?: CSSProperties;
  /** Preview class ("dark" or undefined) when previewing the opposite mode. */
  previewClassName?: string;
}

export const AppearanceCodePreview = ({
  previewStyle,
  previewClassName
}: AppearanceCodePreviewProps): JSX.Element => {
  const [open, setOpen] = useState(false);

  return (
    <div className="appearance-preview">
      <button
        type="button"
        className="appearance-preview-toggle"
        aria-expanded={open}
        data-testid="appearance-code-preview-toggle"
        onClick={() => setOpen((current) => !current)}
      >
        <span>Code Preview</span>
        <CaretRightIcon
          size={13}
          className={open ? "appearance-preview-caret is-open" : "appearance-preview-caret"}
          aria-hidden
        />
      </button>

      {open && (
        <div
          className={previewClassName ? `appearance-preview-body ${previewClassName}` : "appearance-preview-body"}
          style={previewStyle}
          data-testid="appearance-code-preview-body"
        >
          <pre className="appearance-preview-code" aria-label="Theme syntax preview">
            <code>
              <span className="tok-comment">{"// Live preview of syntax and accent tokens\n"}</span>
              <span className="tok-keyword">{"export interface "}</span>
              <span className="tok-type">{"ConsensusRound"}</span>
              {" {\n  "}
              <span className="tok-property">{"quorum"}</span>
              {": "}
              <span className="tok-type">{"number"}</span>
              {";\n  "}
              <span className="tok-property">{"status"}</span>
              {": "}
              <span className="tok-string">{'"agreed"'}</span>
              {" | "}
              <span className="tok-string">{'"pending"'}</span>
              {";\n}\n\n"}
              <span className="tok-keyword">{"export function "}</span>
              <span className="tok-fn">{"checkQuorum"}</span>
              {"(votes: "}
              <span className="tok-type">{"number"}</span>
              {"): "}
              <span className="tok-type">{"boolean"}</span>
              {" {\n  "}
              <span className="tok-keyword">{"const "}</span>
              {"minimum = "}
              <span className="tok-number">{"2"}</span>
              {";\n  "}
              <span className="tok-keyword">{"return "}</span>
              {"votes >= minimum;\n}"}
            </code>
          </pre>

          <div className="appearance-preview-ui">
            <div className="appearance-preview-sample-row">
              <span className="appearance-preview-chip">Selected item</span>
              <span className="appearance-preview-link">Sample link</span>
              <span className="appearance-preview-muted">Secondary text</span>
            </div>
            <div className="appearance-preview-actions">
              <Button type="button" size="xs" variant="outline" tabIndex={-1}>
                Secondary
              </Button>
              <Button type="button" size="xs" tabIndex={-1}>
                Primary
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
