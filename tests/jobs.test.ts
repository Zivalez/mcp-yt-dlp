import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config.ts";
import { storage, finalFile } from "../src/files.ts";
import { Jobs } from "../src/jobs.ts";
import type { download } from "../src/runner.ts";
import { Fault } from "../src/errors.ts";
test("playlist submission rolls back when full and repeats return the original jobs", async (t) => {
  const { jobs, c } = await setup(t, fake);
  assert.throws(() => jobs.batch("a", [input, input], "batch"), {
    code: "QUEUE_FULL",
  });
  assert.equal(jobs.list("a", 10, 0).jobs.length, 0);
  c.MAX_QUEUE = 3;
  const first = jobs.batch("a", [input, input], "batch");
  assert.throws(() => jobs.batch("a", [input], "batch"), { code: "CONFLICT" });
  assert.notEqual(
    jobs.playlistPreview("a", [input]),
    jobs.playlistPreview("b", [input]),
  );
  assert.deepEqual(
    jobs.batch("a", [input, input], "batch").map((j) => j.jobId),
    first.map((j) => j.jobId),
  );
});
const input = { url: "https://example.org/media" };
const fake: typeof download = async (_rt, _d, dir, _signal, onProgress) => {
  onProgress({ phase: "running", bytes: 5, total: 10, speed: 2, eta: 2 });
  const path = join(dir, "media.mp4");
  await writeFile(path, "video");
  return finalFile(dir, path);
};
const slow: typeof download = async (_rt, _d, _dir, signal) => {
  signal.throwIfAborted();
  return new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    }),
  );
};
async function setup(
  t: import("node:test").TestContext,
  worker: typeof download,
) {
  const tmp = await mkdtemp(join(tmpdir(), "yt-jobs-"));
  const c = config({
    DOWNLOADS_DIR: tmp,
    MAX_FILE_MB: "1",
    MAX_QUEUE: "1",
    MIN_FREE_MB: "1",
  });
  const root = await storage(tmp);
  const state = { jobs: await Jobs.open(c, root, c.rt, worker), c, root };
  t.after(async () => {
    await state.jobs.close();
    await rm(tmp, { recursive: true, force: true });
  });
  return state;
}
test("ownership, idempotency, signed files, deletion, expiry and foreign files", async (t) => {
  const { jobs, root } = await setup(t, fake);
  const marker = join(root, "foreign.txt");
  await writeFile(marker, "mine");
  const id = jobs.submit("alice", input, "same").jobId;
  assert.equal(jobs.submit("alice", input, "same").jobId, id);
  assert.throws(() => jobs.submit("alice", { ...input, height: 1080 }, "same"));
  assert.throws(() => jobs.get(id, "bob"));
  assert.equal(jobs.list("bob", 10, 0).jobs.length, 0);
  const ready = await jobs.wait(id, "alice", new AbortController().signal);
  assert.ok("download_url" in ready);
  const sig = new URL(ready.download_url).searchParams.get("sig");
  const file = await jobs.file(id, sig);
  assert.equal(file.size, 5);
  await assert.rejects(jobs.file(id, "changed"));
  await jobs.sweep(Date.now() + 7200001);
  assert.equal(jobs.get(id, "alice").status, "expired");
  await assert.rejects(jobs.file(id, sig));
  await assert.rejects(access(file.path));
  assert.equal(await readFile(marker, "utf8"), "mine");
  const next = jobs.submit("alice", input);
  await jobs.wait(next.jobId, "alice", new AbortController().signal);
  assert.equal((await jobs.remove(next.jobId, "alice")).status, "expired");
});
test("bounded queue, active cancellation and queued cancellation", async (t) => {
  const { jobs } = await setup(t, slow);
  const a = jobs.submit("a", input),
    b = jobs.submit("b", input);
  assert.equal(b.status, "queued");
  assert.throws(() => jobs.submit("c", input), { code: "QUEUE_FULL" });
  await assert.rejects(jobs.cancel(a.jobId, "b"));
  assert.equal((await jobs.cancel(b.jobId, "b")).status, "cancelled");
  assert.equal((await jobs.cancel(a.jobId, "a")).status, "cancelled");
  assert.deepEqual(jobs.stats(), { running: 0, queued: 0 });
});
test("restart resumes queued jobs and marks interrupted work", async (t) => {
  const state = await setup(t, slow);
  await assert.rejects(Jobs.open(state.c, state.root, state.c.rt, fake), {
    code: "STORAGE_BUSY",
  });
  const a = state.jobs.submit("a", input),
    b = state.jobs.submit("b", input);
  await state.jobs.close();
  state.jobs = await Jobs.open(state.c, state.root, state.c.rt, fake);
  assert.equal(state.jobs.get(a.jobId, "a").reason, "INTERRUPTED");
  assert.equal(
    (await state.jobs.wait(b.jobId, "b", new AbortController().signal)).status,
    "ready",
  );
});
test("offline time counts toward file expiry and history retention before queued work resumes", async (t) => {
  const state = await setup(t, fake);
  const ready = state.jobs.submit("alice", input);
  await state.jobs.wait(ready.jobId, "alice", AbortSignal.timeout(5000));
  const path = join(state.root, ready.jobId, "media.mp4");
  await state.jobs.close();
  const db = new DatabaseSync(join(state.root, "jobs.sqlite"));
  const now = Date.now();
  try {
    db.prepare("UPDATE jobs SET expires=? WHERE id=?").run(
      now - 60000,
      ready.jobId,
    );
    const insert = db.prepare(
      "INSERT INTO jobs(id,owner,state,created,expires,request) VALUES(?, 'alice', ?, ?, ?, ?)",
    );
    for (let i = 0; i < 205; i++)
      insert.run(
        randomUUID(),
        i % 2 ? "failed" : "cancelled",
        now - 90000000,
        now - 86400001,
        null,
      );
    insert.run(randomUUID(), "queued", now, null, JSON.stringify(input));
  } finally {
    db.close();
  }
  state.c.MAX_STORAGE_MB = 1;
  state.jobs = await Jobs.open(state.c, state.root, state.c.rt, fake);
  await assert.rejects(access(path), { code: "ENOENT" });
  const { jobs, nextCursor } = state.jobs.list("alice", 10, 0);
  assert.equal(nextCursor, null);
  assert.equal(jobs.length, 2);
  assert.equal(state.jobs.get(ready.jobId, "alice").status, "expired");
  const next = jobs.find((j) => j.jobId !== ready.jobId)!;
  assert.equal(
    (await state.jobs.wait(next.jobId, "alice", AbortSignal.timeout(5000)))
      .status,
    "ready",
  );
  const before = state.jobs.get(next.jobId, "alice");
  assert.ok("expiresAt" in before);
  await state.jobs.close();
  state.jobs = await Jobs.open(state.c, state.root, state.c.rt, fake);
  const after = state.jobs.get(next.jobId, "alice");
  assert.ok("expiresAt" in after);
  assert.equal(after.expiresAt, before.expiresAt);
  await state.jobs.sweep(now + 86400000);
  assert.throws(() => state.jobs.get(ready.jobId, "alice"), {
    code: "NOT_FOUND",
  });
});
test("only retries transient failure once", async (t) => {
  let n = 0;
  const { jobs } = await setup(t, async (...args) => {
    if (n++ === 0) throw new Fault("TEMPORARY_SOURCE_ERROR", "Temporary", true);
    return fake(...args);
  });
  const { jobId } = jobs.submit("test", input);
  const result = await jobs.wait(jobId, "test", new AbortController().signal);
  assert.equal(result.attempts, 2);
});
test("burst traffic stays within worker capacity, queues fairly and drains", async (t) => {
  const state = await setup(t, fake);
  state.c.MAX_QUEUE = 25;
  state.c.MAX_DOWNLOADS = 2;
  const batch = Array.from({ length: 25 }, (_, i) =>
    state.jobs.submit("owner-" + (i % 3), input),
  );
  assert.deepEqual(state.jobs.stats(), { running: 2, queued: 23 });
  await Promise.all(
    batch.map((j, i) =>
      state.jobs.wait(
        j.jobId,
        "owner-" + (i % 3),
        new AbortController().signal,
      ),
    ),
  );
  assert.equal(state.jobs.list("owner-0", 25, 0).jobs.length, 9);
  assert.deepEqual(state.jobs.stats(), { running: 0, queued: 0 });
});
test("quota exhaustion rejects work and removal releases space", async (t) => {
  const state = await setup(t, fake);
  state.c.MAX_STORAGE_MB = 1;
  const id = state.jobs.submit("owner", input).jobId;
  await state.jobs.wait(id, "owner", new AbortController().signal);
  const blocked = state.jobs.submit("owner", input);
  await assert.rejects(
    state.jobs.wait(blocked.jobId, "owner", new AbortController().signal),
    { code: "STORAGE_QUOTA" },
  );
  await state.jobs.remove(id, "owner");
  const next = state.jobs.submit("owner", input);
  assert.equal(
    (await state.jobs.wait(next.jobId, "owner", new AbortController().signal))
      .status,
    "ready",
  );
});
