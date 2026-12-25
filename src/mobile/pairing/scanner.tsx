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
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    stream?.getTracks().forEach((track) => track.stop());
  };
  const fail = (reason: string): void => {
    if (stopped) return;
    stop();
    onFailed(reason);
  };

  const look = async (): Promise<void> => {
    const loading = import("jsqr").then((module) => module.default, () => undefined);
    stream = await navigator.mediaDevices?.getUserMedia({ video: { facingMode: "environment" } }).catch(() => undefined);
    // She cancelled while the phone asked whether the app may use the camera.
    if (stopped) return stop();
    if (!stream) return fail("The camera could not be opened. Allow it for AccordAgents in your phone's settings and scan again, or paste the link instead.");
    video.srcObject = stream;
    await video.play();
    const until = Date.now() + GIVES_UP_AFTER_MS;
    const readCode = await loading;
    if (!readCode) return fail("The QR reader did not load. Paste the link instead.");

    const canvas = document.createElement("canvas");
    const picture = canvas.getContext("2d", { willReadFrequently: true })!;
    while (!stopped && Date.now() < until) {
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        picture.drawImage(video, 0, 0);
        const { data, width, height } = picture.getImageData(0, 0, canvas.width, canvas.height);
        const code = readCode(data, width, height, { inversionAttempts: "dontInvert" });
        if (code?.data) {
          stop();
          return onRead(code.data);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, LOOKS_EVERY_MS));
    }
    fail("No code found. Scan again, or paste the link.");
  };
  look().catch((error: unknown) => {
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
