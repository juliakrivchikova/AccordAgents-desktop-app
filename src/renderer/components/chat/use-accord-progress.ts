import { useEffect, useMemo, useRef } from "react";
import { accordLaunchGoesOn } from "../../../shared/accordLaunchGoesOn";
import { accordClosedLines, accordInputsOfMessages, accordOfLaunch, accordsFrom, dockedAccordOf, listedAccordsOf, type DockedAccord } from "../../../shared/accordProgress";
import type { AccordRecord, ArtifactSummary, ChatMessage, ChatParticipant } from "../../../shared/types";
import { setAccordDockClosing } from "./accord-dock-store";
import type { AccordLinesValue } from "./chat-accord-closed-line";

export type { DockedAccord };

const NOBODY: ReadonlyMap<string, string> = new Map();

/** The chat's newest Accord with a document, for the card pinned above the
 *  composer (accordProgress.ts), also when its launch is not loaded; none
 *  once it was closed into the chat, on any device (the User, 2026-11-16).
 *  With it, what the lines closed Accords left in the chat open, and the
 *  Accords the sessions view lists with the members, closed ones among them.
 *  `documents`: the chat's, whose records say where its Accords stand; none while they are being read.
 *  `waitingForUser`: the members her cards hold up there. */
export function useDockedAccord(
  messages: ChatMessage[],
  artifactNotesKey: string,
  participants: ChatParticipant[],
  documents: readonly ArtifactSummary[] | undefined,
  closedLaunchIds: readonly string[] = [],
  waitingForUser: ReadonlyMap<string, string> = NOBODY
): { docked: DockedAccord | undefined; listed: DockedAccord[]; accordLines: AccordLinesValue } {
  // The list of documents is a new one with every change of any of them.
  const recordsKey = documents && JSON.stringify(documents.flatMap(({ accordRecord }) => accordRecord ?? []));
  const records = useMemo<AccordRecord[] | "reading">(() => recordsKey ? JSON.parse(recordsKey) : "reading", [recordsKey]);
  const accords = useMemo(() => {
    const { launches, notes } = accordInputsOfMessages(messages);
    return accordsFrom(launches, notes, records);
  }, [messages, records]);
  const newest = dockedAccordOf(accords);
  const listed = useMemo(
    () => listedAccordsOf(accords, (launchId) => accordLaunchGoesOn(launchId, messages, participants, waitingForUser)),
    [accords, messages, participants, waitingForUser]
  );
  const launchesKey = accords.map(({ launchId }) => launchId).join("\n");
  // Folded into the chat: the chat's record of the lines her server took,
  // over the whole chat, and the lines among the loaded messages.
  const lines = accordClosedLines(messages);
  const linesKey = [...lines.values()].join("\n");
  const closedKey = closedLaunchIds.join("\n");
  useEffect(() => {
    // Her cross was pressed here: the chat's record has it now.
    for (const launchId of closedLaunchIds) setAccordDockClosing(launchId, false);
  }, [closedKey]);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const participantsRef = useRef(participants);
  participantsRef.current = participants;
  // Every update brings a new member list: keyed by what the card shows of it.
  // The sessions view names a member by its model and effort and where it
  // runs (useMemberModelSummary), so those count too.
  const participantsKey = participants.map((member) => [
    member.id, member.handle, member.kind, member.avatarId ?? "", member.model ?? "", member.reasoningEffort ?? "",
    member.hostId ?? "", member.hostVendor ?? "", member.homeMachineId ?? "", member.cloudRun ? "cloud" : ""
  ].join(":")).join("\n");
  // Worked out again only when the Accords, their records, the notes, the lines or the members change,
  // not on every update of a running turn; the chat's Accords are read once
  // for all its lines.
  const accordLines = useMemo<AccordLinesValue>(() => {
    let inputs: ReturnType<typeof accordInputsOfMessages> | undefined;
    const known = new Map<string, DockedAccord | undefined>();
    return {
      participants: participantsRef.current,
      accordOf: (launchId) => {
        if (!known.has(launchId)) {
          inputs ??= accordInputsOfMessages(messagesRef.current);
          known.set(launchId, accordOfLaunch(inputs.launches, inputs.notes, launchId, records));
        }
        return known.get(launchId);
      }
    };
  }, [launchesKey, artifactNotesKey, records, linesKey, participantsKey]);
  const closed = newest ? lines.has(newest.launchId) || closedLaunchIds.includes(newest.launchId) : false;
  return { docked: newest && !closed ? newest : undefined, listed, accordLines };
}
