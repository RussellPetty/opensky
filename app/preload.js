const { contextBridge, ipcRenderer: ipc } = require("electron");
contextBridge.exposeInMainWorld("viato", {
  on: (name, fn) => {
    if (["ui", "mark", "clear"].includes(name))
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (
      [
        "resize",
        "stop",
        "hide",
        "result",
        "audio",
        "command",
        "panel",
        "closePanel",
      ].includes(name)
    )
      ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (
      [
        "voice",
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
      ].includes(name)
    )
      return ipc.invoke(name, ...args);
  },
});
