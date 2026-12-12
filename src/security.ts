import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Config, Principal } from "./config.ts";
import { local, scopes } from "./config.ts";
import { Fault } from "./errors.ts";

const hash = (s: string) => createHash("sha256").update(s).digest();
const equal = (a: string, b: string) => timingSafeEqual(hash(a), hash(b));
export function authenticate(c: Config, verifyKey?: JWTVerifyGetKey) {
  const jwks =
    verifyKey ??
    (c.OAUTH_JWKS_URL
      ? createRemoteJWKSet(new URL(c.OAUTH_JWKS_URL), { timeoutDuration: 5000 })
      : null);
  return async (header?: string): Promise<Principal | null> => {
    if (!c.remote) return local;
    const token = header?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token) return null;
    for (const [id, key] of Object.entries(c.keys)) {
      if (equal(token, key))
        return {
          id: "key:" + id,
          scopes:
            id === "admin" ? [...scopes] : ["media:read", "media:download"],
        };
    }
    if (jwks) {
      try {
        const { payload } = await jwtVerify(token, jwks, {
          issuer: c.OAUTH_ISSUER,
          audience: c.base + "/mcp",
          requiredClaims: ["exp", "sub"],
          algorithms: ["RS256", "ES256", "EdDSA"],
        });
        if (payload.sub && typeof payload.scope === "string")
          return {
            id:
              "oauth:" + hash(payload.iss + "\0" + payload.sub).toString("hex"),
            scopes: payload.scope
              .split(" ")
              .filter((x) => scopes.some((s) => s === x)),
          };
      } catch {
        return null;
      }
    }
    return null;
  };
}
export function signature(
  key: string,
  id: string,
  owner: string,
  expires: number,
) {
  return createHmac("sha256", key)
    .update(JSON.stringify([id, owner, expires]))
    .digest("base64url");
}
export function validSignature(
  key: string,
  id: string,
  owner: string,
  expires: number,
  sig: unknown,
) {
  return (
    typeof sig === "string" &&
    expires > Date.now() &&
    equal(sig, signature(key, id, owner, expires))
  );
}
export class RateLimit {
  #users = new Map<string, { until: number; n: number }>();
  allow(id: string, limit: number, now = Date.now()) {
    const old = this.#users.get(id);
    if (old && now < old.until) return ++old.n <= limit;
    if (this.#users.size >= 5000) {
      for (const [k, v] of this.#users)
        if (now >= v.until) this.#users.delete(k);
      if (this.#users.size >= 5000) return false;
    }
    this.#users.set(id, { until: now + 60000, n: 1 });
    return true;
  }
}
export class Slots {
  active = 0;
  async run<T>(limit: number, fn: () => Promise<T>) {
    if (this.active >= limit)
      throw new Fault(
        "BUSY",
        "Metadata workers busy. Try again shortly.",
        true,
      );
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
    }
  }
}
