import { randomBytes } from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  constants,
  accessSync,
  statfsSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import { spawnSync } from "node:child_process";
import { parseArgs, parseEnv } from "node:util";
import { createInterface } from "node:readline/promises";

const command = process.argv[2];
const checks: Record<string, boolean> = {};
const details: Record<string, string | number | boolean> = {};
let hint = "Check the command and options.";
let json = process.argv.includes("--json");
const secret = () => randomBytes(32).toString("hex");
function requireCheck(name: string, ok: boolean, message: string) {
  checks[name] = ok;
  if (!ok) {
    hint = message;
    throw new Error(name);
  }
}
function installed(bin: string, ...args: string[]) {
  return (
    spawnSync(bin, args, { timeout: 15000, windowsHide: true, stdio: "ignore" })
      .status === 0
  );
}
async function available(port: number) {
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}
async function run() {
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: {
      mode: { type: "string", default: "local" },
      origin: { type: "string" },
      port: { type: "string" },
      json: { type: "boolean" },
      interactive: { type: "boolean" },
    },
  });
  json = !!values.json;
  if (values.interactive) {
    requireCheck(
      "interactive",
      command === "setup" && !json && !!process.stdin.isTTY,
      "Use interactive setup in a terminal without --json.",
    );
    const prompt = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      values.mode =
        (
          await prompt.question("Install mode (local, docker, remote) [local] ")
        ).trim() || "local";
      values.port = (await prompt.question("Port [3000] ")).trim() || "3000";
      if (values.mode === "remote")
        values.origin = (await prompt.question("Public HTTPS origin ")).trim();
    } finally {
      prompt.close();
    }
  }
  const mode = values.mode!;
  requireCheck(
    "options",
    ["local", "docker", "remote"].includes(mode) &&
      ["setup", "verify", "doctor"].includes(command) &&
      (!values.origin || mode === "remote") &&
      (command === "setup" || !values.port),
    "Use --mode local, docker or remote. Only setup accepts --port.",
  );
  details.mode = mode;
  const file = ".env";
  const existing = existsSync(file);
  hint = "Check .env permissions and syntax.";
  const saved = existing ? parseEnv(readFileSync(file, "utf8")) : {};
  const env = { ...saved, ...process.env };
  const port = Number(values.port ?? env.PORT ?? 3000);
  requireCheck(
    "portNumber",
    Number.isInteger(port) && port > 0 && port <= 65535,
    "Choose a port between 1 and 65535.",
  );
  details.port = port;
  let base = values.origin ?? env.PUBLIC_BASE_URL ?? "http://localhost:" + port;
  if (mode === "remote") {
    hint = "Provide --origin https://your-domain.example without a path.";
    const url = new URL(base);
    requireCheck(
      "https",
      url.protocol === "https:" &&
        (base === url.origin || base === url.origin + "/") &&
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
      hint,
    );
    base = url.origin;
  }
  if (command === "setup") {
    if (existing) {
      details.config = "preserved";
      requireCheck(
        "matches",
        Number(saved.PORT ?? 3000) === port &&
          (!values.origin || saved.PUBLIC_BASE_URL === base) &&
          (mode === "local" ||
            (!!(saved.API_KEYS || saved.OAUTH_ISSUER) && !!saved.SIGNING_KEY)),
        "Existing .env preserved. Review the port, origin and authentication.",
      );
      return;
    }
    hint = "Could not create .env. Check folder permissions.";
    const lines = [
      "PORT=" + port,
      "HOST=127.0.0.1",
      "PUBLIC_BASE_URL=" +
        (mode === "remote" ? base : "http://localhost:" + port),
    ];
    if (mode !== "local")
      lines.push(
        "API_KEYS='" +
          JSON.stringify({ admin: secret(), user: secret() }) +
          "'",
        "SIGNING_KEY=" + secret(),
      );
    writeFileSync(file, lines.join("\n") + "\n", { flag: "wx", mode: 0o600 });
    details.config = "created";
    return;
  }
  hint = "Check .env, credentials and installed Node packages.";
  const { config } = await import("../src/config.ts");
  const c = config(mode === "local" ? env : { ...env, HOST: "0.0.0.0" });
  if (mode === "remote")
    requireCheck(
      "origin",
      c.base === base,
      "The requested origin must match PUBLIC_BASE_URL.",
    );
  checks.configuration = true;
  if (command === "verify") {
    hint = "Check the server, credentials, and port.";
    const { verify } = await import("./verify.ts");
    const result = await verify(
      "http://127.0.0.1:" + port,
      c.remote,
      env.MCP_TOKEN ?? c.keys.user ?? c.keys.admin ?? Object.values(c.keys)[0],
      checks,
    );
    details.tools = result;
    return;
  }
  details.platform = process.platform;
  details.node = process.versions.node;
  const [major, minor] = process.versions.node.split(".").map(Number);
  checks.node = major > 24 || (major === 24 && minor >= 11);
  checks.portFree = await available(port);
  if (mode === "local") {
    checks.uv = installed("uv", "--version");
    checks.python = installed(
      c.rt.python,
      "-c",
      "import sys;sys.exit(sys.version_info < (3,11))",
    );
    checks.ytDlp = installed(c.rt.bin, "--ignore-config", "--version");
    const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    });
    checks.ffmpeg =
      encoders.status === 0 && /\blibx264\b/.test(encoders.stdout);
    checks.ffprobe = installed("ffprobe", "-version");
    let root = c.root;
    while (!existsSync(root) && dirname(root) !== root) root = dirname(root);
    try {
      accessSync(root, constants.W_OK);
      const fs = statfsSync(root);
      checks.storage =
        statSync(root).isDirectory() &&
        fs.bavail * fs.bsize >= c.MIN_FREE_MB * 1048576;
    } catch {
      checks.storage = false;
    }
    if (c.rt.model)
      checks.whisper =
        existsSync(join(c.rt.model, "model.bin")) &&
        installed(c.rt.python, "-c", "import faster_whisper");
  } else {
    checks.docker = installed("docker", "info");
    checks.compose = installed("docker", "compose", "config", "--quiet");
  }
  details.storage = c.S3_BUCKET ? "S3" : "local";
  details.workers = c.rt.threads;
  details.transcription = !!c.rt.model;
  hint =
    "Check failed requirements. If the server is already running, use verify.";
}
try {
  await run();
} catch {
  process.exitCode = 1;
}
const ok = !process.exitCode && Object.values(checks).every(Boolean);
if (!ok) process.exitCode = 1;
const result = {
  status: ok ? "ok" : "failed",
  checks,
  details,
  ...(ok ? {} : { hint }),
};
if (json) console.log(JSON.stringify(result));
else {
  for (const [name, value] of Object.entries(checks))
    console.log(value ? "PASS" : "FAIL", name);
  for (const [key, value] of Object.entries(details)) console.log(key, value);
  console.log(ok ? "Done." : hint);
}
