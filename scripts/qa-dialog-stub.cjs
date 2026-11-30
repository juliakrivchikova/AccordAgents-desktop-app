// QA only: NODE_OPTIONS="--require <this file>" on an unpackaged Electron run
// records every native message box (the update prompt, the members question)
// and holds it until it is answered from the main process inspector:
// globalThis.__qaList() lists them, globalThis.__qaAnswer(i, buttonIndex)
// answers one. A native sheet cannot be clicked through CDP. Patched when the
// app first loads "electron"; a no-op in any other process (CLIs inherit
// NODE_OPTIONS). See docs/inspecting-the-desktop-app.md, "Testing the updater".
if (process.versions.electron && process.type === "browser") {
  const Module = require("node:module");
  const originalLoad = Module._load;
  let patched = false;
  Module._load = function (request, ...rest) {
    const result = originalLoad.call(this, request, ...rest);
    if (!patched && request === "electron" && result && result.dialog) {
      patched = true;
      const d = result.dialog;
      globalThis.__qaDialogs = [];
      globalThis.__qaOrig = d.showMessageBox;
      d.showMessageBox = (a, b) => {
        const parent = b ? a : undefined;
        const opts = b ?? a;
        return new Promise((resolve) => {
          globalThis.__qaDialogs.push({ at: new Date().toISOString(), parent: parent ? parent.constructor?.name ?? typeof parent : null, parentVisible: parent?.isVisible?.() ?? null, title: opts.title, message: opts.message, detail: opts.detail, buttons: opts.buttons, defaultId: opts.defaultId, cancelId: opts.cancelId, answered: null, resolve });
        });
      };
      globalThis.__qaAnswer = (i, response) => { const x = globalThis.__qaDialogs[i]; x.answered = response; x.resolve({ response, checkboxChecked: false }); return true; };
      globalThis.__qaList = () => globalThis.__qaDialogs.map(({ resolve, ...rest }) => rest);
    }
    return result;
  };
}
