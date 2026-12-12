# Local installation

## Required

Use a supported Node.js LTS release (24.11 or later), npm, [uv](https://docs.astral.sh/uv/getting-started/installation/), and FFmpeg with libx264 and ffprobe. Allow space for the media, temporary files, and SQLite. uv can install Python. Python 3.11 is the tested baseline.

| System | Setup |
|---|---|
| Windows | Install Node LTS. Use `winget install astral-sh.uv` and `winget install Gyan.FFmpeg`. Reopen PowerShell. If scripts are restricted, use `npm.cmd`. |
| macOS | With Homebrew use `brew install node@24 uv ffmpeg`. Follow the Node formula's PATH instructions. |
| Ubuntu or Debian | Install FFmpeg with `sudo apt install ffmpeg`. Use a supported Node LTS and the uv installer linked above. |

Check `node --version`, `npm --version`, `uv --version`, `ffmpeg -version`, and `ffprobe -version`. Open the repository folder.

## Fresh checkout

```sh
git clone https://github.com/Zivalez/mcp-yt-dlp.git
cd mcp-yt-dlp
npm run bootstrap
npm start
```

Bootstrap installs locked dependencies, creates a local `.env`, and runs preflight checks. It stops if `.env`, `.venv`, or `node_modules` already exists. Use `npm run bootstrap -- --port 4010` for a different port. Add `--ai` only if requested. The model is a separate step.

## Manual setup or an existing checkout

Back up existing data and configuration first. If you used pip, move any models out of `.venv` before replacing that environment. uv sync removes unrelated packages by default.

```sh
uv sync --locked
npm ci --ignore-scripts
npm run setup -- --mode local
npm run doctor
npm start
```

For AI installations use `uv sync --locked --extra ai` instead at every update. For a guided setup use `npm run setup -- --interactive`. Setup creates a private configuration and preserves an existing file. If settings conflict, review them manually.

## Verify

In another terminal run `npm run verify`. Open the [dashboard](http://127.0.0.1:3000/dashboard/) and [connect your client](clients.md). Adjust the port if you changed it. Stop with Ctrl+C. Restart with `npm start`.

For JSON output use `npm run --silent doctor -- --json`, `npm run --silent setup -- --json`, or `npm run --silent verify -- --json`. A nonzero exit code means a check failed. Run doctor before startup and verify after startup.
