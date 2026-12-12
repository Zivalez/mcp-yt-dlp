"""Offline transcription. No network model lookup, secrets or transcript logging."""

import json
import sys

from faster_whisper import WhisperModel

model_path, audio, output, language = sys.argv[1:]
model = WhisperModel(
    model_path, device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True
)
segments, info = model.transcribe(
    audio,
    language=None if language == "auto" else language,
    beam_size=3,
    vad_filter=True,
)
rows = [
    {"start": s.start, "end": s.end, "text": s.text.strip()}
    for s in segments
    if s.text.strip()
]
if not rows:
    raise ValueError("No speech detected")
with open(output, "x", encoding="utf-8") as stream:
    json.dump(
        {
            "language": info.language,
            "segments": rows,
            "text": " ".join(row["text"] for row in rows),
        },
        stream,
        ensure_ascii=False,
    )
