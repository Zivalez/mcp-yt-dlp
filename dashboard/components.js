export const $ = (s) => document.querySelector(s);
export function element(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}
const outputs = [
  ["video", "Video", "video"],
  ["audio", "MP3 audio", "audio-lines"],
  ["clip", "MP4 clip", "scissors"],
  ["frame", "JPEG frame", "scan"],
  ["playlist", "Playlist", "list-video"],
  ["speech", "Transcript", "captions"],
];
export function outputPicker(form) {
  for (const [value, title, icon] of outputs) {
    const label = element("label"),
      input = element("input"),
      image = element("img");
    input.type = "radio";
    input.name = "mode";
    input.value = value;
    input.checked = value === "video";
    image.src = "icons/" + icon + ".svg";
    image.alt = "";
    image.width = image.height = 22;
    label.append(input, image, element("span", title));
    if (value === "speech") label.hidden = true;
    $("#modes").append(label);
  }
  function update() {
    const mode = form.mode.value;
    $("#times").hidden = !["clip", "frame"].includes(mode);
    $("#until").hidden = mode !== "clip";
    $("#from span").textContent =
      mode === "clip" ? "Start (seconds)" : "Time (seconds)";
    $("#submit").textContent = mode === "playlist" ? "Preview" : "Check link";
  }
  $("#modes").onchange = update;
  return (enabled) => {
    const speech = form.querySelector("[value=speech]");
    speech.disabled = !enabled;
    speech.parentElement.hidden = !enabled;
    if (!enabled && speech.checked) {
      form.querySelector("[value=video]").checked = true;
      update();
    }
  };
}
export function ask(title, detail, action, login = false) {
  const overlay = $("#overlay"),
    panel = $("#prompt"),
    field = panel.elements.token,
    previous = document.activeElement;
  $("#question").textContent = title;
  $("#explanation").textContent = detail;
  $("#credentials").hidden = !login;
  $("#accept").textContent = action;
  $("#workspace").inert = true;
  overlay.hidden = false;
  const first = login ? field : $("#dismiss");
  first.focus();
  return new Promise((resolve) => {
    function finish(accepted) {
      const value = login ? field.value.trim() : true;
      panel.reset();
      overlay.hidden = true;
      $("#workspace").inert = false;
      previous?.focus();
      resolve(accepted ? value : null);
    }
    panel.onsubmit = (e) => {
      e.preventDefault();
      finish(true);
    };
    $("#dismiss").onclick = () => finish(false);
    panel.onkeydown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
      if (e.key !== "Tab") return;
      const last = $("#accept");
      if (
        (document.activeElement === first && e.shiftKey) ||
        (document.activeElement === last && !e.shiftKey)
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
  });
}
export function progress(percent) {
  const track = element("div");
  track.className = "progress";
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-label", "Download progress");
  if (percent != null) {
    const value = Math.min(100, Math.max(0, Math.round(percent)));
    track.setAttribute("aria-valuenow", String(value));
    const fill = element("span");
    fill.style.width = value + "%";
    track.append(fill);
  }
  return track;
}
