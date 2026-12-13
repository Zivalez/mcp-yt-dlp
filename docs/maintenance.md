# Update or uninstall

1. Record the revision, project folder, Compose project name, and features. Stop the server. Back up the private configuration and download directory or named volume, including SQLite.
2. Check for local changes. Review the release and use `git pull --ff-only` on a clean tracking branch, or select a release tag.
3. Run `uv sync --locked` and `npm ci --ignore-scripts`. Keep `--extra ai` on AI installations. Run `npm run doctor` and `npm start`. Docker users should run `docker compose up --build -d --wait` with the original project name and overlays.
4. Repeat the [local checks](installation.md) or [deployment checks](deployment.md). To roll back, restore the previous revision and matching data backup.

## Restart and cleanup

Keep the same `DOWNLOADS_DIR` or Docker volume, including SQLite. Each job stores its own timestamps. Restarting the server or changing the default lifetime does not extend existing deadlines.

| Job state | What happens on restart |
|---|---|
| Queued | The server resumes the queue after cleanup. Cancel unwanted jobs before stopping. |
| Downloading or processing | Interrupted jobs show `INTERRUPTED`. Submit a new request to retry. |
| Ready | The file stays available until its original expiry, normally two hours after completion. If the signing key changed, get a fresh link from Job history or `get-download-status`. |
| Expired, failed, or cancelled | The server removes managed files and keeps the history entry for about 24 hours from expiry, failure, or cancellation. If both deadlines passed offline, one startup can clear both. |

Cleanup runs at startup, about once a minute while running, and during a graceful shutdown. It retries failed deletions and keeps the associated record until cleanup succeeds. It never removes copies saved to your device.

While the server is off, files remain on disk. For deletion on a schedule, keep the service running and monitor cleanup failures. If you only run it occasionally, delete sensitive files from Job history before stopping. Protect backups and configure version retention separately for S3.

## Uninstall

Stop the native service with Ctrl+C or its service manager. For Docker use `docker compose down` to retain the volume. Remove only the matching MCP entry from clients. Revoke issued tokens and remove dedicated proxy routes. Keep files, secrets, and backups until the owner approves deletion. Preserve shared tools and unrelated volumes.

### Upgrade from 1.x

- Back up the previous download folder. Version 2 creates `managed-v2` inside `DOWNLOADS_DIR` and leaves previous files untouched outside it. Old static links stop working. Protect the SQLite files and volume since queued requests can contain sensitive URLs. Cleanup only visits managed job paths. Links are checked on every new request and physical cleanup runs approximately once per minute.
- Remove `YTDLP_EXTRA_ARGS`. Per-machine yt-dlp config files and plugins are disabled. Use the pinned [Python dependencies](../pyproject.toml) and the [Node runtime for EJS](https://github.com/yt-dlp/yt-dlp/wiki/EJS). The single-user cookie source is copied into private temporary storage per operation. Global cookies are refused with OAuth or multiple API keys.
- To roll back, stop the server and restore the old version with its original volume. Keep the version 2 database separate.
