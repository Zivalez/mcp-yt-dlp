import express from "express";
import { fileURLToPath } from "node:url";
import { catalog, invoke } from "./tools.ts";
import { createServer } from "node:http";
import { once } from "node:events";
import { access, constants } from "node:fs/promises";
import { config, scopes, type Config } from "./config.ts";
import { command, download, inspect } from "./runner.ts";
import { checkSpace, storage, jobName } from "./files.ts";
import { authenticate, RateLimit, Slots } from "./security.ts";
import { startProxy, subtitleBody, thumbnail } from "./network.ts";
import { Jobs } from "./jobs.ts";
import { Library } from "./library.ts";
import { protocol } from "./protocol.ts";
import manifest from "../package.json" with { type: "json" };

type Adapters = {
  worker?: typeof download;
  extract?: typeof inspect;
  fetch?: typeof subtitleBody;
};
export async function createApp(c: Config, adapters: Adapters = {}) {
  const root = await storage(c.root);
  const proxy = await startProxy(c.allowedMedia);
  const rt = { ...c.rt, proxy: proxy.url };
  let jobs: Jobs;
  try {
    jobs = await Jobs.open(c, root, rt, adapters.worker);
  } catch (e) {
    proxy.close();
    throw e;
  }
  const library = new Library(c, rt, adapters.extract, adapters.fetch);
  const versions: Record<string, string> = { node: process.version };
  const metrics = { calls: 0, errors: 0 };
  let ready = false,
    closing = false,
    checking = false;
  async function check() {
    if (checking) return;
    checking = true;
    try {
      await access(root, constants.W_OK);
      await checkSpace(root, c.MIN_FREE_MB * 1048576);
      await Promise.all(
        [
          [rt.bin, "ytdlp"],
          ["ffmpeg", "ffmpeg"],
          ["ffprobe", "ffprobe"],
        ].map(async ([bin, name]) => {
          const v = await command(
            bin,
            name === "ytdlp" ? ["--ignore-config", "--version"] : ["-version"],
            { timeout: 8000, buffer: 65536 },
          );
          versions[name] = v.split(/\r?\n/)[0].slice(0, 100);
        }),
      );
      ready = true;
    } catch {
      ready = false;
      console.error(
        "Readiness check failed. Verify media executables and storage.",
      );
    } finally {
      checking = false;
    }
  }
  await check();
  const timer = setInterval(() => void check(), 30000);
  timer.unref();
  const app = express(),
    rate = new RateLimit(),
    auth = authenticate(c);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    });
    const origin = req.get("origin");
    if (
      !c.hosts.has(req.get("host") ?? "") ||
      (origin !== undefined && !c.origins.has(origin))
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      uptime: process.uptime(),
      version: manifest.version,
    });
  });
  app.get("/ready", (_req, res) => {
    const ok = ready && !closing;
    res.status(ok ? 200 : 503).json({ ready: ok });
  });
  if (c.OAUTH_ISSUER)
    app.get(
      [
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-protected-resource",
      ],
      (_req, res) => {
        res.json({
          resource: c.base + "/mcp",
          authorization_servers: [c.OAUTH_ISSUER],
          scopes_supported: scopes,
          bearer_methods_supported: ["header"],
        });
      },
    );
  app.use((req, res, next) => {
    if (closing) {
      res.sendStatus(503);
      return;
    }
    if (
      !rate.allow("global", c.REQUESTS_PER_MINUTE * 10) ||
      !rate.allow("ip:" + req.socket.remoteAddress, c.REQUESTS_PER_MINUTE * 4)
    ) {
      res.set("Retry-After", "60").sendStatus(429);
      return;
    }
    next();
  });
  app.use(
    "/dashboard",
    (_req, res, next) => {
      res.set(
        "Content-Security-Policy",
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      next();
    },
    express.static(fileURLToPath(new URL("../dashboard", import.meta.url))),
  );
  app.get("/files/:id", async (req, res) => {
    const id = req.params.id;
    if (!jobName.test(id)) {
      res.sendStatus(404);
      return;
    }
    try {
      const file = await jobs.file(id, req.query.sig);
      if (file.remote) {
        const range = req.get("range");
        if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
          res.sendStatus(416);
          return;
        }
        const data = await file.remote.read(id, range);
        res.attachment(id + file.name.slice(5)).set("Accept-Ranges", "bytes");
        if (data.ContentRange)
          res.status(206).set("Content-Range", data.ContentRange);
        if (data.ContentLength !== undefined)
          res.set("Content-Length", String(data.ContentLength));
        const stream = data.Body as import("node:stream").Readable;
        res.on("close", () => stream.destroy());
        stream.on("error", () => res.destroy()).pipe(res);
        return;
      }
      res.download(
        file.path,
        id + file.name.slice(5),
        { cacheControl: false, dotfiles: "allow" },
        (error) => {
          if (error && !res.headersSent) res.sendStatus(404);
        },
      );
    } catch {
      res.sendStatus(404);
    }
  });
  app.use(async (req, res, next) => {
    const user = await auth(req.get("authorization"));
    if (!user) {
      res
        .set(
          "WWW-Authenticate",
          c.OAUTH_ISSUER
            ? 'Bearer resource_metadata="' +
                c.base +
                '/.well-known/oauth-protected-resource/mcp"'
            : "Bearer",
        )
        .sendStatus(401);
      return;
    }
    if (!user.scopes.length) {
      res.sendStatus(403);
      return;
    }
    if (!rate.allow("user:" + user.id, c.REQUESTS_PER_MINUTE)) {
      res.set("Retry-After", "60").sendStatus(429);
      return;
    }
    res.locals.user = user;
    next();
  });
  app.get("/metrics", (_req, res) => {
    if (!res.locals.user.scopes.includes("media:admin")) {
      res.sendStatus(403);
      return;
    }
    res.json({
      ...metrics,
      ...jobs.stats(),
      cacheHits: library.hits,
      uptime: process.uptime(),
    });
  });
  app.use(
    ["/mcp", "/messages"],
    express.json({ limit: "64kb", inflate: false }),
  );
  const services = { jobs, library, versions, metrics };
  const covers = new Slots();
  app.post(
    "/api/jobs/:name",
    express.json({ limit: "8kb", inflate: false }),
    async (req, res) => {
      const user = res.locals.user;
      const name = req.params.name;
      if (
        ![
          "list-downloads",
          "get-video-info",
          "download-video",
          "cancel-download",
          "delete-download",
          "download-section",
          "extract-frame",
          "download-playlist",
          "transcribe-audio",
        ].includes(name) ||
        !req.is("application/json")
      ) {
        res.sendStatus(400);
        return;
      }
      const tools = catalog(services, user),
        t = tools[name as keyof typeof tools];
      if (!user.scopes.includes(t.scope)) {
        res.sendStatus(403);
        return;
      }
      const args = t.inputSchema.safeParse(req.body);
      if (
        !args.success ||
        (name === "download-video" && !args.data.background)
      ) {
        res
          .status(400)
          .json({ message: "Check the request parameters and try again." });
        return;
      }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      const result = await invoke(
        name,
        t,
        args.data,
        { signal: controller.signal },
        services,
      );
      if (result.isError)
        res.status(422).json(JSON.parse(result.content[0].text));
      else if (name === "get-video-info") {
        const {
          title,
          uploader,
          duration,
          duration_seconds,
          extractor,
          live_status,
          thumbnail: cover,
        } = result.structuredContent!;
        const image =
          typeof cover === "string" && cover.startsWith("https://")
            ? await covers
                .run(c.MAX_METADATA, () =>
                  thumbnail(cover, controller.signal, c.allowedMedia),
                )
                .catch(() => undefined)
            : undefined;
        res.json({
          title,
          uploader,
          duration,
          duration_seconds,
          extractor,
          live_status,
          image,
        });
      } else
        res.json({ ...result.structuredContent, aiEnabled: jobs.aiEnabled });
    },
  );
  const closeProtocol = protocol(app, c, services);
  const handler: express.ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = [400, 413, 415].includes(error?.status) ? error.status : 500;
    res
      .status(status)
      .json({ error: status === 500 ? "Internal error" : "Invalid request" });
  };
  app.use(handler);
  return {
    app,
    jobs,
    library,
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(timer);
      await closeProtocol();
      await Promise.allSettled([library.close(), jobs.close()]);
      proxy.close();
    },
  };
}
export async function start() {
  const c = config(),
    service = await createApp(c);
  const server = createServer(service.app);
  server.listen(c.PORT, c.HOST);
  await once(server, "listening");
  console.log(
    "MCP yt-dlp " + manifest.version + " listening on " + c.HOST + ":" + c.PORT,
  );
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const deadline = setTimeout(() => process.exit(1), 15000);
    deadline.unref();
    server.close();
    await service.close();
    server.closeAllConnections();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
