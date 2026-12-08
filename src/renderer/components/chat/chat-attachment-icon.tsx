import {
  FileAudioIcon,
  FileCodeIcon,
  FileCsvIcon,
  FileIcon,
  FilePdfIcon,
  FileTextIcon,
  FileVideoIcon,
  FileZipIcon,
  ImageIcon
} from "@phosphor-icons/react";

import { chatAttachmentCategory } from "../../../shared/chatAttachments";

interface ChatAttachmentIconProps {
  filename: string;
  mimeType: string;
  size?: number;
}

export const ChatAttachmentIcon = ({ filename, mimeType, size = 16 }: ChatAttachmentIconProps): JSX.Element => {
  switch (chatAttachmentCategory(filename, mimeType)) {
    case "pdf":
      return <FilePdfIcon size={size} aria-hidden />;
    case "code":
      return <FileCodeIcon size={size} aria-hidden />;
    case "spreadsheet":
      return <FileCsvIcon size={size} aria-hidden />;
    case "document":
      return <FileTextIcon size={size} aria-hidden />;
    case "archive":
      return <FileZipIcon size={size} aria-hidden />;
    case "audio":
      return <FileAudioIcon size={size} aria-hidden />;
    case "video":
      return <FileVideoIcon size={size} aria-hidden />;
    case "image":
      return <ImageIcon size={size} aria-hidden />;
    default:
      return <FileIcon size={size} aria-hidden />;
  }
};
