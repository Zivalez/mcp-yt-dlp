import { z } from "zod";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { ensure } from "./errors.ts";
const positive = (def: number, max: number) =>
  z.coerce.number().int().positive().max(max).default(def);
const localYtdlp = resolve(
  process.platform === "win32"
    ? ".venv/Scripts/yt-dlp.exe"
    : ".venv/bin/yt-dlp",
);
const fields = z.object({
  WHISPER_MODEL_DIR: z.string().min(1).optional(),
  WHISPER_PYTHON: z.string().min(1).optional(),
  WORKER_THREADS: z.enum(["true", "false"]).default("false"),
  S3_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .optional(),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default("us-east-1"),
  PORT: positive(3000, 65535),
  HOST: z.enum(["127.0.0.1", "0.0.0.0"]).default("127.0.0.1"),
  PUBLIC_BASE_URL: z.url().optional(),
  ALLOWED_ORIGINS: z.string().default(""),
  DOWNLOADS_DIR: z.string().trim().min(1).default("./downloads"),
  DOWNLOADS_TTL_MINUTES: positive(120, 10080),
  YTDLP_BIN: z
    .string()
    .trim()
    .min(1)
    .default(existsSync(localYtdlp) ? localYtdlp : "yt-dlp"),
  YTDLP_TIMEOUT_MS: positive(60000, 300000),
  YTDLP_MAX_BUFFER: positive(32 * 1024 * 1024, 64 * 1024 * 1024),
  DOWNLOAD_TIMEOUT_MS: positive(600000, 7200000),
  MAX_FILE_MB: positive(500, 10240),
  MIN_FREE_MB: positive(256, 102400),
  MAX_STORAGE_MB: positive(2048, 1024000),
  MAX_DOWNLOADS: positive(1, 8),
  MAX_QUEUE: positive(10, 200),
  MAX_METADATA: positive(2, 16),
  MAX_SESSIONS: positive(100, 1000),
  SESSION_IDLE_MINUTES: positive(30, 1440),
  REQUESTS_PER_MINUTE: positive(120, 5000),
  API_KEYS: z.string().optional(),
  SIGNING_KEY: z.string().min(32).optional(),
  OAUTH_ISSUER: z.url().optional(),
  OAUTH_JWKS_URL: z.url().optional(),
  YTDLP_COOKIES: z.string().optional(),
  YTDLP_COOKIES_CONTENT: z.string().optional(),
  LEGACY_SSE: z.enum(["true", "false"]).default("true"),
  ALLOWED_MEDIA_HOSTS: z.string().default(""),
  METADATA_CACHE_SECONDS: positive(30, 300),
});
export const scopes = ["media:read", "media:download", "media:admin"] as const;
export type Principal = { id: string; scopes: string[] };
export const local: Principal = { id: "local", scopes: [...scopes] };
const list = (s: string) =>
  s
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
export function config(env: NodeJS.ProcessEnv = process.env) {
  const parsed = fields.safeParse({
    ...env,
    OAUTH_ISSUER: env.OAUTH_ISSUER || undefined,
    OAUTH_JWKS_URL: env.OAUTH_JWKS_URL || undefined,
  });
  if (!parsed.success)
    throw new Error(
      "Invalid configuration: " +
        parsed.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  const c = parsed.data;
  if (c.S3_ENDPOINT) {
    const endpoint = new URL(c.S3_ENDPOINT);
    ensure(
      endpoint.protocol === "https:" ||
        (endpoint.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(endpoint.hostname)),
      "CONFIG",
      "Use HTTPS for S3.",
    );
  }
  const base = new URL(c.PUBLIC_BASE_URL ?? "http://localhost:" + c.PORT);
  ensure(
    ["http:", "https:"].includes(base.protocol) &&
      base.href === base.origin + "/",
    "CONFIG",
    "PUBLIC_BASE_URL must be an origin.",
  );
  const keys: Record<string, string> = c.API_KEYS
    ? z
        .record(
          z.string().regex(/^[a-zA-Z0-9_-]{1,50}$/),
          z
            .string()
            .min(32)
            .regex(/^[!-~]+$/),
        )
        .parse(JSON.parse(c.API_KEYS))
    : {};
  const count = Object.keys(keys).length;
  ensure(
    !c.API_KEYS || count > 0,
    "CONFIG",
    "Provide an API key or remove API_KEYS.",
  );
  ensure(
    new Set(Object.values(keys)).size === count,
    "CONFIG",
    "Duplicate API keys.",
  );
  const remote = !!count || !!c.OAUTH_ISSUER;
  if (c.SIGNING_KEY)
    ensure(
      !Object.values(keys).includes(c.SIGNING_KEY),
      "CONFIG",
      "Use separate signing and API keys.",
    );
  if (c.OAUTH_ISSUER || c.OAUTH_JWKS_URL) {
    ensure(
      c.OAUTH_ISSUER?.startsWith("https://") &&
        c.OAUTH_JWKS_URL?.startsWith("https://") &&
        base.protocol === "https:",
      "CONFIG",
      "OAuth requires HTTPS issuer, JWKS and public origin.",
    );
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  ensure(
    (loopback && c.HOST === "127.0.0.1") || remote,
    "CONFIG",
    "Remote binding or public URLs require authentication.",
  );
  ensure(
    loopback || base.protocol === "https:",
    "CONFIG",
    "Use HTTPS for public access.",
  );
  ensure(
    !remote || c.SIGNING_KEY,
    "CONFIG",
    "Configure a strong SIGNING_KEY for authenticated deployments.",
  );
  const cookies =
    c.YTDLP_COOKIES_CONTENT ||
    (c.YTDLP_COOKIES ? readFileSync(c.YTDLP_COOKIES, "utf8") : undefined);
  ensure(
    !cookies || (!c.OAUTH_ISSUER && count <= 1),
    "CONFIG",
    "Shared cookies are disabled in multi-user mode.",
  );
  ensure(
    !env.YTDLP_EXTRA_ARGS,
    "CONFIG",
    "Remove legacy YTDLP_EXTRA_ARGS. Only supported options are enabled.",
  );
  ensure(
    c.MAX_STORAGE_MB >= c.MAX_FILE_MB,
    "CONFIG",
    "MAX_STORAGE_MB must cover a complete file.",
  );
  const origins = list(c.ALLOWED_ORIGINS);
  ensure(
    origins.every((s) => new URL(s).origin === s),
    "CONFIG",
    "Specify exact allowed origins.",
  );
  return {
    ...c,
    base: base.origin,
    origins: new Set([
      base.origin,
      ...origins,
      ...(loopback
        ? ["http://127.0.0.1:" + c.PORT, "http://localhost:" + c.PORT]
        : []),
    ]),
    hosts: new Set([base.host, "localhost:" + c.PORT, "127.0.0.1:" + c.PORT]),
    keys,
    remote,
    cookies,
    secret: c.SIGNING_KEY ?? randomBytes(32).toString("hex"),
    allowedMedia: list(c.ALLOWED_MEDIA_HOSTS),
    root: resolve(c.DOWNLOADS_DIR),
    ttl: c.DOWNLOADS_TTL_MINUTES * 60000,
    rt: {
      bin: c.YTDLP_BIN,
      threads: c.WORKER_THREADS === "true",
      model: c.WHISPER_MODEL_DIR ? resolve(c.WHISPER_MODEL_DIR) : undefined,
      python:
        c.WHISPER_PYTHON ??
        (existsSync(localYtdlp)
          ? resolve(
              localYtdlp,
              "..",
              process.platform === "win32" ? "python.exe" : "python",
            )
          : "python3"),
      timeout: c.YTDLP_TIMEOUT_MS,
      buffer: c.YTDLP_MAX_BUFFER,
      downloadTimeout: c.DOWNLOAD_TIMEOUT_MS,
      maxBytes: c.MAX_FILE_MB * 1048576,
    },
  };
}
export type Config = ReturnType<typeof config>;
