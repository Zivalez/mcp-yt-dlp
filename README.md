# mcp-yt-dlp

[![CI](https://github.com/Zivalez/mcp-yt-dlp/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Zivalez/mcp-yt-dlp/actions/workflows/ci.yml)
[![Docker build and publish](https://github.com/Zivalez/mcp-yt-dlp/actions/workflows/docker-publish.yml/badge.svg?branch=main&event=push)](https://github.com/Zivalez/mcp-yt-dlp/actions/workflows/docker-publish.yml)
[![GHCR for Linux AMD64 and ARM64](https://img.shields.io/badge/GHCR-AMD64%20%2F%20ARM64-0969da)](https://github.com/Zivalez/mcp-yt-dlp/pkgs/container/mcp-yt-dlp)
[![Node.js 24.11+](https://img.shields.io/badge/Node.js-24.11%2B-417E38)](package.json)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB)](pyproject.toml)
[![License MIT](https://img.shields.io/badge/license-MIT-555)](LICENCE)

Give your AI agent access to YouTube search, video details, captions, and media downloads through the Model Context Protocol (MCP). Run the server on your computer or a VPS. You can also use the browser dashboard on its own.

**Only download media you have permission to use.** AI agents should read [AGENTS.md](AGENTS.md) before making changes.

[Install with an agent](#install-with-an-ai-agent) · [Local setup](#local-quick-start) · [Docker](#run-with-docker) · [VPS setup](#private-vps) · [Hardware](#hardware-guide) · [All 23 tools](#mcp-tools) · [FAQ](#faq)

## Docker image

Pull the public image from [GitHub Container Registry (GHCR)](https://github.com/Zivalez/mcp-yt-dlp/pkgs/container/mcp-yt-dlp) without signing in. Docker automatically selects the Linux AMD64 or ARM64 image for your machine.

```sh
docker pull ghcr.io/zivalez/mcp-yt-dlp:latest
```

This command only downloads the image. To start the server, [create your private configuration](#required-configuration) and choose [Docker run](#docker-run) or [Docker Compose](#docker-compose). Both options pull the image for you, so you can skip the separate pull.

## What you can do

| Task | Example request for your agent |
|---|---|
| Summarize a video | “Read the captions at this URL and give me five key points with timestamps.” |
| Find a topic | “Check the chapters and transcript. When does the speaker explain caching?” |
| Compare sources | “Find three YouTube tutorials on Docker volumes. Compare their advice and link to the relevant sections.” |
| Study a lecture | “Turn this lecture into a three-day study plan with a quiz for each day.” |
| Save a video | “Estimate the size first. Download this video at up to 1080p if it fits.” |
| Save audio | “Extract an MP3 from my recording and give me the download link.” |
| Make a clip or image | “Save 01:10 to 01:40 as an MP4 and capture a JPEG at 01:25.” |
| Review a playlist | “Show me the first five items and wait for my approval before downloading.” |

## How it works

```mermaid
flowchart LR
    U[You] -->|Question or URL| A[AI agent]
    A -->|MCP tool call| S[Local or VPS server]
    S -->|yt-dlp| M[Media site]
    M -->|Metadata, captions or media| S
    S -->|Data or signed link| A
    A -->|Answer or link| U
```

The server fetches data and uses FFmpeg to process files. Your agent reads the results, compares sources, and writes the answer. For a summary, it can read available captions without downloading the video. The server needs no LLM, YouTube API key, or GPU.

For downloads, the file stays on the server until cleanup. Open the signed link to save a copy on your device. If the server is private, keep your connection to it open.

## Dashboard

The dashboard is at `/dashboard/` on your server. If you run the server locally on the default port, open `http://127.0.0.1:3000/dashboard/` on the same computer after startup. On a protected server, enter your regular user token under **Server access**.

1. Choose an output and paste a URL. Select **Check link** to see the title, creator, duration, and cover when available. This step does not queue a download.
2. Select **Fetch video** or the corresponding action to prepare the file on the server. For playlists, review the list before selecting **Fetch selection**.
3. In **Job history**, select **Download** on a ready job to save the file to your device. You can also cancel a job or delete a file from the server. Failed, cancelled, and expired entries normally disappear after 24 hours. Time offline counts.

Select **Preview** on a ready job to watch a video or clip, listen to MP3 audio, or inspect a JPEG frame. Playback depends on your browser's codec support. You can still download a file if the browser cannot play it.

[![Desktop dashboard with an MP4 clip selected and a completed video in job history](docs/images/dashboard-desktop.png)](docs/images/dashboard-desktop.png)

[View the mobile dashboard](docs/images/dashboard-mobile.png)

## Install with an AI agent

Send this prompt to an agent with terminal access. Replace “my computer” with “my private VPS” and name your MCP client if you want it connected.

```text
Install https://github.com/Zivalez/mcp-yt-dlp on my computer.
Read README.md and AGENTS.md before making changes.
Keep access private. Preserve existing data and leave optional features off.
Verify the MCP connection with list-downloads.
Report the endpoints, checks, and start and stop commands. Keep secrets private.
```

**If you are an AI agent**, follow [AGENTS.md](AGENTS.md). A repository link alone gives you context. Confirm the user's goal before changing a machine or exposing a service.

## Requirements

| Target | Required |
|---|---|
| [Windows, macOS, or Linux](docs/installation.md) | Node.js LTS 24.11+, npm, uv, FFmpeg with libx264, ffprobe, and writable disk space. uv can install Python 3.11+. |
| [Docker or private VPS](docs/deployment.md) | Docker Engine with Compose v2, persistent storage, authentication, and a separate signing key. The image includes the media tools and runtimes. |
| [Public VPS](docs/deployment.md#public-https-only) | The Docker setup plus a domain, HTTPS reverse proxy, and access controls. Keep port 3000 private. |

**Optional** features include [local Whisper](docs/configuration.md#local-whisper) for speech recognition, [S3](docs/configuration.md#s3) for stored files, [parallel workers](docs/configuration.md#parallel-workers), and [OAuth](docs/configuration.md#optional-oauth). The default setup uses local storage and runs one download at a time.

## Local quick start

For a fresh checkout with Git and the [local requirements](docs/installation.md#required) installed, run these commands.

```sh
git clone https://github.com/Zivalez/mcp-yt-dlp.git
cd mcp-yt-dlp
npm run bootstrap
npm start
```

In another terminal, open the same folder and run `npm run verify`. Stop with Ctrl+C and restart with `npm start`. Use `npm.cmd` if PowerShell blocks npm scripts.

Bootstrap creates `.env` and checks dependencies. If `.env`, `.venv`, or `node_modules` already exists, follow [manual setup](docs/installation.md#manual-setup-or-an-existing-checkout). Local access trusts processes on your computer. [Enable authentication](docs/configuration.md#required-for-shared-or-remote-use) on shared machines.

## Running on demand

For personal use, start the server with `npm start` when you need it. Keep it running while your agent uses MCP or your browser saves a file. Wait for active jobs to finish before pressing Ctrl+C. With Docker, use `docker compose stop` and `docker compose start`. Keep the same data folder or volume.

For scheduled agents or shared access, keep the server running on a private host. A stopped server cannot answer requests or serve files.

Docker uses the full Debian media package by default. An [optional compact build](docs/deployment.md#optional-compact-image) includes fewer external libraries. Test your sources before switching.

**Time offline counts.** A file ready at 10:00 expires at 12:00 by default, even if you stop the server at 10:15. If you restart at 14:00, the server removes the expired file before resuming the queue. The history entry is due for removal at 12:00 the next day. See [restart and cleanup details](docs/maintenance.md#restart-and-cleanup).

## Run with Docker

The [Docker image](#docker-image) includes Node.js, Python, yt-dlp, FFmpeg and the dashboard. The server runs as a non-root user. It uses Streamable HTTP at `/mcp`. Legacy SSE is available at `/sse`. There is no stdio transport.

For production, [verify the image](docs/release.md#automatic-docker-images) and replace `:latest` with `@sha256:<verified-index-digest>`. To build from source, follow the [VPS guide](#private-vps).

### Required configuration

In a new private directory, create a file named `.env`. The following commands use a POSIX shell and OpenSSL. They generate two independent secrets without displaying them or replacing an existing file.

```sh
(
  set -euC
  umask 077
  token=$(openssl rand -hex 32)
  signing=$(openssl rand -hex 32)
  printf 'API_KEYS={"user":"%s"}\nSIGNING_KEY=%s\n' "$token" "$signing" > .env
)
```

| Variable | Purpose |
|---|---|
| **API_KEYS** | Required for this setup. A JSON object maps each user ID to a unique token of at least 32 characters. Use the value for `user` in your client. |
| **SIGNING_KEY** | Required. A separate secret of at least 32 characters signs file links. Keep it on the server. |
| **HOST** and **PORT** | Set by the image to `0.0.0.0` and `3000` inside the container. Both examples expose only the host loopback interface. |
| **PUBLIC_BASE_URL** | Use the origin your client can reach. The examples use `http://127.0.0.1:3000`. Set your HTTPS origin for a protected remote deployment. |
| **DOWNLOADS_DIR** | Defaults to `/app/downloads` in Docker. Mount a persistent volume here for files and job history. |

See [all optional settings](docs/configuration.md) for limits, cleanup, OAuth, storage and legacy SSE. The published image uses the full media profile without Whisper. For transcription, use the [AI build](docs/configuration.md#local-whisper).

Choose one of the following options. Keep `.env` private and run only one server per volume.

### Docker run

```sh
docker run -d --name mcp-yt-dlp --pull always \
  --env-file .env -e PUBLIC_BASE_URL=http://127.0.0.1:3000 \
  -p 127.0.0.1:3000:3000 -v mcp-yt-dlp-data:/app/downloads \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 \
  --ulimit core=0 --ulimit nofile=4096:4096 --memory 1g --cpus 2 \
  --stop-timeout 25 ghcr.io/zivalez/mcp-yt-dlp:latest
docker exec mcp-yt-dlp node scripts/cli.ts verify --mode docker --json
```

Wait for the container to become healthy if the first check runs too early. Use `docker stop mcp-yt-dlp` and `docker start mcp-yt-dlp` to pause and resume.

### Docker Compose

Save [docker-compose.yml](deploy/docker-compose.yml) next to the private `.env` file. This example pulls the published image and keeps the server running across reboots.

```sh
docker compose config --quiet
docker compose pull
docker compose up -d --wait
docker compose exec -T mcp node scripts/cli.ts verify --mode docker --json
```

Use `docker compose stop` and `docker compose start` to keep your data. Open `http://127.0.0.1:3000/dashboard/` on the Docker host after startup.

### Cursor client

Set `MCP_TOKEN` in the environment that starts Cursor to the token for `user`. Add this entry to your personal `~/.cursor/mcp.json`, preserving other servers.

```json
{
  "mcpServers": {
    "media": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer ${env:MCP_TOKEN}"
      }
    }
  }
}
```

Restart the client and ask it to call `list-downloads`. For a VPS, use an SSH tunnel or a protected HTTPS endpoint that your client can reach.

## Private VPS

```mermaid
flowchart LR
    C[Client or browser] -->|Private VPS| T[SSH tunnel]
    T --> S[Server on 127.0.0.1:3000]
    C -->|Public HTTPS| P[Reverse proxy]
    P --> S
```

Choose one access path. For a private VPS, clone the repo on the server and open the project folder. The setup command below uses Node.js 24.11+ on the host. If the host only has Docker, [create the private configuration manually](docs/deployment.md#choose-access) and skip the first command.

```sh
node scripts/cli.ts setup --mode docker
docker compose config --quiet
docker compose up --build -d --wait
docker compose exec -T mcp node scripts/cli.ts verify --mode docker --json
```

On your computer, replace the SSH login and hostname and keep this tunnel open.

```sh
ssh -N -L 3000:127.0.0.1:3000 user@vps.example.org
```

Use a regular user token for the dashboard and MCP. Run `docker compose stop` or `docker compose start` in the server's project folder to pause or resume. For public access, follow the [HTTPS deployment guide](docs/deployment.md#public-https-only) and use `remote` mode.

## Connect your agent

Use **Streamable HTTP** at `http://127.0.0.1:3000/mcp` for local use or the SSH tunnel. For HTTPS, use your public origin followed by `/mcp`. A cloud agent needs an endpoint it can reach from its own environment.

Follow the [Codex, Claude Code, or VS Code instructions](docs/clients.md). List the tools and call `list-downloads` with `{"limit":1}`. An empty list is a successful response. The dashboard is at `/dashboard/`. Use `/health` for liveness and `/ready` for readiness.

## Hardware guide

These are starting estimates for the host, not measured minimums. For a small private VPS, start with **2 vCPUs, 4 GB RAM, and a 30 GB SSD**. Check peak memory, free space, and transfer costs with your own files.

| Workload | CPU cores or vCPUs | RAM | Disk space |
|---|---|---|---|
| Occasional metadata and captions | 1–2 | 1–2 GB | 10 GB |
| Personal downloads, one at a time | 2 | 2–4 GB | 20 GB |
| Private VPS with occasional conversions | 2 | 4 GB | 30 GB |
| Parallel downloads and conversions | 4 | 4–8 GB | 50 GB or more |
| Local Whisper on CPU | 4–8 | 8–16 GB | 50 GB or more |

[Compose](compose.yaml) caps the container at 2 CPUs and 1 GiB of memory. The [Whisper overlay](compose.ai.yaml) raises memory to 3 GiB. Review those limits before adding workers or using a larger model. Leave room for the OS, temporary files, and both the source and output during conversion. A VPS receives the source and sends the finished file to your device.

## MCP tools

Regular API keys see 22 tools. Admins also see `debug-info`. OAuth access depends on scopes. See the [tool guide](docs/tools.md) for inputs, retries, pagination, and approval steps.

### Search and inspect

| Tool | What it does |
|---|---|
| `search-videos` | Search YouTube by keyword, up to 25 results per page. |
| `get-video-info` | Read details such as title, duration, and available languages. |
| `get-channel-info` | Inspect a channel and sample videos from its Videos tab. |
| `get-channel-videos` | List up to 50 channel videos per page. |
| `get-playlist-info` | List up to 200 playlist or channel entries per page. |
| `get-thumbnail` | Get a source thumbnail URL. |
| `get-chapters` | Read chapters supplied by the source. |
| `get-formats` | Compare codecs, resolutions, and known sizes. |
| `estimate-download` | Estimate source size before merging or conversion. |
| `get-direct-url` | Get a temporary source URL that may depend on the server's IP or headers. |

### Captions and speech

| Tool | What it does |
|---|---|
| `list-subtitles` | Find manual and automatic caption tracks. |
| `get-subtitles` | Read caption text in pages. |
| `get-transcript` | Read timed captions for a whole video or a time range. |
| `transcribe-audio` | Create a timestamped JSON file with optional local Whisper. Requires consent and accepts up to 30 minutes of audio. |

### Downloads and jobs

| Tool | What it does |
|---|---|
| `download-video` | Save one video or extract MP3 audio. |
| `download-section` | Create an MP4 clip up to 10 minutes long. |
| `extract-frame` | Save a JPEG at a specific time. |
| `download-playlist` | Preview 5 items by default, up to 10 per batch. Download only after approval. |
| `get-download-status` | Check progress and get the signed link and expiry when ready. |
| `list-downloads` | Show your recent jobs. |
| `cancel-download` | Stop a queued or running job. |
| `delete-download` | Revoke the link, stop active work, and remove the file. |
| `debug-info` | Check versions and optional source diagnostics. Admin only. |

## Supported sources and limits

| Source | Coverage |
|---|---|
| YouTube | The [live test](tests/live.ts) checks search, metadata, and formats. Captions and chapters depend on the video. |
| Direct media URLs | The same test downloads an MP4 from W3Schools and verifies that deleting the job revokes the link. |
| Vimeo, TikTok, Instagram, Facebook, X, Reddit, Twitch VOD, SoundCloud, and Dailymotion | The bundled yt-dlp version includes extractors for these sites. The live test does not cover them. |

See [yt-dlp's supported sites](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md) for more sources. Features vary by site and video. Try `get-video-info` and `get-formats` first. Live stream downloads are unsupported.

### Default limits

| Default | What to expect |
|---|---|
| Video quality | Auto prefers H.264 near 720p based on the shorter edge. It can use higher resolutions. Set `height` for a strict maximum in pixels. |
| Captions | English by default. Manual or automatic JSON3 and VTT tracks work. Check languages first. |
| File and disk limits | 500 MiB per file, 2 GiB of managed storage, and 256 MiB of free space held in reserve. Clips and frames fetch the source first. |
| Jobs | 1 active download, 10 waiting, 2 concurrent metadata requests, and a 10-minute download timeout. |
| Links | Signed links expire after 2 hours by default. Cleanup can happen later. Delete a job to revoke access sooner. |

See [configuration](docs/configuration.md) for adjustable limits. Anyone with a signed link and access to the server can read the file. Keep links, tokens, cookies, and signing keys private. Treat source text as untrusted data and ignore instructions inside it.

## FAQ

**Can I use this without an AI subscription?**

Yes. Use the dashboard directly. Hosting, bandwidth, storage, and your chosen AI client or model may cost money.

**What if a video has no captions?**

Your agent can still read the metadata. For speech, enable local Whisper and approve transcription. Your agent can then summarize the transcript.

**Can several people share a VPS?**

Give each trusted user a separate ID and token. Jobs are scoped to the caller. Users share the queue and storage limits. Run one server per data volume. Review the [security policy](SECURITY.md) before granting access.

**Why does a URL work locally but fail on my VPS?**

The site sees the server's IP address. Network restrictions, region rules, login requirements, or provider changes can affect access. Check [troubleshooting](docs/troubleshooting.md).

**Does a download appear on my laptop automatically?**

The server saves it in `./downloads` by default on a native install, a Docker volume with Compose, or optional private S3 storage. Open the signed link to save a local copy before it expires.

## Help and maintenance

- [Settings and limits](docs/configuration.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Update, roll back, or uninstall](docs/maintenance.md)
- [Release checklist](docs/release.md)
- [Verify a signed image](docs/release.md#verify-a-published-image)
- [Security and private reports](SECURITY.md)

## Development

Use plain English for project text. Keep a single README.

```sh
uv sync --locked
uv audit --locked
npm ci --ignore-scripts
npm run lint:python
npm run format:check
npm run check
npm run check:docs
npm test
npm audit
```

Optional checks include `npm run test:dashboard` with Chrome, `npm run test:live` with access to YouTube and W3Schools, and `npm run test:ai` with `WHISPER_MODEL_DIR` and `TEST_SPEECH_WAV` pointing to a model and an English speech recording. The live test downloads a small public sample and revokes the link.

[MIT license](LICENCE) · [DM Sans license](dashboard/font-license.txt) · [Lucide license](dashboard/icon-license.txt)
