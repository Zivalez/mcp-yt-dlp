// Explicit opt-in. Uses public fixtures, no account, no user cookies and an isolated job database.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { createApp } from "../src/app.ts";
import { config } from "../src/config.ts";

test(
  "public metadata, search and small media via MCP 2026",
  { timeout: 150000 },
  async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), "mcp-live-"));
    const settings = config({
      DOWNLOADS_DIR: tmp,
      YTDLP_BIN: process.env.YTDLP_BIN,
      MAX_FILE_MB: "4",
      DOWNLOAD_TIMEOUT_MS: "45000",
      YTDLP_TIMEOUT_MS: "30000",
    });
    const app = await createApp(settings);
    const srv = app.app.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const addr = srv.address();
    assert.ok(addr && typeof addr === "object");
    settings.base = "http://127.0.0.1:" + addr.port;
    settings.hosts.add(new URL(settings.base).host);
    const client = new Client(
      { name: "smoke", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    t.after(async () => {
      await client.close();
      srv.close();
      await app.close();
      srv.closeAllConnections();
      await rm(tmp, { recursive: true, force: true });
    });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(settings.base + "/mcp")),
    );
    async function run(name: string, args: Record<string, unknown>) {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, JSON.stringify(r.content));
      return r.structuredContent as Record<string, unknown>;
    }
    const file = await run("download-video", {
      url: "https://www.w3schools.com/html/mov_bbb.mp4",
    });
    const response = await fetch(String(file.download_url));
    assert.equal(response.status, 200);
    assert.equal((await response.arrayBuffer()).byteLength, file.size_bytes);
    await run("delete-download", { jobId: file.jobId });
    assert.equal((await fetch(String(file.download_url))).status, 404);
    const media = {
      url:
        process.env.TEST_VIDEO_URL ||
        "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    };
    const data = await run("get-video-info", media);
    assert.ok(typeof data.title === "string" && data.title.trim());
    if (!process.env.TEST_VIDEO_URL)
      assert.match(data.title, /Big Buck Bunny/i);
    const formats = await run("get-formats", media);
    const search = await run("search-videos", {
      query: "Blender Foundation Big Buck Bunny",
      limit: 2,
    });
    assert.ok(Array.isArray(search.results) && search.results.length > 0);
    console.log({
      title: data.title,
      formats: (formats.formats as unknown[]).length,
      results: search.results.length,
      downloaded: file.size_bytes,
    });
  },
);
