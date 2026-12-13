import { element } from "./components.js";

let current;
const thumbnails = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    thumbnails.unobserve(target);
    target.src = target.dataset.src;
    delete target.dataset.src;
  }
});

export function clearThumbnails(container) {
  for (const video of container.querySelectorAll(".preview video"))
    thumbnails.unobserve(video);
}
export function syncPreview(jobs) {
  if (current && !jobs.some((job) => job.download_url === current.url))
    current.panel.close();
}

function clock(seconds) {
  const n = Math.floor(seconds || 0);
  const pair = (v) => String(v).padStart(2, "0");
  return (
    (n >= 3600
      ? Math.floor(n / 3600) + ":" + pair(Math.floor(n / 60) % 60)
      : Math.floor(n / 60)) +
    ":" +
    pair(n % 60)
  );
}

function controls(media, fail) {
  const bar = element("div"),
    play = element("button", "Play"),
    seek = element("input"),
    time = element("span", "0:00"),
    sound = element("button", "Mute");
  bar.className = "transport";
  play.className = "primary";
  seek.type = "range";
  seek.setAttribute("aria-label", "Playback position");
  seek.min = seek.value = "0";
  seek.step = "0.1";
  seek.disabled = true;
  seek.oninput = () => {
    media.currentTime = seek.valueAsNumber;
  };
  function update() {
    if (!Number.isFinite(media.duration) || !media.duration) return;
    seek.max = String(media.duration);
    seek.disabled = false;
    seek.value = String(media.currentTime);
    seek.style.setProperty(
      "--played",
      (media.currentTime / media.duration) * 100 + "%",
    );
    time.textContent = clock(media.currentTime) + " / " + clock(media.duration);
    seek.setAttribute("aria-valuetext", time.textContent);
  }
  media.ondurationchange = media.ontimeupdate = update;
  play.onclick = () => {
    if (!media.paused) media.pause();
    else
      media.play().catch((e) => {
        if (e.name !== "AbortError") fail();
      });
  };
  media.onplay = () => {
    play.textContent = "Pause";
  };
  media.onpause = () => {
    play.textContent = "Play";
  };
  sound.onclick = () => {
    media.muted = !media.muted;
  };
  media.onvolumechange = () => {
    sound.textContent = media.muted ? "Unmute" : "Mute";
  };
  bar.append(play, seek, time, sound);
  return bar;
}

function openPreview(job, label, link) {
  const panel = element("dialog"),
    header = element("div"),
    heading = element("h2", label + " preview"),
    close = element("button", "Close"),
    details = element("small"),
    notice = element("p", "Loading preview…"),
    frame = job.operation === "frame",
    audio = job.operation === "audio",
    media = element(frame ? "img" : audio ? "audio" : "video");
  panel.className = "viewer";
  panel.setAttribute("aria-labelledby", "preview-title");
  heading.id = "preview-title";
  header.className = "row";
  header.append(heading, close);
  notice.setAttribute("role", "status");
  const format = job.filename?.split(".").pop().toUpperCase();
  function describe(width, height, duration) {
    details.textContent = [
      format,
      width && width + " × " + height,
      Number.isFinite(duration) && clock(duration),
      job.size_human,
      job.jobId.slice(0, 8),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  describe();
  panel.append(header, details, notice, media);
  function fail() {
    notice.hidden = false;
    notice.textContent =
      "Preview unavailable. Download the file to try another player, or refresh if the link expired.";
    media.hidden = true;
    panel.querySelector(".transport")?.remove();
  }
  media.onerror = fail;
  if (frame) {
    media.alt = "Extracted video frame";
    media.onload = () => {
      notice.hidden = true;
      describe(media.naturalWidth, media.naturalHeight);
    };
  } else {
    media.preload = "metadata";
    media.playsInline = true;
    media.onloadedmetadata = () => {
      notice.hidden = true;
      describe(media.videoWidth, media.videoHeight, media.duration);
    };
    panel.append(controls(media, fail));
  }
  close.onclick = () => panel.close();
  panel.onclose = () => {
    media.onerror = null;
    media.removeAttribute("src");
    if (!frame) media.load();
    panel.remove();
    if (current?.panel === panel) current = undefined;
  };
  current = { panel, url: job.download_url };
  document.body.append(panel);
  panel.showModal();
  media.src = link.href;
}

export function previewButton(job, label, link) {
  const button = element("button", "Preview");
  button.className = "preview";
  button.setAttribute("aria-haspopup", "dialog");
  if (job.operation === "audio") {
    const icon = element("img");
    icon.alt = "";
    icon.src = "icons/audio-lines.svg";
    button.prepend(icon);
  } else {
    const frame = job.operation === "frame";
    const thumb = element(frame ? "img" : "video");
    thumb.setAttribute("aria-hidden", "true");
    if (frame) {
      thumb.alt = "";
      thumb.loading = "lazy";
      thumb.src = link.href;
    } else {
      thumb.muted = true;
      thumb.playsInline = true;
      thumb.preload = "metadata";
      thumb.dataset.src = link.href;
      thumbnails.observe(thumb);
    }
    thumb.onerror = () => thumb.remove();
    button.prepend(thumb);
  }
  button.onclick = () => openPreview(job, label, link);
  return button;
}
