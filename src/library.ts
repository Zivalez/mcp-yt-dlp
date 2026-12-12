import { mkdtemp, unlink, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Fault, ensure } from "./errors.ts";
import { inspect, type Runtime } from "./runner.ts";
import type { Config } from "./config.ts";
import { captions, parseCaptions, type Video } from "./media.ts";
import { pin, target, subtitleBody } from "./network.ts";
import { Slots } from "./security.ts";

export class Library {
  #slots = new Slots();
  #pending = new Map<string, Promise<Video>>();
  #cache = new Map<string, { until: number; value: Video }>();
  #rt: Runtime;
  #c: Config;
  #shutdown = new AbortController();
  #extract: typeof inspect;
  #fetch: typeof subtitleBody;
  hits = 0;
  constructor(c: Config, rt: Runtime, extract = inspect, fetch = subtitleBody) {
    this.#rt = rt;
    this.#c = c;
    this.#extract = extract;
    this.#fetch = fetch;
  }
  async #load(input: string, options: Parameters<typeof inspect>[2]) {
    const c = this.#c;
    if (!input.startsWith("ytsearch")) await pin(target(input, c.allowedMedia));
    if (!c.cookies) return this.#extract(this.#rt, input, options);
    const dir = await mkdtemp(join(tmpdir(), "mcp-caption-"));
    const cookies = join(dir, "cookies.txt");
    try {
      await writeFile(cookies, c.cookies, { flag: "wx", mode: 0o600 });
      return await this.#extract(this.#rt, input, { ...options, cookies });
    } finally {
      await unlink(cookies).catch(() =>
        console.error("Temporary credential removal failed"),
      );
      await rmdir(dir).catch(() => {});
    }
  }
  async get(
    owner: string,
    input: string,
    signal: AbortSignal,
    options: { format?: string; page?: [number, number] } = {},
  ) {
    const now = Date.now();
    const key = createHash("sha256")
      .update(JSON.stringify([owner, input, options]))
      .digest("hex");
    for (const [k, v] of this.#cache) if (v.until <= now) this.#cache.delete(k);
    const cached = this.#cache.get(key);
    if (cached) {
      this.hits++;
      return cached.value;
    }
    const pending = this.#pending.get(key);
    if (pending) return pending;
    const request = this.#slots.run(this.#c.MAX_METADATA, async () => {
      const data = await this.#load(input, {
        ...options,
        signal: AbortSignal.any([signal, this.#shutdown.signal]),
      });
      ensure(
        options.page || (!data.entries && data._type !== "playlist"),
        "PLAYLIST_URL",
        "Use get-playlist-info for playlists.",
      );
      if (!options.format && JSON.stringify(data).length < 512000) {
        if (this.#cache.size >= 32)
          this.#cache.delete(this.#cache.keys().next().value!);
        this.#cache.set(key, {
          value: data,
          until: Date.now() + this.#c.METADATA_CACHE_SECONDS * 1000,
        });
      }
      return data;
    });
    this.#pending.set(key, request);
    try {
      return await request;
    } finally {
      this.#pending.delete(key);
    }
  }
  async cues(d: Video, lang: string, auto: boolean, signal: AbortSignal) {
    const deadline = AbortSignal.any([
      signal,
      this.#shutdown.signal,
      AbortSignal.timeout(15000),
    ]);
    return this.#slots.run(this.#c.MAX_METADATA, async () => {
      let failure = new Fault(
        "SUBTITLE_HTTP",
        "Could not retrieve a valid caption track.",
      );
      for (const t of captions(d, lang, auto).slice(0, 6)) {
        try {
          const body = await this.#fetch(t.url, deadline, this.#c.allowedMedia);
          return { source: t.source, cues: parseCaptions(body, t.ext!) };
        } catch (e) {
          if (signal.aborted)
            throw new Fault("CANCELLED", "Operation cancelled.");
          if (deadline.aborted)
            throw new Fault("TIMEOUT", "Subtitle request timed out.", true);
          if (e instanceof Fault) failure = e;
        }
      }
      throw failure;
    });
  }
  async close() {
    this.#shutdown.abort();
    this.#cache.clear();
    await Promise.allSettled(this.#pending.values());
  }
}
