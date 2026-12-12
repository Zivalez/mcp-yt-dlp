import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { parseEnv } from "node:util";
import { once } from "node:events";
import { createApp } from "../src/app.ts";
import { config } from "../src/config.ts";
import { verify } from "../scripts/verify.ts";
const cli = resolve("scripts/cli.ts");
for (const mode of ["local", "docker", "remote"]) {
  test(
    "setup preserves " + mode + " settings and verify checks MCP",
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "setup-"));

      const run = (...args: string[]) =>
        JSON.parse(
          execFileSync(
            process.execPath,
            [cli, "setup", "--json", "--mode", mode, ...args],
            {
              cwd: root,
              encoding: "utf8",
              stdio: "pipe",
              env: { SystemRoot: process.env.SystemRoot },
            },
          ),
        );
      if (mode === "remote") {
        assert.throws(() => run("--origin", "http://example.org"));
        assert.throws(() =>
          run("--origin", "https://example.org/\nSIGNING_KEY=a"),
        );
      }
      const args =
        mode === "remote" ? ["--origin", "https://video.example.org"] : [];
      assert.equal(run(...args).details.config, "created");
      const contents = await readFile(join(root, ".env"), "utf8");
      const env = parseEnv(contents);
      const repeat = run(...args);
      assert.equal(repeat.details.config, "preserved");
      assert.equal(await readFile(join(root, ".env"), "utf8"), contents);
      assert.throws(() => run(...args, "--port", "4001"));
      const c = config({
        ...env,
        DOWNLOADS_DIR: root,
        YTDLP_BIN: process.env.YTDLP_BIN,
      });
      assert.equal(c.remote, mode !== "local");
      if (c.remote)
        assert.ok(
          c.keys.user !== c.keys.admin &&
            !JSON.stringify(repeat).includes(c.keys.user),
        );
      const app = await createApp(c);
      const server = app.app.listen(0, "127.0.0.1");
      t.after(async () => {
        server.close();
        server.closeAllConnections();
        await app.close();
        await rm(root, { force: true, recursive: true });
      });
      await once(server, "listening");
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      const base = "http://127.0.0.1:" + addr.port;
      c.hosts.add(new URL(base).host);
      const checks = {};
      assert.equal(
        await verify(base, c.remote, c.keys.user, checks),
        c.remote ? 22 : 23,
      );
      assert.ok(Object.values(checks).every(Boolean), JSON.stringify(checks));
      if (c.remote) await assert.rejects(verify(base, true, "invalid", {}));
    },
  );
}
