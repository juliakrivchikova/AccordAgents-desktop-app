import { forwardRef, useImperativeHandle, useRef, type ComponentProps, type ReactNode } from "react";

import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { AttachFilesButton, useDroppedFiles } from "./attach-files";
import { ChatComposerAttachmentChips } from "./chat-composer-attachment-chips";
import { useFieldDictation } from "./speaking-field";
import { DictationButton, DictationNoticeText, useHasMicrophone, type UseComposerDictationOptions } from "./speech-to-text-button";
import type { FieldFiles } from "./use-attached-files";

interface WritingFieldProps extends Omit<ComponentProps<"textarea">, "value" | "onChange" | "children"> {
  /** What is in it is kept as every draft is: closing what it stands in loses nothing (unsaved-text.ts). */
  "data-kept"?: "";
  "data-unsaved"?: boolean;
  value: string;
  onValueChange: (value: string) => void;
  /** What its words belong to (speaking-field.ts): its card, its paper. */
  names: readonly string[];
  /** Dictated words are in it. */
  onSpoken?: () => void;
  /** They came once it was gone (UseComposerDictationOptions). */
  onLate?: UseComposerDictationOptions["onLate"];
  /** What is attached beside its words; absent, it takes no files. */
  files?: FieldFiles;
  /** Why what is in it did not go. */
  problem?: string;
  /** Who it is for, before its paperclip and microphone. */
  recipient?: ReactNode;
  /** The buttons that send it. Without them it is a field of a form or a card, which has its own. */
  children?: ReactNode;
  frameClassName?: string;
  frameTestId?: string;
}

const PICTURES_ONLY = "image/png,image/jpeg,image/webp";
const NO_FILES = async (): Promise<void> => undefined;

/** Where the User writes to an agent: the words, what is attached to them, and the microphone.
 *  One of a single row keeps its tools at the end of its line. */
export const WritingField = forwardRef<HTMLTextAreaElement, WritingFieldProps>(function WritingField(
  { value, onValueChange, names, onSpoken, onLate, files, problem, recipient, children, frameClassName, frameTestId, className, ...rest }, ref
) {
  useLocale();
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => field.current!);
  const dictation = useFieldDictation({ names, field, value, onChange: onValueChange, onSpoken, onLate });
  const hasMicrophone = useHasMicrophone(dictation);
  const dropped = useDroppedFiles(files?.addFiles ?? NO_FILES);
  const isOff = rest.disabled || rest.readOnly;
  const takesFiles = files !== undefined && !isOff;
  const isLine = rest.rows === 1 && !children;
  const hasTools = Boolean(recipient) || files !== undefined || hasMicrophone;
  return (
    <div
      className={cn("writing-field", !children && "is-plain", isLine && "is-line", frameClassName)}
      data-testid={frameTestId}
      data-in-use={dictation.phase !== "idle" || undefined}
      data-disabled={rest.disabled || undefined}
      {...(takesFiles ? dropped.target : {})}
    >
      <Textarea
        ref={field}
        value={value}
        className={cn("min-h-10 resize-none rounded-none border-0 bg-transparent p-0 focus-visible:border-0 focus-visible:ring-0 disabled:bg-transparent disabled:opacity-100", isLine && "min-h-7 py-1", className)}
        onChange={(event) => onValueChange(event.target.value)}
        onPaste={takesFiles ? dropped.onPaste : undefined}
        {...rest}
        data-unsaved={rest["data-unsaved"] || (rest["data-kept"] === undefined && files?.pendingImages.some(({ kept }) => !kept)) || undefined}
      />
      {files && <ChatComposerAttachmentChips pendingImages={files.pendingImages} removePendingImage={files.removePendingImage} />}
      {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
      <DictationNoticeText dictation={dictation} className="is-line" />
      {(hasTools || children) && (
        <div className="writing-field-row">
          <div className="writing-field-tools">
            {recipient}
            {files && <AttachFilesButton label={t("Attach files")} accept={files.picturesOnly ? PICTURES_ONLY : undefined} disabled={isOff} addFiles={files.addFiles} />}
            <DictationButton dictation={dictation} disabled={isOff} />
          </div>
          {children && <div className="writing-field-buttons">{children}</div>}
        </div>
      )}
    </div>
  );
});
