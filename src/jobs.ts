import { threaded } from "./worker.ts";
import { Objects } from "./objects.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { randomUUID, createHash, createHmac } from "node:crypto";
import { mkdir, writeFile, unlink, readdir, lstat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { Config } from "./config.ts";
import { checkSpace, discardJob, finalFile, jobPath } from "./files.ts";
import { Fault, ensure, fault } from "./errors.ts";
import { signature, validSignature } from "./security.ts";
import {
  download,
  type Download,
  type Progress,
  type Runtime,
} from "./runner.ts";
import { pin, target } from "./network.ts";

type State =
  | "queued"
  | "running"
  | "processing"
  | "ready"
  | "failed"
  | "cancelled"
  | "expired";
type Row = {
  id: string;
  owner: string;
  operation?: string;
  state: State;
  request: string | null;
  created: number;
  expires: number | null;
  name: string | null;
  size: number;
  reason: string | null;
  digest: string;
  attempts: number;
};
type Active = {
  controller: AbortController;
  progress?: Progress;
  done: Promise<void>;
};
const busy = ["queued", "running", "processing"];
export class Jobs {
  #db: DatabaseSync;
  objects?: Objects;
  get aiEnabled() {
    return !!this.#rt.model;
  }
  playlistPreview(owner: string, selection: unknown) {
    return createHmac("sha256", this.#config.secret)
      .update(JSON.stringify(["playlist", owner, selection]))
      .digest("base64url");
  }
  batch(owner: string, items: Download[], key: string) {
    ensure(
      items.length > 0 && items.length <= 10,
      "INVALID_BATCH",
      "Select one to ten playable videos.",
    );
    this.#db.exec("BEGIN IMMEDIATE");
    let ids: string[];
    try {
      // Keep batch keys separate from single downloads and bind the whole selection.
      const digest = createHash("sha256")
        .update(JSON.stringify(items))
        .digest("hex");
      // The 128-character namespace exceeds the single-download key limit (96).
      const namespace = createHash("sha512").update(key).digest("hex");
      ids = items.map(
        (d, i) => this.#enqueue(owner, d, namespace + ":" + i, digest).jobId,
      );
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
    this.#pump();
    return ids.map((id) => this.get(id, owner));
  }
  #remote(id: string) {
    const record = this.#db
      .prepare("SELECT bucket FROM objects WHERE id=?")
      .get(id);
    if (!record) return;
    ensure(
      this.objects && this.objects.bucket === record.bucket,
      "STORAGE_OFFLINE",
      "Original storage is unavailable.",
    );
    return this.objects;
  }
  #lease: DatabaseSync;
  #active = new Map<string, Active>();
  #closed = false;
  #config: Config;
  #root: string;
  #rt: Runtime;
  #worker: typeof download;
  #sweeping?: Promise<void>;
  #timer?: NodeJS.Timeout;
  static async open(c: Config, root: string, rt: Runtime, worker = download) {
    const jobs = new Jobs(c, root, rt, worker);
    try {
      // Expired files must release their quota before queued jobs resume.
      await jobs.#cleanup(Date.now());
      jobs.#timer = setInterval(() => void jobs.sweep(), 60000);
      jobs.#timer.unref();
      jobs.#pump();
      return jobs;
    } catch (error) {
      await jobs.close();
      throw error;
    }
  }
  private constructor(
    c: Config,
    root: string,
    rt: Runtime,
    worker: typeof download,
  ) {
    this.#config = c;
    this.#root = root;
    this.#rt = rt;
    this.#worker = worker === download && rt.threads ? threaded : worker;
    if (c.S3_BUCKET) this.objects = new Objects(c);
    // An independent rollback-journal database provides a crash-safe OS lock.
    // Never reset "running" entries while another worker owns this directory.
    this.#lease = new DatabaseSync(join(root, "worker.sqlite"));
    try {
      this.#lease.exec("BEGIN EXCLUSIVE");
    } catch {
      this.#lease.close();
      throw new Fault("STORAGE_BUSY", "Another worker owns this directory.");
    }
    this.#db = new DatabaseSync(join(root, "jobs.sqlite"));
    this.#db.exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA busy_timeout=3000;
 PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS objects(id TEXT PRIMARY KEY,bucket TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
   id TEXT PRIMARY KEY,
   owner TEXT NOT NULL,
   state TEXT NOT NULL,
   request TEXT,
   created INTEGER NOT NULL,
   expires INTEGER,
   name TEXT,
   size INTEGER DEFAULT 0,
   reason TEXT,
   token TEXT,
   digest TEXT,
   attempts INTEGER DEFAULT 0,
   clean INTEGER DEFAULT 0,
   UNIQUE(owner,token)
 );
 CREATE INDEX IF NOT EXISTS queue ON jobs(state,created);
 CREATE INDEX IF NOT EXISTS history ON jobs(owner,created);`);
    if (
      !this.#db
        .prepare("PRAGMA table_info(jobs)")
        .all()
        .some((r) => r.name === "operation")
    )
      this.#db.exec("ALTER TABLE jobs ADD COLUMN operation TEXT");
    // Single service per volume. Never reuse partial output after an unclean exit.
    this.#db
      .prepare(
        "UPDATE jobs SET state='failed',reason='INTERRUPTED',request=NULL,expires=? WHERE state IN ('running','processing')",
      )
      .run(Date.now());
  }
  #get(id: string, owner?: string) {
    const row = this.#db.prepare("SELECT * FROM jobs WHERE id=?").get(id) as
      Row | undefined;
    ensure(row && (!owner || row.owner === owner), "NOT_FOUND", "Unknown job.");
    return row;
  }
  #view(row: Row) {
    const { id, created, expires, size, name, attempts } = row;
    const state =
      row.state === "ready" && expires! <= Date.now() ? "expired" : row.state;
    const p = this.#active.get(id)?.progress;
    const result = {
      jobId: id,
      operation: row.operation ?? "video",
      status: state,
      createdAt: new Date(created).toISOString(),
      attempts,
      reason: row.reason,
      progress: p
        ? {
            ...p,
            percent: p.total
              ? Math.min(100, Math.floor((100 * p.bytes) / p.total))
              : null,
          }
        : undefined,
    };
    if (state !== "ready" || !name || !expires) return result;
    const c = this.#config;
    const sig = signature(c.secret, id, row.owner, expires);
    return {
      ...result,
      filename: id + name.slice(name.lastIndexOf(".")),
      size_bytes: size,
      size_human: (size / 1048576).toFixed(2) + " MiB",
      download_url: c.base + "/files/" + id + "?sig=" + sig,
      expiresAt: new Date(expires).toISOString(),
      expires_in_minutes: Math.ceil((expires - Date.now()) / 60000),
    };
  }
  get(id: string, owner: string) {
    return this.#view(this.#get(id, owner));
  }
  list(owner: string, limit: number, offset: number) {
    const rows = this.#db
      .prepare(
        "SELECT * FROM jobs WHERE owner=? ORDER BY created DESC,rowid DESC LIMIT ? OFFSET ?",
      )
      .all(owner, limit + 1, offset) as Row[];
    return {
      jobs: rows.slice(0, limit).map((r) => this.#view(r)),
      nextCursor: rows.length > limit ? offset + limit : null,
    };
  }
  stats() {
    const count = this.#db
      .prepare("SELECT count(*) n FROM jobs WHERE state='queued'")
      .get()!;
    return { running: this.#active.size, queued: Number(count.n) };
  }
  submit(owner: string, d: Download, key?: string) {
    return this.#enqueue(owner, d, key);
  }
  #enqueue(owner: string, d: Download, key?: string, batchDigest?: string) {
    ensure(!this.#closed, "SHUTDOWN", "Server is shutting down.");
    target(d.url, this.#config.allowedMedia);
    const request = JSON.stringify(d),
      digest =
        batchDigest ?? createHash("sha256").update(request).digest("hex");
    if (key) {
      const old = this.#db
        .prepare("SELECT * FROM jobs WHERE owner=? AND token=?")
        .get(owner, key) as Row | undefined;
      if (old) {
        ensure(
          old.digest === digest,
          "CONFLICT",
          "Use a new idempotency key for different options.",
        );
        return this.#view(old);
      }
    }
    if (this.stats().queued >= this.#config.MAX_QUEUE)
      throw new Fault("QUEUE_FULL", "Queue full. Retry later.", true);
    const id = randomUUID();
    this.#db
      .prepare(
        "INSERT INTO jobs(id,owner,state,request,created,token,digest,operation) VALUES (?,?,'queued',?,?,?,?,?)",
      )
      .run(
        id,
        owner,
        request,
        Date.now(),
        key ?? null,
        digest,
        d.action?.kind ?? (d.audio_only ? "audio" : "video"),
      );
    if (!batchDigest) this.#pump();
    return this.get(id, owner);
  }
  #pump() {
    if (this.#closed) return;
    while (this.#active.size < this.#config.MAX_DOWNLOADS) {
      const row = this.#db
        .prepare(
          "SELECT * FROM jobs WHERE state='queued' ORDER BY created,rowid LIMIT 1",
        )
        .get() as Row | undefined;
      if (!row) return;
      this.#db
        .prepare(
          "UPDATE jobs SET state='running',attempts=attempts+1 WHERE id=?",
        )
        .run(row.id);
      const control: Active = {
        controller: new AbortController(),
        done: Promise.resolve(),
      };
      this.#active.set(row.id, control);
      control.done = this.#run(row, control)
        .catch(() => console.error("Job state write failed"))
        .finally(() => {
          this.#active.delete(row.id);
          this.#pump();
        });
    }
  }
  async #run(row: Row, active: Active) {
    const c = this.#config,
      dir = jobPath(this.#root, row.id),
      signal = active.controller.signal;
    const min = c.MIN_FREE_MB * 1048576;
    let limited = false,
      monitor: NodeJS.Timeout | undefined,
      checking = false,
      created = false;
    const cookie = join(dir, "cookies.txt");
    try {
      const used = this.#db
        .prepare(
          "SELECT COALESCE(sum(size),0) n FROM jobs WHERE state='ready' OR (clean=0 AND size>0)",
        )
        .get()!;
      ensure(
        Number(used.n) + this.#active.size * this.#rt.maxBytes <=
          c.MAX_STORAGE_MB * 1048576,
        "STORAGE_QUOTA",
        "Insufficient storage quota.",
      );
      await checkSpace(this.#root, min + this.#rt.maxBytes);
      await mkdir(dir, { mode: 0o700 });
      created = true;
      if (c.cookies)
        await writeFile(cookie, c.cookies, { mode: 0o600, flag: "wx" });
      monitor = setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
          await checkSpace(this.#root, min);
          const sizes = await Promise.all(
            (await readdir(dir)).map(
              async (name) =>
                (await lstat(join(dir, name)).catch(() => null))?.size ?? 0,
            ),
          );
          if (sizes.reduce((n, x) => n + x, 0) > 2 * this.#rt.maxBytes)
            throw new Error();
        } catch {
          limited = true;
          active.controller.abort();
        } finally {
          checking = false;
        }
      }, 1000);
      const progress = (p: Progress) => {
        if (p.bytes > this.#rt.maxBytes) {
          limited = true;
          active.controller.abort();
          return;
        }
        if (p.phase === "processing" && active.progress?.phase !== "processing")
          this.#db
            .prepare("UPDATE jobs SET state='processing' WHERE id=?")
            .run(row.id);
        active.progress = p;
      };
      const input = JSON.parse(row.request!) as Download;
      if (this.#worker === download || this.#worker === threaded)
        await pin(target(input.url, c.allowedMedia));
      let result;
      for (let i = 0; i < 2; i++) {
        try {
          result = await this.#worker(
            this.#rt,
            input,
            dir,
            signal,
            progress,
            c.cookies ? cookie : undefined,
          );
          break;
        } catch (e) {
          if (
            signal.aborted ||
            i === 1 ||
            fault(e).code !== "TEMPORARY_SOURCE_ERROR"
          )
            throw e;
          await sleep(1000, undefined, { signal });
          this.#db
            .prepare("UPDATE jobs SET attempts=attempts+1 WHERE id=?")
            .run(row.id);
        }
      }
      if (!result) throw new Fault("INVALID_OUTPUT", "Missing result.");
      if (this.objects) {
        this.#db
          .prepare("INSERT INTO objects VALUES (?,?)")
          .run(row.id, this.objects.bucket);
        await this.objects.put(row.id, result.path, result.size, signal);
        await unlink(result.path);
      }
      signal.throwIfAborted();
      this.#db
        .prepare(
          "UPDATE jobs SET state='ready',request=NULL,name=?,size=?,expires=? WHERE id=?",
        )
        .run(result.name, result.size, Date.now() + c.ttl, row.id);
    } catch (e) {
      const status =
        signal.aborted && !limited && !this.#closed ? "cancelled" : "failed";
      const reason = limited
        ? "STORAGE_QUOTA"
        : this.#closed
          ? "INTERRUPTED"
          : signal.aborted
            ? "CANCELLED"
            : fault(e).code;
      this.#db
        .prepare(
          "UPDATE jobs SET state=?,reason=?,request=NULL,expires=?,clean=? WHERE id=?",
        )
        .run(status, reason, Date.now(), created ? 0 : 1, row.id);
    } finally {
      clearInterval(monitor);
      if (created && c.cookies)
        await unlink(cookie).catch(() =>
          console.error("Could not remove worker credentials"),
        );
    }
  }
  async wait(
    id: string,
    owner: string,
    signal: AbortSignal,
    notify?: (progress: number, total?: number) => Promise<void>,
  ) {
    let last = -1;
    while (true) {
      const job = this.get(id, owner);
      if (job.status === "ready") return job;
      if (!busy.includes(job.status))
        throw new Fault(
          job.reason ?? "UNAVAILABLE",
          "Download " +
            job.status +
            ". Check the source, format and job status.",
          ["SOURCE_RATE_LIMITED", "TEMPORARY_SOURCE_ERROR", "TIMEOUT"].includes(
            job.reason ?? "",
          ),
        );
      if (signal.aborted) {
        await this.cancel(id, owner);
        throw new Fault("CANCELLED", "Download cancelled.");
      }
      const p = job.progress;
      if (p && notify && p.bytes > last) {
        last = p.bytes;
        await notify(p.bytes, p.total ?? undefined).catch(() => {});
      }
      await sleep(250);
    }
  }
  async cancel(id: string, owner: string) {
    const row = this.#get(id, owner);
    if (row.state === "queued")
      this.#db
        .prepare(
          "UPDATE jobs SET state='cancelled',request=NULL,reason='CANCELLED',expires=?,clean=1 WHERE id=?",
        )
        .run(Date.now(), id);
    const active = this.#active.get(id);
    active?.controller.abort();
    await active?.done;
    return this.get(id, owner);
  }
  async remove(id: string, owner: string) {
    await this.cancel(id, owner);
    this.#db
      .prepare("UPDATE jobs SET state='expired',expires=? WHERE id=?")
      .run(Date.now(), id);
    await this.sweep();
    return this.get(id, owner);
  }
  async file(id: string, sig: unknown) {
    const row = this.#get(id);
    ensure(
      row.state === "ready" &&
        row.expires &&
        row.name &&
        validSignature(this.#config.secret, id, row.owner, row.expires, sig),
      "NOT_FOUND",
      "File unavailable.",
    );
    const remote = this.#remote(id);
    if (remote) return { path: "", name: row.name, size: row.size, remote };
    const dir = jobPath(this.#root, id);
    const file = await finalFile(dir, join(dir, row.name));
    const current = this.#get(id);
    ensure(
      current.state === "ready" &&
        current.expires! > Date.now() &&
        file.size === row.size,
      "NOT_FOUND",
      "File unavailable.",
    );
    return { ...file, remote: undefined };
  }
  sweep(now = Date.now()) {
    if (this.#sweeping) return this.#sweeping;
    this.#sweeping = this.#cleanup(now)
      .catch(() => console.error("Storage cleanup failed"))
      .finally(() => {
        this.#sweeping = undefined;
      });
    return this.#sweeping;
  }
  async #cleanup(now: number) {
    this.#db
      .prepare(
        "UPDATE jobs SET state='expired' WHERE state='ready' AND expires<=?",
      )
      .run(now);
    // Advance past failed deletions. Retry them on the next pass.
    const pending = this.#db.prepare(
      "SELECT rowid,id FROM jobs WHERE rowid>? AND clean=0 AND state IN ('expired','cancelled','failed') ORDER BY rowid LIMIT 200",
    );
    let cursor = 0;
    for (;;) {
      const rows = pending.all(cursor);
      for (const row of rows) {
        cursor = Number(row.rowid);
        const id = String(row.id);
        if (this.#active.has(id)) continue;
        try {
          await this.#remote(id)?.remove(id);
          this.#db.prepare("DELETE FROM objects WHERE id=?").run(id);
          await discardJob(this.#root, id);
          this.#db.prepare("UPDATE jobs SET clean=1 WHERE id=?").run(id);
        } catch {
          console.error("Job cleanup will be retried");
        }
      }
      if (rows.length < 200) break;
    }
    this.#db
      .prepare("DELETE FROM jobs WHERE clean=1 AND expires<=?")
      .run(now - 86400000);
  }
  async close() {
    this.#closed = true;
    clearInterval(this.#timer);
    const workers = [...this.#active.values()];
    for (const job of workers) job.controller.abort();
    await Promise.allSettled(workers.map((j) => j.done));
    await this.#sweeping;
    await this.sweep();
    this.objects?.client.destroy();
    this.#db.close();
    this.#lease.close();
  }
}
