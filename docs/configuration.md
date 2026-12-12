# Configuration

`npm start` reads `.env`. Shell variables take priority. Docker Compose forwards only the settings in [compose.yaml](../compose.yaml). Keep [.env.example](../.env.example) free of secrets.

## Required for shared or remote use

`HOST` defaults to `127.0.0.1` and `PORT` to `3000`. Compose listens on `0.0.0.0` inside the container and maps the host port to loopback. Set `PUBLIC_BASE_URL` to the exact external origin. Public origins require HTTPS.

Configure `API_KEYS` or OAuth, plus an independent `SIGNING_KEY` of at least 32 characters. API keys are a JSON map of user IDs to unique tokens of at least 32 characters each. The `admin` account can read diagnostics. Use a separate ID for each regular user. Rotate leaked tokens. Rotating the signing key revokes existing download links. Local restarts without a configured key also invalidate links.

The dashboard page is public. Its job API uses the same permissions as MCP. Select **Server access** to enter a token. Reload to clear it from tab memory.

### Optional OAuth

Set `OAUTH_ISSUER`, `OAUTH_JWKS_URL`, and `PUBLIC_BASE_URL` to HTTPS URLs. Discovery uses `/.well-known/oauth-protected-resource/mcp`. Your identity provider handles consent and token issuance. The server verifies RS256, ES256, or EdDSA signatures. Tokens need an issuer, expiry, subject, audience matching the public origin plus `/mcp`, and a space-separated scope claim.

| Scope | Access |
|---|---|
| `media:read` | Search, metadata, captions |
| `media:download` | Job management |
| `media:admin` | Diagnostics and metrics |

## Optional settings

| Setting | Default and use |
|---|---|
| `DOWNLOADS_DIR` | `./downloads`. One instance per volume. Keep SQLite and queued URLs private. |
| `DOWNLOADS_TTL_MINUTES` | 120 minutes. Links expire before physical cleanup. |
| `MAX_FILE_MB`, `MAX_STORAGE_MB`, `MIN_FREE_MB` | 500 MiB per file, 2048 MiB total, 256 MiB reserve. Set disk quotas for temporary files. |
| `MAX_DOWNLOADS`, `MAX_QUEUE`, `MAX_METADATA` | One active download, ten waiting jobs, two concurrent metadata requests. |
| `MAX_SESSIONS`, `SESSION_IDLE_MINUTES` | 100 sessions and 30 idle minutes. |
| `REQUESTS_PER_MINUTE`, `METADATA_CACHE_SECONDS` | 120 requests and 30 seconds. Limits use process memory. The immediate peer may be a proxy. Cache entries are private to each caller. |
| `DOWNLOAD_TIMEOUT_MS`, `YTDLP_TIMEOUT_MS`, `YTDLP_MAX_BUFFER` | 600000 ms for downloads, 60000 ms for metadata, 33554432 bytes of command output. |
| `ALLOWED_ORIGINS` | Extra browser origins, separated by commas. Use exact origins. |
| `ALLOWED_MEDIA_HOSTS` | Optional comma-separated hosts. Include required API, CDN, and caption hosts. HTTP and HTTPS use standard ports. |
| `LEGACY_SSE` | Set to `false` to disable the legacy transport. |
| `YTDLP_BIN` | Absolute path override. Defaults to local `.venv`, then PATH. |
| `YTDLP_COOKIES`, `YTDLP_COOKIES_CONTENT` | Private cookie file or contents for a single account only. Use a read-only mount in Docker. Disabled with OAuth or multiple keys. |

### Local Whisper

Ask for permission before calling `transcribe-audio` with `consent: true`. The CPU processes up to 30 minutes of audio. The optional `language` argument is a two-letter code. Transcripts follow the same expiry and storage rules as media.

```sh
uv sync --locked --extra ai
uv run --no-sync python -c "from faster_whisper.utils import download_model; download_model('tiny', output_dir='.models/whisper-tiny')"
```

Set `WHISPER_MODEL_DIR=.models/whisper-tiny` for native use and restart. `WHISPER_PYTHON` overrides the interpreter. For Docker set `MODEL_HOST_PATH` to the absolute model path on the host and run `docker compose -f compose.yaml -f compose.ai.yaml up --build -d --wait`. The overlay sets the container path.

### S3

Set `S3_BUCKET` and `S3_REGION` (default `us-east-1`). Use the AWS SDK credential chain. Compose can forward `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN`. Use `S3_ENDPOINT` for compatible providers. Keep the bucket private and grant GetObject, PutObject, and DeleteObject under `mcp-yt-dlp/`. Keep the bucket and endpoint stable while jobs exist. Set a lifecycle rule for old versions. SQLite and temporary files stay local.

### Parallel workers

Set `WORKER_THREADS=true` and `MAX_DOWNLOADS=2` for two concurrent jobs on one machine. Allow enough memory and disk for both conversions. Use one server per database.
