import { useEffect, useRef } from "react";

const GIVES_UP_AFTER_MS = 60_000;
const LOOKS_EVERY_MS = 100;

interface ScanEvents {
  onRead: (text: string) => void;
  /** Why no code came: for her, with the way out. */
  onFailed: (reason: string) => void;
}

/** Looks through the rear camera until it reads a code. Returns how to stop, which lets the camera go. */
const scan = (video: HTMLVideoElement, { onRead, onFailed }: ScanEvents): (() => void) => {
  let stream: MediaStream | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
  };
  const fail = (reason: string): void => {
    if (stopped) return;
    stop();
    onFailed(reason);
  };

  const start = async (): Promise<void> => {
    const [reader, camera] = await Promise.allSettled([import("jsqr"), navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } })]);
    if (camera.status === "fulfilled") stream = camera.value;
    if (stopped) return stop();
    if (reader.status === "rejected") return fail("The QR reader did not load. Paste the link instead.");
    if (!stream) return fail("The camera could not be opened. Allow it for AccordAgents in your phone's settings and scan again, or paste the link instead.");

    video.srcObject = stream;
    await video.play();
    const canvas = document.createElement("canvas");
    const picture = canvas.getContext("2d", { willReadFrequently: true })!;
    const until = Date.now() + GIVES_UP_AFTER_MS;
    const look = (): void => {
      if (stopped) return;
      if (Date.now() > until) return fail("No code found. Scan again, or paste the link.");
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        picture.drawImage(video, 0, 0);
        const { data, width, height } = picture.getImageData(0, 0, canvas.width, canvas.height);
        const code = reader.value.default(data, width, height, { inversionAttempts: "dontInvert" });
        if (code?.data) {
          stop();
          return onRead(code.data);
        }
      }
      timer = setTimeout(look, LOOKS_EVERY_MS);
    };
    look();
  };
  start().catch((error: unknown) => {
    console.warn("The scanner stopped.", error);
    fail("The camera stopped. Scan again, or paste the link.");
  });
  return stop;
};

/** What the rear camera sees, for as long as this is drawn. iOS opens a code read by its own Camera in Safari, whose storage the installed app does not share. */
export const Scanner = ({ onRead, onFailed }: ScanEvents): JSX.Element => {
  const video = useRef<HTMLVideoElement>(null);
  const events = useRef({ onRead, onFailed });
  events.current = { onRead, onFailed };
  useEffect(() => scan(video.current!, { onRead: (text) => events.current.onRead(text), onFailed: (reason) => events.current.onFailed(reason) }), []);
  return <video ref={video} playsInline muted aria-label="The camera: point it at the code" className="mx-auto aspect-square w-full max-w-80 rounded-ui-12 bg-ui-muted object-cover" />;
};
