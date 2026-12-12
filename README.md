# mcp-yt-dlp

Search YouTube, read captions, and download media with yt-dlp. Use the browser dashboard to manage downloads or connect an AI agent through the Model Context Protocol (MCP).

Only download media you have permission to use.

## Install with an AI agent

Send this prompt to an agent with terminal access. Replace “my computer” with your VPS if needed.

```text
Install https://github.com/Zivalez/mcp-yt-dlp on my computer.
Read AGENTS.md and follow the installation guide.
Keep access private and optional features off.
Verify the MCP connection and report how to start and stop the server.
```

**For AI agents**. Read [AGENTS.md](AGENTS.md) first. Follow the guide for the requested environment. Preserve existing data and verify the result.

## Choose an installation

| Target | Required | Guide |
|---|---|---|
| Windows, macOS or Linux | Node.js 24.11+ LTS, npm, uv, FFmpeg with libx264, ffprobe, and writable storage | [Local setup](docs/installation.md) |
| Private Docker host or VPS | Docker Compose, authentication, a separate signing key, and persistent storage | [Private deployment](docs/deployment.md) |
| Public VPS | Docker requirements plus a domain, HTTPS, and a reverse proxy | [Public deployment](docs/deployment.md#public-https-only) |

### Quick start for a fresh local checkout

```sh
npm run bootstrap
npm start
```

In another terminal run `npm run verify`. On Windows use `npm.cmd` if PowerShell blocks npm scripts. For guided setup use `npm run setup -- --interactive` during [manual setup](docs/installation.md#manual-setup-or-an-existing-checkout).

- Open the [dashboard](http://127.0.0.1:3000/dashboard/), choose an output, paste a URL, and select **Add job**. Review playlists before confirming.
- [Connect an MCP client](docs/clients.md) over Streamable HTTP at `http://127.0.0.1:3000/mcp`.
- See the [23 tools](docs/tools.md). Regular API keys see 22. Diagnostics require admin access.

Local access trusts processes on your computer. Enable authentication on shared machines. Use a regular user token in clients. Never share the signing key.

## Optional features

Local storage and one download at a time are the defaults. Enable [Whisper transcription, S3, or parallel workers](docs/configuration.md) only when needed. Source captions work without AI.

## Help and maintenance

- [Settings and limits](docs/configuration.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Update, roll back, or uninstall](docs/maintenance.md)
- [Release checklist](docs/release.md)
- [Security and private reports](SECURITY.md)

## Development

Use plain English for project text. Keep a single README.

```sh
uv sync --locked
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
