const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  Pairing,
  profile,
  me,
  revoke,
  storeKey,
  readKey,
  keyPattern,
} = require("../app/account");
const { mock } = require("../scripts/mock-viato");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from("enc:" + s),
  decryptString: (b) => b.toString().replace(/^enc:/, ""),
};
const key =
  "vsd." +
  Buffer.from("user_1").toString("base64url") +
  "." +
  "a".repeat(16) +
  "." +
  "b".repeat(64);

test("signing in opens Viato in the browser and trades the code for a device key", async () => {
  const server = mock();
  const origin = await server.listen();
  let opened;
  const pairing = new Pairing({
    origin,
    open: async (url) => {
      opened = new URL(url);
      // The browser: Viato approves and redirects back to this computer.
      await fetch(url, { redirect: "follow" });
    },
  });
  try {
    const result = await pairing.start(5000);
    assert.match(result.key, keyPattern);
    assert.equal(result.profile.agent, "Ada");
    assert.equal(result.profile.tokens, 12480);
    assert.equal(opened.origin, origin);
    assert.equal(opened.pathname, "/desktop/connect");
    // Only the hash of the verifier ever leaves the app in the browser.
    assert.match(opened.searchParams.get("challenge"), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(opened.searchParams.get("verifier"), null);
    const sent = JSON.parse(
      server.state.requests.find((r) => r.path === "/api/desktop/token").body,
    );
    assert.equal(
      crypto.createHash("sha256").update(sent.verifier).digest("base64url"),
      opened.searchParams.get("challenge"),
    );
    assert.equal((await me(result.key, fetch, origin)).agent, "Ada");
    await revoke(result.key, fetch, origin);
    assert.equal(await me(result.key, fetch, origin), null);
  } finally {
    server.close();
  }
});

test("a callback with the wrong state is refused and sign-in keeps waiting", async () => {
  const server = mock();
  const origin = await server.listen();
  const pairing = new Pairing({
    origin,
    open: async (url) => {
      const port = new URL(url).searchParams.get("port");
      const forged = await fetch(
        `http://127.0.0.1:${port}/callback?code=${"x".repeat(30)}&state=${"y".repeat(22)}`,
      );
      assert.equal(forged.status, 400);
      assert.equal((await fetch(`http://127.0.0.1:${port}/other`)).status, 404);
    },
  });
  try {
    await assert.rejects(pairing.start(400), /timed out/);
  } finally {
    server.close();
  }
});

test("cancelling ends a pending sign-in", async () => {
  const pairing = new Pairing({
    origin: "http://127.0.0.1:9",
    open: async () => {},
  });
  const pending = pairing.start(5000);
  setTimeout(() => pairing.cancel(), 30);
  await assert.rejects(pending, /cancelled/);
});

test("a response that is not a Viato device key is never stored", async () => {
  const pairing = new Pairing({
    origin: "http://viato.test",
    request: async () => Response.json({ key: "sk-something-else" }),
    open: async (url) => {
      const u = new URL(url);
      await fetch(
        `http://127.0.0.1:${u.searchParams.get("port")}/callback?code=${"c".repeat(30)}&state=${u.searchParams.get("state")}`,
      );
    },
  });
  await assert.rejects(pairing.start(3000), /couldn’t finish/);
  assert.throws(() => storeKey({}, "sk-something-else", storage), /Unexpected/);
});

test("the key is kept encrypted and unreadable keys count as signed out", () => {
  const saved = storeKey({ slow: true }, key, storage);
  assert.equal(saved.slow, true);
  assert.ok(!JSON.stringify(saved).includes("b".repeat(64)));
  assert.equal(readKey(saved, storage), key);
  assert.equal(readKey({}, storage), "");
  assert.equal(
    readKey({ secret: Buffer.from("enc:garbage").toString("base64") }, storage),
    "",
  );
  assert.equal(
    readKey(saved, {
      ...storage,
      decryptString: () => {
        throw Error("locked");
      },
    }),
    "",
  );
  assert.throws(
    () => storeKey({}, key, { ...storage, isEncryptionAvailable: () => false }),
    /key store/,
  );
});

test("only known profile fields are shown, whatever the server sends", () => {
  const p = profile({
    user: { name: "J".repeat(500), email: 5 },
    agent: { name: "", ready: false },
    balance: { tokens: "12.6", unlimited: "yes" },
    extra: "<script>",
  });
  assert.equal(p.name.length, 80);
  assert.equal(p.email, "");
  assert.equal(p.agent, "Super Agent");
  assert.equal(p.ready, false);
  assert.equal(p.tokens, 13);
  assert.equal(p.unlimited, false);
  assert.equal(profile({}).tokens, null);
});
