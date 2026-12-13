# Docker and VPS

## Required

Use a maintained Docker Engine with Compose v2, a private checkout, and persistent space for a named volume. The image contains Node, Python, yt-dlp, and FFmpeg. A single server owns the volume. Keep port 3000 on loopback. Allow inbound traffic only for the services you need.

## Optional compact image

Use the default `full` profile for the broadest format support. For a smaller dependency set, put `MEDIA_PROFILE=compact` in your private `.env` and rebuild with `docker compose up --build -d --wait`. The first build compiles FFmpeg from Debian source and takes longer. Remove the setting and rebuild to return to the full profile. Keep the same volume.

The compact profile includes FFmpeg, ffprobe, H.264, AAC, MP3, JPEG, Opus, Vorbis, VPX, WebP, and AV1 decoding. It omits FFplay, RIST, the FFmpeg XML-based DASH demuxer, and optional desktop and hardware integrations. yt-dlp handles supported DASH and HLS manifests with its native downloader. Test your specific inputs, including playlists, before switching. Whisper is a separate option on either profile.

## Choose access

| Goal | Setup mode | Connection |
|---|---|---|
| Local Docker | `docker` | Loopback |
| Private VPS | `docker` | SSH tunnel over SSH or a VPN |
| Public VPS | `remote` | HTTPS reverse proxy on the host |

From the project folder run **one** setup command if Node 24.11+ is available. These commands use only Node built-ins.

```sh
node scripts/cli.ts setup --mode docker
```

For public access, replace the domain and run this instead.

```sh
node scripts/cli.ts setup --mode remote --origin https://media.example.org
```

**Docker-only host**. Create a private `.env` from [.env.example](../.env.example). On Linux use `umask 077` before creating the file. Generate three independent random secrets with `openssl rand -hex 32` in a private terminal. Use two in the `API_KEYS` JSON object for `admin` and `user`. Set `SIGNING_KEY` to the third. For public access set `PUBLIC_BASE_URL` to the exact HTTPS origin. Never paste credentials in chat. Restrict access to the file.

## Start and test

```sh
docker compose config --quiet
docker compose up --build -d --wait
docker compose ps
docker compose exec -T mcp node scripts/cli.ts verify --mode docker --json
```

Use `--mode remote` for a public installation. Verification runs inside the container. A regular key sees 22 tools and an admin sees 23. For OAuth-only servers provide an access token with read and download scopes using `MCP_TOKEN` in the verification process. On hosts with npm dependencies installed, `npm run doctor -- --mode docker` checks Docker and the port before startup.

For a private VPS run this on the client computer, keeping the tunnel open.

```sh
ssh -N -L 3000:127.0.0.1:3000 user@vps.example.org
```

Use the same local port as the server so the Host header matches. Connect to `http://127.0.0.1:3000/mcp` with a regular token. The dashboard is at `/dashboard/`.

## Public HTTPS only

Point DNS at the VPS and use a host proxy. Adapt the [Caddy](../deploy/Caddyfile.example) or [Nginx](../deploy/nginx.conf.example) example. Replace the domain and port. Nginx needs an existing certificate. Validate the configuration before reloading. Keep logs free of query strings and authorization headers. Preserve Host and disable response buffering for SSE. Restrict outbound access to public media destinations and block private networks and cloud metadata for the workload.

From another machine check `https://media.example.org/ready` and open the dashboard. Confirm an unauthenticated POST to `/api/jobs/list-downloads` returns 401. Connect an authenticated [MCP client](clients.md), list tools, and call `list-downloads`. Check a permitted file link uses the correct HTTPS origin.

Use `docker compose stop` to pause and `docker compose start` to resume. See [maintenance](maintenance.md) for updates and removal.
