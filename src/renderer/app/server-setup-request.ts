/** "Allow this address…" in the sidebar opens the server's setup, which is a
 *  part of Settings → General: asked there, taken once by that section when it
 *  appears. */
let asked = false;

export const requestServerSetup = (): void => { asked = true; };

export const takeServerSetupRequest = (): boolean => {
  const wasAsked = asked;
  asked = false;
  return wasAsked;
};
