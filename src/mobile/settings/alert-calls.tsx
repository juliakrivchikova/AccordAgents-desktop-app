import { useEffect, useState } from "react";
import { ALERT_CALL_CONTACT_FILE_NAME, ALERT_CALL_CONTACT_MIME, ALERT_CALL_CONTACT_PHONE_HINT, ALERT_CALL_LOGO_FILE_NAME } from "../../shared/alertCallContactText";
import { base64ToBytes } from "../../shared/hubDeviceClient";
import { Button } from "../kit/button";
import { Row } from "../kit/row";

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

interface Contact {
  card: File;
  logo: File;
}

/** Made before she taps: what iOS shares or saves has to be there in the tap itself. The photo comes only to a phone that has a number to save. */
const makeContact = async (number: string): Promise<Contact> => {
  const [{ alertCallContactCard }, { ALERT_CALL_CONTACT_PHOTO_PNG_BASE64 }] = await Promise.all([import("../../shared/alertCallContact"), import("../../shared/alertCallContactPhoto")]);
  return {
    card: new File([alertCallContactCard(number)!], ALERT_CALL_CONTACT_FILE_NAME, { type: ALERT_CALL_CONTACT_MIME }),
    logo: new File([base64ToBytes(ALERT_CALL_CONTACT_PHOTO_PNG_BASE64)], ALERT_CALL_LOGO_FILE_NAME, { type: "image/png" })
  };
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

/** The number her alert calls come from, to be saved as a contact: the call then rings as AccordAgents. */
export const AlertCalls = ({ number }: { number: string }): JSX.Element => {
  const [contact, setContact] = useState<Contact>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setContact(undefined);
    makeContact(number).then(setContact, (reason: unknown) => setError(`The contact could not be made: ${messageOf(reason)}`));
  }, [number]);
  const saveLogo = (): void => {
    setError(undefined);
    share(contact!.logo).catch((reason: unknown) => setError(`Couldn't save the logo: ${messageOf(reason)}`));
  };
  return (
    <Row title="Alert calls" value={<span dir="ltr" className="tabular-nums">{number}</span>} note={<>
      {ALERT_CALL_CONTACT_PHONE_HINT}
      <span className="mt-3 flex flex-wrap gap-2">
        <Button disabled={!contact} onClick={() => handOver(contact!.card)}>Add to contacts</Button>
        <Button disabled={!contact} onClick={saveLogo}>Save logo</Button>
      </span>
      {error && <span role="alert" className="mt-2 block text-ui-danger">{error}</span>}
    </>} />
  );
};
