import assert from "node:assert/strict";
import test from "node:test";
import { HubUnreachableError } from "../../shared/hubDeviceClient";
import { createPictures } from "./pictures";
import { createStore } from "./store";

test("a picture that did not come is asked for at once when it is drawn again or the server answers again, and not while it is out of reach", async (t) => {
  // No pause ends in this test.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const connected = createStore(true);
  let fails = true;
  let asked = 0;
  const attachment = async () => {
    asked += 1;
    if (fails) throw new HubUnreachableError("off");
    return { mimeType: "image/png", dataBase64: "AA==" };
  };
  const { held, follow } = createPictures({ attachment } as unknown as Parameters<typeof createPictures>[0], connected);
  const draw = async () => {
    const stop = follow({ chatId: "chat", messageId: "message", id: "file" });
    await new Promise((resolve) => setImmediate(resolve));
    return stop;
  };

  (await draw())();
  assert.deepEqual(held.get(), { file: { problem: "not-read" } });
  (await draw())();
  assert.equal(asked, 2);

  connected.set(false);
  const stop = await draw();
  assert.equal(asked, 2);

  fails = false;
  connected.set(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(held.get(), { file: { url: "data:image/png;base64,AA==" } });
  stop();
});
