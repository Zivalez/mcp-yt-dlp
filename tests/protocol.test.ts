import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { Client as Legacy } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as Http } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { createApp } from "../src/app.ts";
import { config } from "../src/config.ts";
import { finalFile } from "../src/files.ts";
import { Fault } from "../src/errors.ts";

const info = { name: "test", version: "1.0.0" };
async function setup(
  t: import("node:test").TestContext,
  env: NodeJS.ProcessEnv = {},
) {
  const root = await mkdtemp(join(tmpdir(), "mcp-protocol-"));
  const c = config({
    DOWNLOADS_DIR: root,
    YTDLP_BIN: process.env.YTDLP_BIN,
    ...env,
  });
  let calls = 0;
  const service = await createApp(c, {
    extract: async (_rt, url, opts) => {
      calls++;
      return {
        title: "Sample",
        url,
        formats: [
          { format_id: "best", vcodec: "h264", acodec: "aac", filesize: 8 },
        ],
        filesize: 8,
        subtitles: { en: [{ url: "fixture", ext: "vtt" }] },
        entries: opts?.page ? [null, { title: "Sample", url }] : undefined,
      };
    },
    fetch: async () => {
      if (env.BAD_CAPTIONS) throw new Fault("SUBTITLE_HTTP", "Failed");
      return "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello";
    },
    worker: async (_rt, _input, dir, _signal, progress) => {
      progress({ phase: "running", bytes: 5, total: 10, speed: 5, eta: 1 });
      const file = join(dir, "media.mp4");
      await writeFile(file, "fixture data");
      return finalFile(dir, file);
    },
  });
  const srv = service.app.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  assert.ok(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port;
  c.hosts.add(new URL(base).host);
  t.after(async () => {
    srv.close();
    await service.close();
    srv.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  });
  return { base, calls: () => calls };
}
const media = { url: "https://8.8.8.8/sample" };
test(
  "MCP 2026 discovery, schemas, cache, tools, signed downloads and revocation",
  { timeout: 30000 },
  async (t) => {
    const { base, calls } = await setup(t);
    const client = new Client(info, {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(base + "/mcp")),
    );
    t.after(() => client.close());
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 23);
    assert.ok(listed.tools.every((t) => t.outputSchema && t.annotations));
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result.content));
      assert.ok(result.structuredContent);
      return result.structuredContent as Record<string, unknown>;
    }
    assert.equal((await call("get-video-info", media)).title, "Sample");
    assert.equal((await call("get-formats", media)).available, true);
    assert.equal(
      (await call("get-subtitles", { ...media, lang: "en" })).text,
      "Hello",
    );
    for (const name of [
      "list-subtitles",
      "get-transcript",
      "get-thumbnail",
      "get-chapters",
    ])
      await call(
        name,
        name === "get-transcript" ? { ...media, lang: "en" } : media,
      );
    assert.equal(calls(), 1);
    await call("get-direct-url", media);
    await call("estimate-download", media);
    await call("debug-info", {});
    await call("search-videos", { query: "test" });
    assert.equal((await call("get-playlist-info", media)).skipped, 1);
    assert.equal((await call("get-channel-info", media)).channel, "Sample");
    assert.equal(
      (await call("get-channel-videos", media)).videos instanceof Array,
      true,
    );
    const preview = await call("download-playlist", media);
    assert.deepEqual(preview.jobs, []);
    for (const override of [
      { previewToken: undefined },
      { offset: 1 },
      { audio_only: true },
    ]) {
      await assert.rejects(
        call("download-playlist", {
          ...media,
          confirm: true,
          previewToken: preview.previewToken,
          idempotencyKey: "batch",
          ...override,
        }),
        /PREVIEW_REQUIRED/,
      );
    }
    assert.deepEqual((await call("list-downloads", {})).jobs, []);
    const batch = await call("download-playlist", {
      ...media,
      previewToken: preview.previewToken,
      confirm: true,
      idempotencyKey: "batch",
    });
    assert.equal((batch.jobs as unknown[]).length, 1);
    await call("download-section", { ...media, start: 0, end: 2 });
    await call("extract-frame", { ...media, at: 1 });
    await assert.rejects(
      call("download-section", { ...media, start: 4, end: 1 }),
    );
    await assert.rejects(
      call("transcribe-audio", { ...media, consent: true }),
      /AI_DISABLED/,
    );
    const job = await call("download-video", media);
    const url = new URL(String(job.download_url));
    const file = base + url.pathname + url.search;
    const res = await fetch(file);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "fixture data");
    assert.equal((await fetch(base + url.pathname)).status, 404);
    assert.equal(
      (await fetch(file, { headers: { Range: "bytes=0-1" } })).status,
      206,
    );
    const jobId = job.jobId;
    await call("list-downloads", {});
    await call("get-download-status", { jobId });
    await call("delete-download", { jobId });
    assert.equal((await fetch(file)).status, 404);
    const second = await call("download-video", { ...media, background: true });
    await call("cancel-download", { jobId: second.jobId });
    assert.equal((await fetch(base + "/ready")).status, 200);
  },
);
test("2025 transport and legacy SSE, invalidated session, failed captions", async (t) => {
  const { base } = await setup(t, { BAD_CAPTIONS: "1" });
  const client = new Legacy(info),
    transport = new Http(new URL(base + "/mcp"));
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length, 23);
  const r = await client.callTool({
    name: "get-subtitles",
    arguments: { ...media, lang: "en" },
  });
  assert.equal(r.isError, true);
  assert.match(JSON.stringify(r.content), /SUBTITLE_HTTP/);
  const id = transport.sessionId!;
  await transport.terminateSession();
  await client.close();
  assert.equal(
    (await fetch(base + "/mcp", { headers: { "mcp-session-id": id } })).status,
    404,
  );
  const sse = new Legacy(info);
  await sse.connect(new SSEClientTransport(new URL(base + "/sse")));
  assert.equal((await sse.listTools()).tools.length, 23);
  await sse.close();
});
test("auth required before parsing, Origin, scopes and readiness", async (t) => {
  const token = "k".repeat(32);
  const { base } = await setup(t, {
    API_KEYS: JSON.stringify({ viewer: token }),
    SIGNING_KEY: "s".repeat(32),
    YTDLP_BIN: "missing-test-binary",
  });
  assert.equal((await fetch(base + "/mcp")).status, 401);
  assert.equal((await fetch(base + "/sse")).status, 401);
  assert.equal(
    (
      await fetch(base + "/mcp", {
        headers: { Origin: "https://untrusted.example" },
      })
    ).status,
    403,
  );
  const headers = { authorization: "Bearer " + token };
  assert.equal((await fetch(base + "/metrics", { headers })).status, 403);
  assert.equal((await fetch(base + "/health")).status, 200);
  assert.equal((await fetch(base + "/ready")).status, 503);
  const client = new Legacy(info);
  const transport = new Http(new URL(base + "/mcp"), {
    requestInit: { headers },
  });
  await client.connect(transport);
  assert.equal(
    (await client.listTools()).tools.some((t) => t.name === "debug-info"),
    false,
  );
  await transport.terminateSession();
  await client.close();
});
