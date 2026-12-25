import { useContext, useEffect, useState } from "react";
import { ALERT_CALL_CONTACT_FILE_NAME, ALERT_CALL_CONTACT_MIME, ALERT_CALL_CONTACT_PHONE_HINT, ALERT_CALL_LOGO_FILE_NAME } from "../../shared/alertCallContactText";
import { base64ToBytes } from "../../shared/hubDeviceClient";
import { ScreenContext, usePhone } from "../app/nav";
import { Button } from "../kit/button";
import { Row } from "../kit/row";
import type { Server } from "../protocol/server";

interface Contact {
  number: string;
  card: File;
  logo: File;
}

/** Made before she taps: what iOS shares or saves has to be there in the tap itself. The photo comes only to a phone that has a number to save. */
const readContact = async (server: Server): Promise<Contact | undefined> => {
  const { from } = await server.alertCallFrom();
  if (!from) return undefined;
  const [{ alertCallContactCard }, { ALERT_CALL_CONTACT_PHOTO_PNG_BASE64 }] = await Promise.all([import("../../shared/alertCallContact"), import("../../shared/alertCallContactPhoto")]);
  const card = alertCallContactCard(from);
  return card ? {
    number: from,
    card: new File([card], ALERT_CALL_CONTACT_FILE_NAME, { type: ALERT_CALL_CONTACT_MIME }),
    logo: new File([base64ToBytes(ALERT_CALL_CONTACT_PHOTO_PNG_BASE64)], ALERT_CALL_LOGO_FILE_NAME, { type: "image/png" })
  } : undefined;
};

/** As a download: iOS opens a contact card as a contact, Android imports it. */
const handOver = (file: File): void => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
};

/** Through the share sheet, where iOS has Save Image; else as a download. */
const share = async (file: File): Promise<void> => {
  if (!navigator.canShare?.({ files: [file] })) return handOver(file);
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    const { name } = error as Error;
    // She closed the sheet.
    if (name === "AbortError") return;
    if (name !== "NotAllowedError") throw error;
    handOver(file);
  }
};

/** The number her alert calls come from, to be saved as a contact: the call then rings as AccordAgents. Not there until her server names one. */
export const AlertCalls = (): JSX.Element | null => {
  const { server } = usePhone();
  const { top } = useContext(ScreenContext);
  const [contact, setContact] = useState<Contact>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (top) readContact(server).then(setContact, (reason: unknown) => console.warn("The number of the alert calls was not read.", reason));
  }, [server, top]);
  if (!contact) return null;
  const saveLogo = (): void => {
    setError(undefined);
    share(contact.logo).catch((reason: unknown) => setError(`Couldn't save the logo: ${reason instanceof Error ? reason.message : String(reason)}`));
  };
  return (
    <Row title="Alert calls" value={<span dir="ltr" className="tabular-nums">{contact.number}</span>} note={<>
      {ALERT_CALL_CONTACT_PHONE_HINT}
      <span className="mt-3 flex flex-wrap gap-2">
        <Button onClick={() => handOver(contact.card)}>Add to contacts</Button>
        <Button onClick={saveLogo}>Save logo</Button>
      </span>
      {error && <span role="alert" className="mt-2 block text-ui-danger">{error}</span>}
    </>} />
  );
};
