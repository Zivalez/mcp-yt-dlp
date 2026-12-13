import { threaded } from "../src/worker.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  readFile,
  mkdir,
  rm,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { config } from "../src/config.ts";
import {
  captions,
  parseCaptions,
  transcript,
  formats,
  entries,
  video,
} from "../src/media.ts";
import { discardJob, jobPath, finalFile, storage } from "../src/files.ts";
import {
  download,
  inspect,
  videoSelection,
  runtimeArgs,
} from "../src/runner.ts";

test("auto handles portrait and 1080-only sources while an explicit height stays strict", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-selection-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "source.json");
  const stream = (
    format_id: string,
    width?: number,
    height?: number,
    vcodec = "h264",
  ) => ({
    format_id,
    width,
    height,
    vcodec,
    acodec: "aac",
    ext: "mp4",
    url: "https://media.example/" + format_id + ".mp4",
  });
  const pick = async (
    formats: ReturnType<typeof stream>[],
    options: Parameters<typeof videoSelection>[0] = {},
  ) => {
    await writeFile(
      file,
      JSON.stringify({
        id: "sample",
        title: "Example",
        extractor: "generic",
        webpage_url: "https://media.example/",
        formats,
      }),
    );
    const result = await promisify(execFile)(config({}).rt.bin, [
      ...runtimeArgs,
      "--simulate",
      "--load-info-json",
      file,
      "--print",
      "format_id",
      ...videoSelection(options),
    ]);
    return result.stdout.trim();
  };
  const portrait = [
    stream("unknown"),
    stream("portrait", 576, 1024),
    stream("hevc", 720, 1280, "h265"),
  ];
  assert.equal(await pick(portrait), "portrait");
  assert.equal(await pick([stream("hd", 1440, 1080)]), "hd");
  assert.equal(await pick(portrait, { format: "hevc" }), "hevc");
  await assert.rejects(
    pick(portrait, { height: 720 }),
    /Requested format is not available/i,
  );
});

test("foreign files survive cleanup and temporary files cannot be delivered", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "mcp-files-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const marker = join(tmp, "old.txt");
  await writeFile(marker, "keep");
  await utimes(marker, 0, 0);
  const root = await storage(tmp),
    id = randomUUID(),
    dir = jobPath(root, id);
  await mkdir(dir);
  const partial = join(dir, "media.f123.part"),
    final = join(dir, "media.mp4");
  await writeFile(partial, "");
  await writeFile(final, "video");
  assert.equal((await finalFile(dir, final)).size, 5);
  await assert.rejects(finalFile(dir, partial));
  await assert.rejects(finalFile(dir, marker));
  await assert.rejects(finalFile(dir, final + "\n" + partial));
  await discardJob(root, id);
  assert.equal(await readFile(marker, "utf8"), "keep");
  assert.throws(() => jobPath(root, ".."));
});
test("unknown dimensions are not audio and null playlist entries are ignored", () => {
  const d = video.parse({
    formats: [{ vcodec: null }, { vcodec: "none", acodec: "mp3" }],
    entries: [null, { title: "ok" }],
  });
  assert.deepEqual(
    formats(d).formats.map((f) => f.kind),
    ["unknown", "audio"],
  );
  assert.equal(entries(d).length, 1);
});
test("captions support automatic fallback, timing, numbers and continuations", () => {
  const d = video.parse({
    subtitles: { en: [] },
    automatic_captions: { en: [{ ext: "vtt", url: "https://media.example" }] },
  });
  assert.equal(captions(d, "en", true)[0].source, "automatic");
  assert.throws(() => captions(d, "en", false));
  const cues = parseCaptions(
    "WEBVTT\n\n00:00.000 --> 00:01.000\n123\n\n00:02.000 --> 00:04.000\n" +
      "a".repeat(51000),
    "vtt",
  );
  assert.equal(cues[0].text, "123");
  assert.equal(transcript(cues).nextCursor, 50000);
  assert.equal(transcript(cues, 0, 10, 50000).text.length, 1004);
  assert.throws(() => parseCaptions("<html>404</html>", "json3"));
  const events = ["Hello", "world"].map((utf8, i) => ({
    tStartMs: i * 1000,
    dDurationMs: 500,
    segs: [{ utf8 }],
  }));
  assert.equal(
    transcript(parseCaptions(JSON.stringify({ events }), "json3")).text,
    "Hello\nworld",
  );
});
test(
  "real local MP4 default download, metadata and MP3 conversion",
  { timeout: 90000 },
  async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), "mcp-media-"));
    t.after(() => rm(tmp, { recursive: true, force: true }));
    const source = join(tmp, "sample.mp4");
    await promisify(execFile)("ffmpeg", [
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=green:s=320x180:d=1",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=1",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      source,
    ]);
    const data = await readFile(source);
    const server = createServer((_, r) => {
      r.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": data.length,
      });
      r.end(data);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const url = "http://127.0.0.1:" + addr.port + "/sample.mp4";
    const rt = {
      bin: config({ YTDLP_BIN: process.env.YTDLP_BIN }).rt.bin,
      timeout: 20000,
      buffer: 1048576,
      downloadTimeout: 30000,
      maxBytes: 1048576,
    };
    assert.equal((await inspect(rt, url)).title, "sample");
    await Promise.all(
      (
        [
          { kind: "clip", start: 0.1, end: 0.7 },
          { kind: "frame", at: 0.2 },
        ] as const
      ).map(async (action) => {
        const dir = join(tmp, randomUUID());
        await mkdir(dir);
        const file = await threaded(
          rt,
          { url, action },
          dir,
          new AbortController().signal,
          () => {},
        );
        assert.equal(
          file.name,
          action.kind === "clip" ? "media.mp4" : "media.jpg",
        );
        if (action.kind === "frame")
          assert.equal((await readFile(file.path)).readUInt16BE(), 0xffd8);
      }),
    );
    for (const audio_only of [false, true]) {
      const dir = join(tmp, randomUUID());
      await mkdir(dir);
      const result = await download(
        rt,
        { url, audio_only },
        dir,
        new AbortController().signal,
        () => {},
      );
      assert.equal(result.name, audio_only ? "media.mp3" : "media.mp4");
      assert.ok(result.size > 0);
    }
  },
);
