const { contextBridge, ipcRenderer: ipc } = require("electron");
// Each window gets only the channels it uses. The main process checks the
// sender again, so this list is a convenience, not the boundary.
const page = location.pathname.split("/").pop();
const channels = {
  "bar.html": {
    send: [
      "resize",
      "stop",
      "touched",
      "hide",
      "result",
      "audio",
      "command",
      "panel",
      "screenAccess",
      "recording",
      "approval",
    ],
    invoke: ["voice", "settings", "open"],
  },
  "panel.html": {
    send: ["closePanel"],
    invoke: [
      "save",
      "finish",
      "settings",
      "view",
      "signIn",
      "cancelSignIn",
      "signOut",
      "account",
      "open",
      "checkUpdates",
      "automaticUpdates",
      "pointerMode",
      "permissions",
      "testScreen",
      "voiceCheck",
    ],
  },
  // The overlay only draws what it is told to.
  "overlay.html": { send: [], invoke: [] },
}[page] || { send: [], invoke: [] };
contextBridge.exposeInMainWorld("viato", {
  on: (name, fn) => {
    if (["ui", "mark", "clear"].includes(name))
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (channels.send.includes(name)) ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (channels.invoke.includes(name)) return ipc.invoke(name, ...args);
    return Promise.reject(Error("Not allowed."));
  },
});
