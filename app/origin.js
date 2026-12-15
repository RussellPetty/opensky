// Every request and every link the app opens goes to one Viato origin.
// An installed app always uses viato.ai. VIATO_ORIGIN only works when running
// from source, for development against a server on this computer.
const fallback = "https://viato.ai";
let packaged = false;
try {
  packaged = require("electron").app?.isPackaged === true;
} catch {
  // Not running inside Electron (unit tests).
}
function viatoOrigin(env = process.env, installed = packaged) {
  const value = (env.VIATO_ORIGIN || "").trim();
  if (!value || installed) return fallback;
  const url = URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    return fallback;
  return url.origin;
}
// Pages the app may open in the browser. Nothing else is ever opened.
const pages = {
  agent: "/super-agent",
  tokens: "/settings?tab=billing",
  help: "/help",
};
function page(name, env = process.env) {
  if (!Object.hasOwn(pages, name)) throw Error("Unknown page.");
  return viatoOrigin(env) + pages[name];
}
module.exports = { viatoOrigin, page };
