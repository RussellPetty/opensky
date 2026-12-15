const http = require("node:http");
const crypto = require("node:crypto");
const os = require("node:os");
const { viatoOrigin } = require("./origin");
const { keyHeader } = require("./super-agent");

// Sign-in happens in the browser, where the person is already signed in to
// Viato. The app never sees a password.
//
// 1. The app keeps a random verifier and sends only its SHA-256 to the page.
// 2. After the person approves, Viato redirects to this computer with a
//    short-lived code. The code alone is useless.
// 3. The app trades the code plus the verifier for a key for this device.
const keyPattern = /^vsd\.[A-Za-z0-9_-]{1,200}\.[a-f0-9]{16}\.[a-f0-9]{64}$/;
const encode = (bytes) => bytes.toString("base64url");
const deviceName = () =>
  (os.hostname() || "This computer").replace(/\.local$/, "").slice(0, 60);
const platformName = () =>
  ({ darwin: "Mac", win32: "Windows", linux: "Linux" })[process.platform] ||
  "Computer";

// The page the browser lands on. Sign-in is not finished at this point: the
// app still has to exchange the code, so the page never claims success.
function finished(ok, origin) {
  const title = ok ? "Go back to Viato Desktop" : "That didn’t work";
  const detail = ok
    ? "Your browser’s part is done. Viato Desktop is finishing sign-in; you can close this tab."
    : "Go back to Viato Desktop and choose Sign in again.";
  const color = ok ? "#21BD71" : "#D64545";
  const mark = ok
    ? '<path d="M7 12.5l3.5 3.5L17 9"/>'
    : '<path d="M8 8l8 8M16 8l-8 8"/>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Viato Desktop</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 Outfit,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1A1A1A;background:linear-gradient(160deg,#BFEFF5 0%,#D9F5E6 45%,#fff 100%)}
main{background:#fff;border:1px solid rgba(0,0,0,.08);border-radius:20px;box-shadow:0 12px 40px rgba(0,0,0,.1);padding:40px 44px;max-width:380px;text-align:center}
i{display:grid;place-items:center;width:56px;height:56px;border-radius:50%;background:${color};margin:0 auto 20px}
svg{width:28px;height:28px;fill:none;stroke:#fff;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
h1{font-size:22px;margin:0 0 8px;letter-spacing:-.01em}p{margin:0;color:#5C6970}
a{display:inline-block;margin-top:22px;color:#157A5E;font-weight:600;text-decoration:none}
</style></head><body><main><i><svg viewBox="0 0 24 24">${mark}</svg></i>
<h1>${title}</h1><p>${detail}</p><a href="${origin}/super-agent">Open Viato</a></main></body></html>`;
}

const statePattern = /^[A-Za-z0-9_-]{22}$/;
class Pairing {
  constructor({ open, request = fetch, origin = viatoOrigin() }) {
    Object.assign(this, { open, request, origin });
  }
  // Ends the attempt in progress, wherever it is: waiting for the browser or
  // exchanging the code. A cancelled attempt can never sign anyone in.
  cancel(reason = "Sign-in cancelled.") {
    this.current?.abort(Error(reason));
    this.current = null;
  }
  // Resolves with { key, profile } once the browser hands back a code.
  async start(timeout = 300000) {
    this.cancel();
    const attempt = (this.current = new AbortController());
    const { signal } = attempt;
    const verifier = encode(crypto.randomBytes(32));
    const challenge = encode(
      crypto.createHash("sha256").update(verifier).digest(),
    );
    const state = encode(crypto.randomBytes(16));
    const server = http.createServer();
    let timer;
    try {
      const code = await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        timer = setTimeout(
          () => reject(Error("Sign-in timed out. Try again.")),
          timeout,
        );
        server.on("error", () =>
          reject(Error("Couldn’t start sign-in on this computer.")),
        );
        server.on("request", (req, res) => {
          const html = (status, ok) => {
            res.writeHead(status, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff",
            });
            res.end(finished(ok, this.origin));
          };
          try {
            const port = server.address()?.port;
            // Only a browser that was sent to this exact address is answered.
            if (
              req.method !== "GET" ||
              !["127.0.0.1:" + port, "localhost:" + port].includes(
                req.headers.host,
              )
            ) {
              res.writeHead(404).end();
              return;
            }
            const url = new URL(req.url, "http://127.0.0.1");
            if (url.pathname !== "/callback") {
              res.writeHead(404).end();
              return;
            }
            const got = url.searchParams.get("state") || "";
            const value = url.searchParams.get("code") || "";
            const match =
              statePattern.test(got) &&
              crypto.timingSafeEqual(Buffer.from(got), Buffer.from(state));
            if (!match || !/^[A-Za-z0-9._-]{20,2000}$/.test(value)) {
              html(400, false);
              return;
            }
            html(200, true);
            resolve(value);
          } catch {
            if (!res.headersSent) res.writeHead(400);
            res.end();
          }
        });
        server.listen(0, "127.0.0.1", () => {
          // Cancelled before the port was ready: no browser tab is opened.
          if (signal.aborted) return;
          const query = new URLSearchParams({
            challenge,
            state,
            port: String(server.address().port),
            device: deviceName(),
            platform: platformName(),
          });
          Promise.resolve(
            this.open(this.origin + "/desktop/connect?" + query),
          ).catch(() => reject(Error("Couldn’t open your browser.")));
        });
      });
      const res = await this.request(this.origin + "/api/desktop/token", {
        method: "POST",
        redirect: "error",
        // Not cancellable: once the code is sent, Viato may issue a key, and
        // the app must see it to hand it back if sign-in was cancelled.
        signal: AbortSignal.timeout(20000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, verifier }),
      });
      const body = await res.json().catch(() => null);
      if (signal.aborted) {
        // Cancelled while the exchange was in flight: hand the key straight back.
        if (keyPattern.test(body?.key || ""))
          revoke(body.key, this.request, this.origin);
        throw signal.reason;
      }
      if (!res.ok || !keyPattern.test(body?.key || ""))
        throw Error("Viato couldn’t finish signing you in. Try again.");
      return { key: body.key, profile: profile(body) };
    } catch (e) {
      throw signal.aborted ? signal.reason : e;
    } finally {
      clearTimeout(timer);
      // A newer attempt may already own the handle. Leave it alone.
      if (this.current === attempt) this.current = null;
      // Let the page finish loading before the port closes.
      setTimeout(() => {
        server.close();
        server.closeAllConnections?.();
      }, 1500).unref();
    }
  }
}

const text = (value, max) =>
  typeof value === "string" ? value.slice(0, max) : "";
// Only the fields the app shows. Never trust the shape of a response.
function profile(body) {
  const tokens = Number(body?.balance?.tokens);
  return {
    name: text(body?.user?.name, 80),
    email: text(body?.user?.email, 120),
    agent: text(body?.agent?.name, 60) || "Super Agent",
    // Only an explicit yes counts: no agent means no desktop requests.
    ready: body?.agent?.ready === true,
    tokens: Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : null,
    unlimited: body?.balance?.unlimited === true,
    checked: Date.now(),
  };
}

async function me(key, request = fetch, origin = viatoOrigin()) {
  const res = await request(origin + "/api/desktop/me", {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: { [keyHeader]: key },
  });
  if (res.status === 401) return null;
  if (!res.ok) throw Error("Couldn’t reach Viato.");
  return profile(await res.json());
}
// Revoke this device's key on the server. Returns whether Viato confirmed it,
// so the app can say when a computer is still signed in on the server.
async function revoke(key, request = fetch, origin = viatoOrigin()) {
  try {
    const res = await request(origin + "/api/desktop/session", {
      method: "DELETE",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { [keyHeader]: key },
    });
    // 401 means the key is already invalid, which is the outcome wanted.
    return res.ok || res.status === 401;
  } catch {
    return false;
  }
}

// The key is encrypted by the operating system for this user and kept in the
// app's preferences file. The server that issued it is encrypted with it, and
// a key is only ever sent back to that server.
function storeKey(config, key, storage, origin = viatoOrigin()) {
  if (!keyPattern.test(key)) throw Error("Unexpected sign-in response.");
  if (!storage.isEncryptionAvailable())
    throw Error(
      "Unlock your system key store, then sign in again. Viato Desktop keeps your sign-in there.",
    );
  const { secretOrigin, ...rest } = config;
  return {
    ...rest,
    secret: storage
      .encryptString(JSON.stringify({ v: 1, origin, key }))
      .toString("base64"),
  };
}
function readKey(config, storage, origin = viatoOrigin()) {
  if (!config.secret) return "";
  try {
    const saved = JSON.parse(
      storage.decryptString(Buffer.from(config.secret, "base64")),
    );
    return saved?.v === 1 &&
      saved.origin === origin &&
      keyPattern.test(saved.key)
      ? saved.key
      : "";
  } catch {
    return "";
  }
}
module.exports = {
  Pairing,
  profile,
  me,
  revoke,
  storeKey,
  readKey,
  keyPattern,
  deviceName,
};
