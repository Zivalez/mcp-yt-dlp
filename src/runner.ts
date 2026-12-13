import { unlink, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { Fault, ensure } from "./errors.ts";
import { video } from "./media.ts";
import { finalFile } from "./files.ts";
export type Progress = {
  phase: "running" | "processing";
  bytes: number;
  total: number | null;
  speed: number | null;
  eta: number | null;
};
type Options = {
  timeout: number;
  buffer?: number;
  signal?: AbortSignal;
  cwd?: string;
  proxy?: string;
  onLine?: (s: string) => void;
};
function classify(s: string) {
  if (/requested format|no video formats/i.test(s))
    return new Fault(
      "FORMAT_UNAVAILABLE",
      "No matching media. Check get-formats or try auto.",
    );
  if (/sign in|login required|private video|cookies are required/i.test(s))
    return new Fault("ACCESS_REQUIRED", "Source requires authorized access.");
  if (/HTTP Error 403|403 Forbidden/i.test(s))
    return new Fault(
      "SOURCE_FORBIDDEN",
      "The source refused access to this stream. Check the link or try another format.",
    );
  if (/HTTP Error 429|429 Too Many Requests|too many requests/i.test(s))
    return new Fault(
      "SOURCE_RATE_LIMITED",
      "Source rate limited. Try later.",
      true,
    );
  if (/no space left/i.test(s))
    return new Fault("DISK_FULL", "Not enough space.");
  if (/timed out|temporar|HTTP Error 50[234]/i.test(s))
    return new Fault(
      "TEMPORARY_SOURCE_ERROR",
      "Temporary source failure.",
      true,
    );
  return new Fault(
    "MEDIA_ERROR",
    "Unable to process this media. Check source access and format.",
  );
}
export function command(bin: string, args: string[], o: Options) {
  return new Promise<string>((ok, fail) => {
    if (o.signal?.aborted)
      return fail(new Fault("CANCELLED", "Operation cancelled."));
    const env: NodeJS.ProcessEnv = {
      PYTHONIOENCODING: "utf-8",
      PYTHONNOUSERSITE: "1",
      PYTHONSAFEPATH: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      HF_HUB_OFFLINE: "1",
      AV_LOG_FORCE_NOCOLOR: "1",
      LANG: "C.UTF-8",
    };
    for (const key of [
      "PATH",
      "SystemRoot",
      "WINDIR",
      "PATHEXT",
      "TEMP",
      "TMP",
      "TMPDIR",
      "SSL_CERT_FILE",
    ])
      if (process.env[key]) env[key] = process.env[key];
    if (o.proxy)
      Object.assign(env, {
        HTTP_PROXY: o.proxy,
        HTTPS_PROXY: o.proxy,
        http_proxy: o.proxy,
        https_proxy: o.proxy,
      });
    const windows = process.platform === "win32";
    const offline =
      process.env.MCP_OFFLINE_GUARD === "1" &&
      (bin === "ffmpeg" ||
        bin === "ffprobe" ||
        args[0] === fileURLToPath(new URL("./speech.py", import.meta.url)));
    const p = spawn(
      offline ? "/usr/bin/python3" : bin,
      offline ? ["-I", "/app/src/offline.py", bin, ...args] : args,
      {
        cwd: o.cwd,
        windowsHide: true,
        detached: !windows,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "",
      err = "",
      bytes = 0,
      reason: Fault | undefined,
      kill: NodeJS.Timeout | undefined;
    function stop(e: Fault) {
      if (reason) return;
      reason = e;
      const pid = p.pid;
      if (!pid) return;
      if (windows) {
        const task = spawn(
          join(
            process.env.SystemRoot || "C:\\Windows",
            "System32",
            "taskkill.exe",
          ),
          ["/PID", String(pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
        task.on("error", () => p.kill());
        task.on("close", () => {
          if (p.exitCode === null) p.kill();
        });
      } else {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {}
        kill = setTimeout(() => {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {}
        }, 1000);
      }
    }
    const cancel = () => stop(new Fault("CANCELLED", "Operation cancelled."));
    const timer = setTimeout(
      () => stop(new Fault("TIMEOUT", "Operation timed out.", true)),
      o.timeout,
    );
    o.signal?.addEventListener("abort", cancel, { once: true });
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", (s: string) => {
      if (reason) return;
      bytes += Buffer.byteLength(s);
      if (bytes > (o.buffer ?? 32 * 1024 * 1024))
        return stop(
          new Fault("OUTPUT_LIMIT", "Output too large. Narrow the request."),
        );
      out += s;
      if (o.onLine) {
        const lines = out.split(/[\r\n]+/);
        out = lines.pop() ?? "";
        for (const line of lines) {
          if (line.startsWith("PROG ") || line.startsWith("PROCESS"))
            o.onLine(line);
          else if (line.trim()) resultLines.push(line);
        }
      }
    });
    const resultLines: string[] = [];
    let rest = "";
    p.stderr.on("data", (s: string) => {
      err = (err + s).slice(-8192);
      if (o.onLine) {
        const lines = (rest + s).split(/[\r\n]+/);
        rest = (lines.pop() ?? "").slice(-2048);
        for (const l of lines) o.onLine(l);
      }
    });
    p.on("error", () => {
      reason = new Fault(
        "DEPENDENCY_MISSING",
        "A required media executable is unavailable.",
      );
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", cancel);
      if (kill) {
        clearTimeout(kill);
        try {
          process.kill(-p.pid!, "SIGKILL");
        } catch {}
      }
      if (reason) fail(reason);
      else if (code !== 0) fail(classify(err));
      else if (
        /WARNING: \[youtube\] (?:This video is unavailable|Video unavailable)/i.test(
          err,
        )
      )
        fail(new Fault("SOURCE_UNAVAILABLE", "The video is unavailable."));
      else ok([...resultLines, out].join("\n"));
    });
  });
}
export type Runtime = {
  model?: string;
  python?: string;
  threads?: boolean;
  bin: string;
  proxy?: string;
  timeout: number;
  buffer: number;
  downloadTimeout: number;
  maxBytes: number;
};
export const runtimeArgs = [
  "--ignore-config",
  "--no-cache-dir",
  "--no-plugin-dirs",
  "--downloader",
  "dash,m3u8:native",
  "--postprocessor-args",
  "ffmpeg_i:-protocol_whitelist file,pipe",
  "--js-runtimes",
  "node",
  "--no-playlist",
  "--socket-timeout",
  "15",
  "--retries",
  "2",
  "--fragment-retries",
  "2",
  "--no-color",
];
function base(rt: Runtime, cookies?: string) {
  return [
    ...runtimeArgs,
    ...(rt.proxy ? ["--proxy", rt.proxy] : []),
    ...(cookies ? ["--cookies", cookies] : []),
  ];
}
export async function inspect(
  rt: Runtime,
  url: string,
  options: {
    signal?: AbortSignal;
    cookies?: string;
    format?: string;
    page?: [number, number];
  } = {},
) {
  const { signal, cookies, format, page } = options;
  const raw = await command(
    rt.bin,
    [
      ...base(rt, cookies),
      "-J",
      "--ignore-no-formats-error",
      ...(page
        ? ["--flat-playlist", "--playlist-items", page.join(":")]
        : ["--playlist-end", "1"]),
      ...(format ? ["-f", format] : []),
      "--",
      url,
    ],
    { ...rt, signal },
  );
  try {
    return video.parse(JSON.parse(raw));
  } catch {
    throw new Fault("INVALID_METADATA", "Source returned unusable metadata.");
  }
}
export type Download = {
  action?:
    | { kind: "clip"; start: number; end: number }
    | { kind: "frame"; at: number }
    | { kind: "speech"; language?: string };
  url: string;
  format?: string;
  height?: number;
  audio_only?: boolean;
};
export function videoSelection(d: Pick<Download, "format" | "height">) {
  // An explicit height is a hard cap. Auto uses the shorter edge for portrait
  // media and prefers known dimensions over unverified fallback streams.
  if (d.format && d.format !== "auto") return ["-f", d.format];
  if (d.height)
    return ["-f", `bv*[height<=${d.height}]+ba/b[height<=${d.height}]`];
  return [
    "-f",
    "bv*[height>0]+ba/b[height>0]/bv*+ba/b",
    "-S",
    "vcodec:h264,res:720,acodec:aac",
  ];
}
export async function download(
  rt: Runtime,
  d: Download,
  dir: string,
  signal: AbortSignal,
  onProgress: (p: Progress) => void,
  cookies?: string,
) {
  const args = [
    ...base(rt, cookies),
    "--max-filesize",
    String(rt.maxBytes),
    "--playlist-end",
    "1",
    "--no-simulate",
    "--no-mtime",
    "--newline",
    "--progress",
    "--progress-delta",
    "0.5",
    "--progress-template",
    "download:PROG %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s",
    "--progress-template",
    "postprocess:PROCESS",
    "--print",
    "after_move:filepath",
    "--match-filter",
    "!is_live & !is_upcoming & !playlist_id",
    ...(d.audio_only
      ? ["-x", "--audio-format", "mp3"]
      : [...videoSelection(d), "--merge-output-format", "mp4"]),
    "-o",
    join(dir, "media.%(ext)s"),
    "--",
    d.url,
  ];
  const raw = await command(rt.bin, args, {
    ...rt,
    cwd: dir,
    timeout: rt.downloadTimeout,
    signal,
    onLine: (line) => {
      if (!line.startsWith("PROG ") && !line.startsWith("PROCESS")) return;
      const [bytes, total, speed, eta] = line
        .split(" ")
        .slice(1)
        .map((s) => (Number.isFinite(Number(s)) ? Number(s) : null));
      onProgress({
        phase: line.startsWith("PROCESS") ? "processing" : "running",
        bytes: bytes ?? 0,
        total: total ?? null,
        speed: speed ?? null,
        eta: eta ?? null,
      });
    },
  });
  ensure(
    raw.trim(),
    "FORMAT_UNAVAILABLE",
    "No output. Check size, duration and selected format.",
  );
  const file = await finalFile(dir, raw);
  ensure(
    file.size <= rt.maxBytes,
    "FILE_TOO_LARGE",
    "Media exceeds the size limit.",
  );
  const probe = await command(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-show_entries",
      "stream=codec_name,codec_type,height:stream_disposition=attached_pic",
      "-of",
      "json",
      file.path,
    ],
    { timeout: 15000, buffer: 65536, signal },
  );
  const streams: {
    codec_type: string;
    codec_name: string;
    height?: number;
    disposition?: { attached_pic?: number };
  }[] = JSON.parse(probe).streams;
  const visual = streams.filter(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  ensure(
    d.audio_only ? streams.some((s) => s.codec_name === "mp3") : visual.length,
    "INVALID_MEDIA",
    "Media did not contain the requested stream.",
  );
  if (d.height)
    ensure(
      visual.every((s) => s.height && s.height <= d.height!),
      "FORMAT_UNAVAILABLE",
      "Resolution exceeds requested limit.",
    );
  if (!d.action) return file;
  onProgress({
    phase: "processing",
    bytes: file.size,
    total: file.size,
    speed: null,
    eta: null,
  });
  return transform(rt, d.action, file.path, dir, signal);
}
export async function transform(
  rt: Runtime,
  a: NonNullable<Download["action"]>,
  source: string,
  dir: string,
  signal: AbortSignal,
) {
  const opts = { timeout: rt.downloadTimeout, signal, cwd: dir };
  const ext = a.kind === "clip" ? "mp4" : a.kind === "frame" ? "jpg" : "json";
  const dest = join(dir, "media." + ext);
  const temp = join(dir, "media.result." + ext);
  const common = [
    "-nostdin",
    "-v",
    "error",
    "-protocol_whitelist",
    "file,pipe",
    "-threads",
    "2",
  ];
  if (a.kind === "speech") {
    ensure(
      rt.model && rt.python,
      "AI_DISABLED",
      "Configure a local Whisper model first.",
    );
    const wav = join(dir, "media.wav");
    await command(
      "ffmpeg",
      [
        ...common,
        "-i",
        source,
        "-vn",
        "-t",
        "1801",
        "-ar",
        "16000",
        "-ac",
        "1",
        wav,
      ],
      opts,
    );
    const seconds = await probeSeconds(wav, signal);
    ensure(seconds <= 1800, "DURATION_LIMIT", "Speech limit is 30 minutes.");
    await command(
      rt.python,
      [
        fileURLToPath(new URL("./speech.py", import.meta.url)),
        rt.model,
        wav,
        temp,
        a.language ?? "auto",
      ],
      opts,
    );
    await unlink(wav);
  } else {
    const start = a.kind === "clip" ? a.start : a.at;
    const duration = await probeSeconds(source, signal);
    ensure(
      start >= 0 &&
        start < duration &&
        (a.kind === "frame" ||
          (a.end > start && a.end <= duration + 0.05 && a.end - start <= 600)),
      "INVALID_RANGE",
      "Requested time is outside the video.",
    );
    await command(
      "ffmpeg",
      [
        ...common,
        "-ss",
        String(start),
        "-i",
        source,
        ...(a.kind === "frame"
          ? ["-frames:v", "1", "-q:v", "2"]
          : [
              "-t",
              String(a.end - start),
              "-map",
              "0:v:0",
              "-map",
              "0:a:0?",
              "-c:v",
              "libx264",
              "-preset",
              "veryfast",
              "-threads",
              "2",
              "-c:a",
              "aac",
              "-movflags",
              "+faststart",
            ]),
        temp,
      ],
      opts,
    );
    if (a.kind === "clip")
      ensure(
        Math.abs((await probeSeconds(temp, signal)) - (a.end - start)) < 0.25,
        "INVALID_OUTPUT",
        "Unexpected clip duration.",
      );
  }
  await unlink(source);
  await rename(temp, dest);
  const output = await finalFile(dir, dest);
  ensure(output.size <= rt.maxBytes, "FILE_TOO_LARGE", "Result exceeds limit.");
  return output;
}
async function probeSeconds(path: string, signal: AbortSignal) {
  return Number(
    await command(
      "ffprobe",
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        path,
      ],
      { timeout: 15000, signal },
    ),
  );
}
