import path from "node:path";
import type { SpeechModelId } from "../../shared/speechToText";
import { SpeechToTextService, resolveSpeechProgram } from "../services/speechToText";
import { tinyAsrModel, whisperModel } from "../services/speechToText/models";
import { app, net, session } from "electron";
import { sendToAppWindows } from "./windowState";
import type { DesktopApp } from "./desktopApp";

export function createSpeechToText(desktopApp: DesktopApp): void {
  const program = (model: SpeechModelId, override?: string) => () => resolveSpeechProgram({
    model,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    override
  });
  const log = (event: string, payload: Record<string, unknown>): void => { void desktopApp.debugLogService.write(event, payload); };
  desktopApp.speechToTextService = new SpeechToTextService({
    dir: path.join(app.getPath("userData"), "speech-to-text"),
    models: {
      whisper: whisperModel(program("whisper", process.env.ACCORDAGENTS_WHISPER_SERVER), log),
      tinyasr: tinyAsrModel(program("tinyasr"), app.getPreferredSystemLanguages())
    },
    // Chromium's network stack: the system proxy and certificates apply.
    fetch: (url, init) => net.fetch(url, init),
    log
  });

  desktopApp.speechToTextService.onState((state) => {
    sendToAppWindows(desktopApp, "speech:state", state);
  });
}

/**
 * Web content may open the microphone only to dictate: audio alone, from the
 * app's own pages, while speech to text is on and ready. The camera and screen
 * capture are never opened (Electron 45 asks for the screen as
 * "display-capture"; older versions asked "media" with no media types).
 * Every other permission keeps Electron's default.
 */
export function installMediaPermissionGate(desktopApp: DesktopApp): void {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  const isAppPage = (url: string): boolean => url.startsWith("file://") || Boolean(devServerUrl && url.startsWith(devServerUrl));
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    if (permission === "display-capture") {
      callback(false);
      return;
    }
    if (permission !== "media") {
      callback(true);
      return;
    }
    const types = "mediaTypes" in details ? details.mediaTypes ?? [] : [];
    callback(
      types.length > 0
      && types.every((type) => type === "audio")
      && isAppPage(details.requestingUrl)
      && desktopApp.speechToTextService.isReadyNow()
    );
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, _origin, details) => {
    if (permission === "display-capture") return false;
    if (permission !== "media") return true;
    return details.mediaType === "audio" && desktopApp.speechToTextService.isReadyNow();
  });
}
