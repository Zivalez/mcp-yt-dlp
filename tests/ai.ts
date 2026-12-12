import { threaded } from "../src/worker.ts";
import { config } from "../src/config.ts";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const c = config({
  WHISPER_MODEL_DIR: process.env.WHISPER_MODEL_DIR,
  WHISPER_PYTHON: process.env.WHISPER_PYTHON,
});
assert.ok(
  c.rt.model && process.env.TEST_SPEECH_WAV,
  "Set WHISPER_MODEL_DIR and TEST_SPEECH_WAV",
);
const data = await readFile(process.env.TEST_SPEECH_WAV);
const server = createServer((_, r) => {
  r.writeHead(200, {
    "Content-Type": "audio/wav",
    "Content-Length": data.length,
  });
  r.end(data);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert.ok(addr && typeof addr === "object");
const dir = await mkdtemp(join(tmpdir(), "speech-test-"));
try {
  const result = await threaded(
    c.rt,
    {
      url: "http://127.0.0.1:" + addr.port + "/speech.wav",
      audio_only: true,
      action: { kind: "speech", language: "en" },
    },
    dir,
    AbortSignal.timeout(120000),
    () => {},
  );
  const transcript = JSON.parse(await readFile(result.path, "utf8"));
  assert.ok(transcript.segments.length > 0 && transcript.text.length);
  if (process.env.EXPECT_SPEECH)
    assert.ok(
      transcript.text
        .toLowerCase()
        .includes(process.env.EXPECT_SPEECH.toLowerCase()),
    );
  console.log("AI transcription OK", transcript.segments.length, "segments");
} finally {
  server.close();
  await rm(dir, { recursive: true, force: true });
}
