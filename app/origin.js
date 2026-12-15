// Every request and every link the app opens goes to one Viato origin.
// VIATO_ORIGIN exists for development against a local or staging server.
const fallback = "https://viato.ai";
function viatoOrigin(env = process.env) {
  const value = (env.VIATO_ORIGIN || "").trim();
  if (!value) return fallback;
  const url = URL.parse(value);
  const local =
    url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !url ||
    url.username ||
    url.password ||
    !(url.protocol === "https:" || (url.protocol === "http:" && local))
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
