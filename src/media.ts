import { z } from "zod";
import { Fault, ensure } from "./errors.ts";

const text = z.string().nullish(),
  num = z.number().nullish();
const entry = z.object({
  id: text,
  title: text,
  url: text,
  webpage_url: text,
  uploader: text,
  channel: text,
  duration: num,
  view_count: num,
});
const format = z.object({
  format_id: text,
  ext: text,
  width: num,
  height: num,
  vcodec: text,
  acodec: text,
  resolution: text,
  fps: num,
  tbr: num,
  filesize: num,
  filesize_approx: num,
  format_note: text,
  url: text,
});
const track = z.object({ url: z.string(), ext: text });
const tracks = z.record(z.string(), z.array(track)).nullish();
export const video = entry.extend({
  ...format.shape,
  description: text,
  like_count: num,
  upload_date: text,
  channel_url: text,
  channel_id: text,
  channel_follower_count: num,
  uploader_url: text,
  extractor_key: text,
  extractor: text,
  thumbnail: text,
  tags: z.array(z.string()).nullish(),
  categories: z.array(z.string()).nullish(),
  age_limit: num,
  live_status: text,
  formats: z.array(format).nullish(),
  requested_formats: z.array(format).nullish(),
  subtitles: tracks,
  automatic_captions: tracks,
  chapters: z
    .array(z.object({ start_time: num, end_time: num, title: text }))
    .nullish(),
  entries: z.array(entry.nullable().catch(null)).nullish(),
  playlist_count: num,
  _type: text,
});
export type Video = z.infer<typeof video>;
export const selector = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(
    /^(?:best|bestvideo|bestaudio|[abv]+|[a-zA-Z0-9_-]{1,40})(?:\+(?:bestvideo|bestaudio|[a-zA-Z0-9_-]{1,40}))?$/,
  );
export function duration(s?: number | null) {
  if (s == null || s < 0) return "unknown";
  const pad = (n: number) => String(Math.floor(n) % 60).padStart(2, "0");
  return (
    (s >= 3600
      ? Math.floor(s / 3600) + ":" + pad(s / 60)
      : Math.floor(s / 60)) +
    ":" +
    pad(s)
  );
}
export function formats(d: Video) {
  const formats = (d.formats ?? []).map(({ url: _, ...f }) => {
    const audio = f.vcodec === "none" && !!f.acodec && f.acodec !== "none";
    return {
      ...f,
      resolution: audio
        ? "audio"
        : f.resolution ||
          (f.width && f.height ? f.width + "x" + f.height : null),
      kind: audio
        ? "audio"
        : f.vcodec === "none"
          ? "unknown"
          : f.vcodec || f.height
            ? f.acodec === "none"
              ? "video-only"
              : f.acodec
                ? "combined"
                : "video"
            : "unknown",
    };
  });
  return {
    title: d.title,
    formats,
    available: formats.length > 0,
    warning: formats.length
      ? undefined
      : "Metadata only. No playable format was returned.",
  };
}
export function entries(d: Video) {
  return (d.entries ?? []).flatMap((e) =>
    e
      ? [
          {
            id: e.id,
            title: e.title,
            url: e.webpage_url || e.url,
            uploader: e.uploader || e.channel,
            duration: duration(e.duration),
            duration_seconds: e.duration,
            view_count: e.view_count,
          },
        ]
      : [],
  );
}
export function languages(d: Video) {
  const available = (map: Video["subtitles"]) =>
    Object.keys(map ?? {}).filter((k) =>
      map?.[k]?.some((t) => t.ext === "json3" || t.ext === "vtt"),
    );
  return {
    manual: available(d.subtitles),
    automatic: available(d.automatic_captions),
  };
}
export function captions(d: Video, lang: string, auto: boolean) {
  const candidates = [
    ...(d.subtitles?.[lang] ?? []).map((t) => ({ ...t, source: "manual" })),
    ...(auto ? (d.automatic_captions?.[lang] ?? []) : []).map((t) => ({
      ...t,
      source: "automatic",
    })),
  ];
  const preferred = candidates
    .filter((t) => t.ext === "json3" || t.ext === "vtt")
    .sort((a, b) =>
      a.source === b.source
        ? Number(b.ext === "json3") - Number(a.ext === "json3")
        : a.source === "manual"
          ? -1
          : 1,
    );
  if (!preferred.length)
    throw new Fault(
      "SUBTITLE_NOT_FOUND",
      "No supported caption for " +
        lang +
        ". Available: " +
        JSON.stringify(languages(d)).slice(0, 1500),
    );
  return preferred;
}
export type Cue = { start: number; end: number; text: string };
const stamp = (v: string) =>
  v
    .replace(",", ".")
    .split(":")
    .reduce((a, b) => 60 * a + Number(b), 0);
export function parseCaptions(data: string, ext: string) {
  const cues: Cue[] = [];
  function add(start: number, end: number, s: string) {
    const text = s.replace(/\s+/g, " ").trim();
    if (
      !text ||
      !Number.isFinite(start) ||
      start < 0 ||
      !Number.isFinite(end) ||
      end < start
    )
      return;
    const prev = cues.at(-1);
    if (prev && prev.text === text && prev.end >= start) {
      prev.end = Math.max(end, prev.end);
      return;
    }
    cues.push({ start, end, text });
  }
  try {
    if (ext === "json3") {
      for (const e of JSON.parse(data).events) {
        if (!Array.isArray(e.segs)) continue;
        add(
          e.tStartMs / 1000,
          (e.tStartMs + (e.dDurationMs ?? 0)) / 1000,
          e.segs.map((s: { utf8?: string }) => s.utf8 ?? "").join(""),
        );
      }
    } else if (ext === "vtt" && data.trimStart().startsWith("WEBVTT")) {
      for (const block of data.replace(/\r/g, "").split(/\n\s*\n/)) {
        const lines = block.split("\n");
        const i = lines.findIndex((l) => l.includes("-->"));
        if (i < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
        const [from, to] = lines[i].trim().split(/\s+-->\s+/);
        if (!to) continue;
        add(
          stamp(from),
          stamp(to.split(/\s/)[0]),
          lines
            .slice(i + 1)
            .join(" ")
            .replace(/<[^>]*>/g, "")
            .replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&nbsp;", " ")
            .replaceAll("&amp;", "&"),
        );
      }
    }
  } catch {
    throw new Fault("INVALID_SUBTITLE", "Cannot parse captions.");
  }
  ensure(cues.length, "INVALID_SUBTITLE", "No valid caption cues.");
  return cues;
}
export function transcript(
  cues: Cue[],
  start = 0,
  end = Infinity,
  offset = 0,
  limit = 50000,
) {
  const selected = cues.filter(
    (c) => (c.end > start || c.start === start) && c.start < end,
  );
  ensure(
    selected.length,
    "SUBTITLE_NOT_FOUND",
    "No captions in the selected range.",
  );
  const all = selected.map((c) => c.text).join("\n");
  const next = offset + limit;
  return {
    text: all.slice(offset, next),
    truncated: next < all.length,
    nextCursor: next < all.length ? next : null,
    totalCharacters: all.length,
  };
}
