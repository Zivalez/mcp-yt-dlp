import { $, element, ask, outputPicker, progress } from "./components.js";
import { clearThumbnails, previewButton, syncPreview } from "./preview.js";
const form = $("#create"),
  list = $("#list"),
  setSpeech = outputPicker(form);
let token = "",
  offset = 0,
  sequence = 0;
const statuses = {
  ready: "Ready",
  failed: "Failed",
  processing: "Processing",
  queued: "Queued",
  running: "Fetching",
  cancelled: "Cancelled",
  expired: "Expired",
};
const outputs = {
  clip: "MP4 clip",
  speech: "Transcript",
  frame: "JPEG frame",
  audio: "MP3 audio",
  video: "Video",
};
const failures = {
  FORMAT_UNAVAILABLE: "No matching stream. Check the link or try MP3 audio.",
  SOURCE_FORBIDDEN: "The source denied access to this stream.",
  MEDIA_ERROR:
    "The source or media could not be processed. Check the link and try again.",
  ACCESS_REQUIRED: "This source requires authorized access.",
  INVALID_RANGE: "The selected time is outside the video.",
  FILE_TOO_LARGE: "This file exceeds the server limit.",
  SOURCE_RATE_LIMITED: "The source is busy. Try again later.",
};
const date = (value) =>
  new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
async function api(name, args) {
  const response = await fetch("/api/jobs/" + name, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(90000),
  });
  if (response.status === 401)
    throw Error("Open Server access and enter your token.");
  if (response.status === 403) throw Error("Access denied.");
  if (response.status === 429)
    throw Error("Too many requests. Try again later.");
  const data = await response.json();
  if (!response.ok)
    throw Error(data.message || data.error || "Request failed.");
  return data;
}
function render(job) {
  const row = element("article"),
    info = element("div"),
    actions = element("div");
  row.id = "job-" + job.jobId;
  actions.className = "row";
  info.append(
    element(
      "b",
      (outputs[job.operation] ?? "Media") + " · " + job.jobId.slice(0, 8),
    ),
    element(
      "small",
      [
        date(job.createdAt),
        job.size_human,
        failures[job.reason] || job.reason,
        job.expiresAt && "Expires " + date(job.expiresAt),
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  );
  const active = ["running", "queued", "processing"].includes(job.status);
  if (active) info.append(progress(job.progress?.percent));
  const status = element("span", statuses[job.status]);
  status.className = "status " + job.status;
  row.append(info, status);
  if (job.download_url) {
    const link = element("a", "Download"),
      url = new URL(job.download_url);
    link.href = url.pathname + url.search;
    if (["video", "clip", "audio", "frame"].includes(job.operation)) {
      const preview = previewButton(job, outputs[job.operation], link);
      actions.append(preview);
    }
    actions.append(link);
  }
  if (active || job.status === "ready") {
    const button = element("button", active ? "Cancel" : "Delete");
    button.onclick = async () => {
      if (
        !(await ask(
          button.textContent + " this job?",
          active
            ? "This stops the job and discards partial files."
            : "This removes the file and revokes its download link.",
          active ? "Stop job" : "Delete file",
        ))
      )
        return;
      button.disabled = true;
      try {
        await api(active ? "cancel-download" : "delete-download", {
          jobId: job.jobId,
        });
        await refresh();
        $("#refresh").focus();
      } catch (e) {
        $("#summary").textContent = e.message;
      } finally {
        button.disabled = false;
      }
    };
    actions.append(button);
  }
  if (actions.childElementCount) row.append(actions);
  return row;
}
async function refresh() {
  const seq = ++sequence;
  $("#refresh").disabled = true;
  try {
    const data = await api("list-downloads", { limit: 10, offset });
    if (seq !== sequence) return;
    if (!data.jobs.length && offset > 0) {
      offset -= 10;
      return refresh();
    }
    $("#summary").textContent = "";
    $("#page").textContent = "Page " + (offset / 10 + 1);
    $("#pages").hidden = !offset && data.nextCursor == null;
    $("#prev").disabled = !offset;
    $("#next").disabled = data.nextCursor == null;
    setSpeech(data.aiEnabled);
    $("#retention").hidden = !data.jobs.length;
    const focused = document.activeElement,
      id = focused.closest("article")?.id;
    const empty = element("div");
    empty.className = "empty";
    empty.append(
      element("b", "No jobs yet"),
      element("p", "Add a link above to start your first job."),
    );
    syncPreview(data.jobs);
    if (!data.jobs.length) {
      clearThumbnails(list);
      list.replaceChildren(empty);
    } else {
      // Keep loaded thumbnails intact during the five-second status poll.
      const rows = data.jobs.map((job) => {
        const current = document.getElementById("job-" + job.jobId);
        const url = job.download_url && new URL(job.download_url);
        return url &&
          current?.querySelector("a")?.getAttribute("href") ===
            url.pathname + url.search
          ? current
          : render(job);
      });
      for (const child of [...list.children])
        if (!rows.includes(child)) {
          clearThumbnails(child);
          child.remove();
        }
      rows.forEach((row, index) => {
        if (list.children[index] !== row)
          list.insertBefore(row, list.children[index] ?? null);
      });
    }
    if (id && !focused.isConnected)
      document
        .getElementById(id)
        ?.querySelector(focused.localName)
        ?.focus({ preventScroll: true });
  } catch (e) {
    if (seq === sequence) {
      syncPreview([]);
      clearThumbnails(list);
      list.replaceChildren();
      $("#pages").hidden = true;
      $("#summary").textContent = e.message;
    }
  } finally {
    if (seq === sequence) $("#refresh").disabled = false;
  }
}
$("#auth").onclick = async () => {
  const value = await ask(
    "Server access",
    "This tab keeps your token in memory. Leave the field blank to sign out.",
    "Apply",
    true,
  );
  if (value === null) return;
  token = value;
  resetSource();
  syncPreview([]);
  clearThumbnails(list);
  offset = 0;
  $("#error").textContent = "";
  list.replaceChildren();
  refresh();
};
$("#refresh").onclick = refresh;
$("#next").onclick = () => {
  offset += 10;
  refresh();
};
$("#prev").onclick = () => {
  offset = Math.max(0, offset - 10);
  refresh();
};
const validTime = (value) =>
  /^\d+(\.\d+)?$/.test(value) && Number.isFinite(+value);
function validate({ url, mode, start, end }) {
  if (!URL.canParse(url) || !/^https?:\/\//i.test(url)) {
    form.url.focus();
    throw Error("Enter a full HTTP or HTTPS link.");
  }
  if (["clip", "frame"].includes(mode) && !validTime(start)) {
    form.start.focus();
    throw Error("Enter a time of zero seconds or more.");
  }
  if (
    mode === "clip" &&
    (!validTime(end) || +end <= +start || +end - +start > 600)
  ) {
    form.end.focus();
    throw Error(
      "Choose an end time after the start. Clips can be up to 600 seconds long.",
    );
  }
}
let checked;
const source = $("#source"),
  confirm = $("#confirm");
function resetSource() {
  checked = undefined;
  source.hidden = true;
  $("#hint").hidden = false;
  $("#source b").textContent = $("#source small").textContent = "";
  $("#source canvas").hidden = true;
  $("#error").textContent = "";
}
form.url.oninput = resetSource;
$("#modes").addEventListener("change", resetSource);
async function showSource(url, mode) {
  resetSource();
  const info = await api("get-video-info", { url });
  const { title, uploader, extractor, duration, image, live_status } = info;
  $("#source b").textContent = title || new URL(url).hostname;
  $("#source small").textContent = [
    uploader,
    extractor,
    duration !== "unknown" && duration,
    outputs[mode],
  ]
    .filter(Boolean)
    .join(" · ");
  const canvas = $("#source canvas");
  if (image) {
    try {
      const bytes = Uint8Array.from(atob(image.bytes), (ch) =>
        ch.charCodeAt(0),
      );
      const bitmap = await createImageBitmap(
        new Blob([bytes], { type: image.type }),
        { resizeWidth: 320 },
      );
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      bitmap.close();
      canvas.hidden = false;
    } catch {
      // A missing or unsupported cover should not block a download.
    }
  }
  source.hidden = false;
  $("#hint").hidden = true;
  confirm.hidden = ["is_live", "is_upcoming"].includes(live_status);
  if (confirm.hidden)
    throw Error("Live and upcoming streams cannot be downloaded.");
  checked = { url, mode, duration: info.duration_seconds };
  confirm.textContent =
    mode === "speech"
      ? "Transcribe audio"
      : "Fetch " + (mode === "video" ? "video" : outputs[mode]);
}
form.onsubmit = (e) => {
  e.preventDefault();
  run(false);
};
confirm.onclick = () => run(true);
async function run(approved) {
  if (form.inert) return;
  const args = Object.fromEntries(new FormData(form)),
    { mode, url, start, end } = args;
  $("#error").textContent = "";
  try {
    if (!approved && mode !== "playlist") resetSource();
    validate(args);
    if (approved && (checked?.url !== url || checked.mode !== mode)) {
      resetSource();
      throw Error("Check the link again.");
    }
    if (
      approved &&
      checked.duration > 0 &&
      ((mode === "clip" && +end > checked.duration + 0.05) ||
        (mode === "frame" && +start >= checked.duration))
    )
      throw Error("Choose a time within the video duration.");
    form.inert = true;
    $("section").inert = true;
    $("#auth").disabled = true;
    $("#submit").textContent = approved ? "Working…" : "Checking…";
    if (!approved && mode !== "playlist") {
      await showSource(url, mode);
      return;
    }
    if (mode === "playlist") {
      const { items, previewToken } = await api("download-playlist", { url });
      if (!items.length) throw Error("This playlist is empty.");
      if (
        !(await ask(
          "Fetch these items on the server?",
          items.map((x, i) => i + 1 + ". " + (x.title || x.url)).join("\n"),
          "Fetch selection",
        ))
      )
        return;
      await api("download-playlist", {
        url,
        previewToken,
        confirm: true,
        idempotencyKey: crypto.randomUUID(),
      });
    } else if (mode === "speech") {
      if (
        !(await ask(
          "Transcribe audio?",
          "Whisper processes up to 30 minutes on this server. The JSON transcript expires like other downloads.",
          "Transcribe",
        ))
      )
        return;
      await api("transcribe-audio", { url, consent: true });
    } else if (mode === "clip")
      await api("download-section", { url, start: +start, end: +end });
    else if (mode === "frame") await api("extract-frame", { url, at: +start });
    else
      await api("download-video", {
        url,
        background: true,
        audio_only: mode === "audio",
        idempotencyKey: crypto.randomUUID(),
      });
    form.url.value = "";
    resetSource();
    offset = 0;
    await refresh();
  } catch (e) {
    $("#error").textContent = e.message;
  } finally {
    if (form.inert) {
      form.inert = false;
      $("section").inert = false;
      $("#auth").disabled = false;
      $("#submit").textContent =
        form.mode.value === "playlist" ? "Preview" : "Check link";
      (checked && !approved ? confirm : form.url).focus();
    }
  }
}
refresh();
setInterval(() => {
  if (
    !document.hidden &&
    $("#overlay").hidden &&
    !form.inert &&
    !$("#refresh").disabled
  )
    refresh();
}, 5000);
