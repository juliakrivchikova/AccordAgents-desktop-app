import type { ChatAgentActivityEvent, ReviewProgress } from "./messages";

/** Only the desktop window consumes these packets. Devices and task sync keep ReviewProgress. */
export interface ProgressFrame {
  event: ReviewProgress;
  text?: { offset: number; append: string } | { replace: string | null };
  steps?: { set: ChatAgentActivityEvent[]; remove: string[]; order?: string[]; absent?: boolean };
}

export interface DesktopProgressPacket {
  key: string;
  revision: number;
  previous: number | null;
  frames: ProgressFrame[];
}

export type DesktopProgress = ReviewProgress | DesktopProgressPacket;
