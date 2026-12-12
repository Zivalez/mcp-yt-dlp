# Optional release checklist

Only maintainers with approval should publish a release. Installing the project requires no publishing credentials.

1. Review the clean checkout and lockfiles. Match versions in `package.json`, `package-lock.json`, and `pyproject.toml`. Wait for CI to pass on the exact revision.
2. Run `docker build --target test .` and `docker build --target production -t local/mcp:test .`. Test the image with authentication and persistent storage.
3. For GitHub Container Registry, run the manual **Publish image** workflow from the reviewed tag. Verify the image digest and package visibility. Never reuse a published version.
4. For an authorized public MCP endpoint, copy [the registry template](../deploy/server.example.json) to `server.json` outside the checkout. Replace the sample URL and check ownership, version, HTTPS, consent, and authorization. Follow the [MCP Registry guide](https://modelcontextprotocol.io/registry/quickstart) to validate, sign in, and publish. Keep credentials out of metadata. Skip this step for private servers.

Publication is independent of installation. A container image alone does not provide a hosted MCP endpoint.

## Before tagging a version

- Use `git status --short` to include new files. Check the staged diff and test a clean checkout. Confirm that private configuration, models, media, and database files stay out of Git.
- Run the development checks in the [README](../README.md). Run `uv lock --check` and audit the locked Python dependencies, including the AI extra.
- Run the image checks below. Review findings without a fix and record affected packages, reachability, mitigations, and the release decision. Rebuild and rescan when the base image or packages change.
- If offering an AI image, build it with `--build-arg ENABLE_AI=true` and repeat the scan and transcription test for that image.
- Verify the production configuration on a private staging host before opening access. Use the [security checklist](../SECURITY.md).

## Run the same image checks as CI

Use Python 3 and Docker on the same host. The scanner exports each image to a temporary directory. Allow enough free space for the larger image.

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
docker build --target production -t local/mcp:test .
python3 scripts/scan_image.py local/mcp:test
docker build --target production --build-arg ENABLE_AI=true -t local/mcp:ai .
python3 scripts/scan_image.py local/mcp:ai
```

The [scanner](../scripts/scan_image.py) runs Trivy on the image ID. It blocks High and Critical vulnerabilities with fixes and unreviewed High and Critical secrets. It reports vulnerabilities without fixes. A failed scan stops publication. Secret values and source excerpts stay out of the report.

One exception covers the AWS access key ID on line 39 of the official yt-dlp 2026.12.6 Shahid extractor. The exact path, rule, line, and SHA-256 of the entire file must match. A second finding still blocks the image. When upgrading yt-dlp, verify the wheel against PyPI and `uv.lock`, inspect any change, and remove the exception if it is no longer needed. Never copy credentials into tests or logs.
