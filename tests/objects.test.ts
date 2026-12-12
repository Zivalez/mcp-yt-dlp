import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { config } from "../src/config.ts";
import { createApp } from "../src/app.ts";
import { finalFile } from "../src/files.ts";
test("S3 private upload, signed HTTP range and revocation with an isolated S3 fixture", async (t) => {
  process.env.AWS_ACCESS_KEY_ID = "fixture";
  process.env.AWS_SECRET_ACCESS_KEY = "fixture";
  let body = "",
    key = "";
  const bucket = createServer(async (req, res) => {
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256"))
      return res.writeHead(401).end();
    const path = req.url!.split("?")[0];
    if (req.method === "PUT") {
      key = path;
      for await (const chunk of req) body += chunk;
      res.writeHead(200, { ETag: '"sample"' }).end();
      return;
    }
    if (path !== key) return res.writeHead(404).end();
    if (req.method === "DELETE") {
      body = "";
      res.writeHead(204).end();
      return;
    }
    if (req.headers.range)
      return res
        .writeHead(206, { "Content-Range": "bytes 0-1/5" })
        .end(body.slice(0, 2));
    res.end(body);
  });
  bucket.listen(0, "127.0.0.1");
  await once(bucket, "listening");
  const addr = bucket.address();
  assert.ok(addr && typeof addr === "object");
  const root = await mkdtemp(join(tmpdir(), "mcp-s3-"));
  const c = config({
    S3_BUCKET: "test-bucket",
    S3_ENDPOINT: "http://127.0.0.1:" + addr.port,
    DOWNLOADS_DIR: root,
  });
  const service = await createApp(c, {
    worker: async (_rt, _d, dir) => {
      const f = join(dir, "media.mp4");
      await writeFile(f, "video");
      return finalFile(dir, f);
    },
  });
  const server = service.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    bucket.close();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  const a = server.address();
  assert.ok(a && typeof a === "object");
  c.base = "http://127.0.0.1:" + a.port;
  c.hosts.add(new URL(c.base).host);
  const jobs = service.jobs,
    id = jobs.submit("alice", { url: "https://example.org/movie" }).jobId;
  const result = await jobs.wait(id, "alice", AbortSignal.timeout(10000));
  assert.ok("download_url" in result);
  assert.equal(body, "video");
  assert.equal(key, "/test-bucket/mcp-yt-dlp/" + id);
  const url = result.download_url;
  assert.equal(await (await fetch(url)).text(), "video");
  assert.equal(
    await (await fetch(url, { headers: { Range: "bytes=0-1" } })).text(),
    "vi",
  );
  await jobs.remove(id, "alice");
  assert.equal(body, "");
  assert.equal((await fetch(url)).status, 404);
});
