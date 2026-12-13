# Troubleshooting

| Symptom | Next step |
|---|---|
| `portFree` fails | If this is your server, run `npm run verify`. Otherwise choose an unused port and update `PORT`, `PUBLIC_BASE_URL`, and the client URL. |
| Missing Python or yt-dlp | Run `uv sync --locked --python 3.11`. Include `--extra ai` if needed. Check the executable override. |
| Missing FFmpeg | Check `ffmpeg -encoders` for libx264 and `ffprobe -version` in the same terminal as Node. |
| Server unavailable | Check `GET /health` for the process and `GET /ready` for media tools and storage. For Docker inspect `docker compose ps` and private service logs. |
| 401 or 403 | Check token, scope, exact origin, Host header, and proxy forwarding. Use a regular key for media jobs. |
| 429 | Pause and retry. Check queue size, session count, and rate limits. |
| `SOURCE_FORBIDDEN` | The media host refused the stream. Check that you can access the source. Try another available format if permitted. |
| Check link works but the download fails | Metadata and video streams can have different permissions. Check the file limit and available formats. A strict height of 720 excludes a 576 × 1024 portrait video. |
| `STORAGE_QUOTA` | Check free space, temporary files, limits, and volume permissions. Remove only your own unneeded jobs. |
| `FORMAT_UNAVAILABLE` | Call `get-formats`. Check [extractor notes](https://github.com/yt-dlp/yt-dlp/wiki/Extractors) for site restrictions. |
| Missing transcript option | Check the AI extra, the model directory, and the Python interpreter. Restart the server. |
| Expired link | Check `get-download-status`. A new link is available only while the output exists. |
| `INTERRUPTED` | A restart stopped an active job. Submit a new attempt with a fresh key. Queued jobs resume automatically. |

Use the request ID in a tool error to find the matching server log entry. Follow the retry hint. Admins can inspect `GET /metrics` for queue counts, calls, errors, uptime, and cache hits. Never post raw secrets or signed links in reports.
