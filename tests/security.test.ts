import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.ts";
import {
  authenticate,
  signature,
  validSignature,
  RateLimit,
  Slots,
} from "../src/security.ts";
import { target, publicAddress, pin, startProxy } from "../src/network.ts";
import { command } from "../src/runner.ts";
import { request } from "node:http";
import { generateKeyPair, SignJWT } from "jose";

test("OAuth checks signature, audience, scopes, expiry and issuer", async () => {
  const issuer = "https://auth.example";
  const c = config({
    OAUTH_ISSUER: issuer,
    OAUTH_JWKS_URL: issuer + "/keys",
    PUBLIC_BASE_URL: "https://video.example",
    SIGNING_KEY: "s".repeat(32),
  });
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const verify = authenticate(c, async () => publicKey);
  async function token(aud = c.base + "/mcp", exp = "1m", iss = issuer) {
    return (
      "Bearer " +
      (await new SignJWT({ scope: "media:read unrelated" })
        .setProtectedHeader({ alg: "ES256" })
        .setExpirationTime(exp)
        .setIssuer(iss)
        .setSubject("test-user")
        .setAudience(aud)
        .sign(privateKey))
    );
  }
  assert.deepEqual((await verify(await token()))?.scopes, ["media:read"]);
  assert.equal(await verify(await token("https://other.example")), null);
  assert.equal(await verify(await token(undefined, "-2m")), null);
  assert.equal(
    await verify(await token(undefined, "1m", "https://other.example")),
    null,
  );
  assert.equal(await verify((await token()) + "altered"), null);
});

test("unsafe config fails closed, secrets and file access are scoped", async () => {
  for (const env of [
    { DOWNLOADS_TTL_MINUTES: "-1" },
    { HOST: "0.0.0.0" },
    { API_KEYS: "{}" },
    {
      API_KEYS: JSON.stringify({ user: " ".repeat(32) }),
      SIGNING_KEY: "a".repeat(32),
    },
    { MAX_FILE_MB: "0" },
    { PUBLIC_BASE_URL: "http://public.example" },
  ])
    assert.throws(() => config(env));
  const key = "k".repeat(32);
  const auth = authenticate(
    config({
      API_KEYS: JSON.stringify({ viewer: key }),
      SIGNING_KEY: "s".repeat(32),
    }),
  );
  assert.equal(await auth(), null);
  assert.equal(await auth("Bearer unknown"), null);
  const who = await auth("Bearer " + key);
  assert.equal(who?.id, "key:viewer");
  assert.ok(!who?.scopes.includes("media:admin"));
  const exp = Date.now() + 60000,
    sig = signature(key, "a", "alice", exp);
  assert.ok(validSignature(key, "a", "alice", exp, sig));
  assert.ok(!validSignature(key, "a", "bob", exp, sig));
  assert.ok(
    !validSignature(key, "a", "alice", 1, signature(key, "a", "alice", 1)),
  );
});
test("network policy checks URLs and all resolver answers", async () => {
  for (const addr of [
    "::1",
    "127.0.0.1",
    "::ffff:192.168.7.1",
    "10.1.0.1",
    "169.254.1.1",
    "fc00::1",
    "0.0.0.0",
  ])
    assert.equal(publicAddress(addr), false);
  assert.ok(publicAddress("8.8.8.8"));
  for (const s of [
    "file:///example",
    "https://localhost:5050",
    "http://user@media.example",
    "https://media.example/path with space",
    "https://media.example/line\nbreak",
    "https://media.example\\file",
  ])
    assert.throws(() => target(s));
  assert.throws(() => target("https://media.example", ["approved.example"]));
  await assert.rejects(pin(target("http://127.0.0.1")));
  const proxy = await startProxy([]);
  try {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const u = new URL(proxy.url);
      request(
        {
          hostname: u.hostname,
          port: u.port,
          path: "http://127.0.0.1/",
          headers: {
            "Proxy-Authorization":
              "Basic " +
              Buffer.from(u.username + ":" + u.password).toString("base64"),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      )
        .on("error", reject)
        .end();
    });
    assert.equal(status, 403);
  } finally {
    proxy.close();
  }
});
test("rate and concurrency limits recover", async () => {
  const rate = new RateLimit();
  assert.equal(rate.allow("u", 1, 0), true);
  assert.equal(rate.allow("u", 1, 1), false);
  assert.equal(rate.allow("u", 1, 60000), true);
  const slots = new Slots();
  await slots.run(1, async () => {
    await assert.rejects(slots.run(1, async () => true));
  });
  assert.equal(slots.active, 0);
});
test("media processes use an isolated environment", async () => {
  const output = await command(
    process.execPath,
    [
      "-e",
      "console.log(JSON.stringify([process.env.PYTHONNOUSERSITE,process.env.PYTHONSAFEPATH,process.env.HF_HUB_OFFLINE,process.env.SIGNING_KEY,process.env.NODE_OPTIONS]))",
    ],
    { timeout: 5000 },
  );
  assert.deepEqual(JSON.parse(output), ["1", "1", "1", null, null]);
});
test("missing binary, timeout and cancellation do not expose stderr", async () => {
  await assert.rejects(
    command("missing-mcp-binary-test", [], { timeout: 1000 }),
    { code: "DEPENDENCY_MISSING" },
  );
  await assert.rejects(
    command(process.execPath, ["-e", "setTimeout(()=>{},5000)"], {
      timeout: 100,
    }),
    { code: "TIMEOUT" },
  );
  const controller = new AbortController();
  const task = command(process.execPath, ["-e", "setTimeout(()=>{},5000)"], {
    timeout: 4000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(task, { code: "CANCELLED" });
});
