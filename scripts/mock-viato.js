// A stand-in for viato.ai, for development and the smoke test.
// Run `node scripts/mock-viato.js`, then start the app with
// VIATO_ORIGIN=http://127.0.0.1:8787. No real account or tokens are involved.
const http = require("node:http");
const crypto = require("node:crypto");

function mock(options = {}) {
  const state = {
    tokens: options.tokens ?? 12480,
    agent: options.agent === undefined ? "Ada" : options.agent,
    requests: [],
    keys: new Set(),
    codes: new Map(),
    // Each entry answers one chat step: a string, or a list of desktop steps.
    script: options.script || [],
    status: options.status || 200,
    code: options.code,
  };
  const profile = () => ({
    user: { name: "Jordan Rivera", email: "jordan@example.com" },
    agent: { name: state.agent || "", ready: !!state.agent },
    balance: { tokens: state.tokens, unlimited: false },
  });
  const read = (req) =>
    new Promise((resolve) => {
      const parts = [];
      req.on("data", (part) => parts.push(part));
      req.on("end", () => resolve(Buffer.concat(parts)));
    });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const key = req.headers["x-viato-desktop-key"];
    const body = await read(req);
    state.requests.push({ method: req.method, path: url.pathname, key, body });
    if (url.pathname === "/desktop/connect") {
      // The real page asks the signed-in person to approve. The mock approves.
      const code = crypto.randomBytes(24).toString("base64url");
      state.codes.set(code, url.searchParams.get("challenge"));
      const back = new URL(
        "http://127.0.0.1:" +
          Number(url.searchParams.get("port")) +
          "/callback",
      );
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state"));
      res.writeHead(302, { Location: back.href }).end();
      return;
    }
    if (url.pathname === "/api/desktop/token" && req.method === "POST") {
      const { code, verifier } = JSON.parse(body);
      const challenge = crypto
        .createHash("sha256")
        .update(String(verifier))
        .digest("base64url");
      if (state.codes.get(code) !== challenge)
        return json(400, { error: "invalid_code" });
      state.codes.delete(code);
      const made =
        "vsd." +
        Buffer.from("user_mock").toString("base64url") +
        "." +
        crypto.randomBytes(8).toString("hex") +
        "." +
        crypto.randomBytes(32).toString("hex");
      state.keys.add(made);
      return json(200, { key: made, ...profile() });
    }
    if (!url.pathname.startsWith("/api/desktop/")) return json(404, {});
    if (!state.keys.has(key)) return json(401, { error: "unauthorized" });
    if (url.pathname === "/api/desktop/me") return json(200, profile());
    if (url.pathname === "/api/desktop/session" && req.method === "DELETE") {
      if (options.revokeFails) return json(503, { error: "Unavailable" });
      state.keys.delete(key);
      return json(200, { ok: true });
    }
    if (url.pathname === "/api/desktop/transcribe")
      return json(200, { text: state.heard || options.heard || "scroll down" });
    if (url.pathname === "/api/desktop/chat/completions") {
      if (state.status !== 200)
        return json(state.status, { error: "mock", code: state.code });
      const sent = JSON.parse(body);
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
      // The real route refuses anything but the conversation.
      if (
        sent.tools ||
        !["macOS", "Windows", "Linux"].includes(sent.platform) ||
        sent.messages.some((m) => m.role === "system")
      )
        return json(400, { error: "Bad request" });
      const next = state.script.shift() ?? "Done.";
      state.tokens = Math.max(0, state.tokens - (sent.fast ? 2 : 1));
      // A script entry is an answer, a list of steps, or { say, steps }.
      const steps = Array.isArray(next) ? next : next.steps;
      const message =
        typeof next === "string"
          ? { role: "assistant", content: next }
          : {
              role: "assistant",
              content: next.say || "",
              tool_calls: [
                {
                  id: "call_" + crypto.randomBytes(4).toString("hex"),
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({ steps }),
                  },
                },
              ],
            };
      return json(200, { choices: [{ message }] });
    }
    json(404, {});
  });
  return {
    state,
    server,
    listen: (port = 0) =>
      new Promise((resolve) =>
        server.listen(port, "127.0.0.1", () =>
          resolve("http://127.0.0.1:" + server.address().port),
        ),
      ),
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}
module.exports = { mock };
if (require.main === module)
  mock({
    script: [
      [{ action: "label", x: 500, y: 300, text: "Here it is" }],
      "I pointed to it for you.",
    ],
  })
    .listen(Number(process.env.PORT) || 8787)
    .then((origin) => console.log("Mock Viato running at " + origin));
