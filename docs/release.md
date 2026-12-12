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
- Scan the production image with `trivy image --severity HIGH,CRITICAL local/mcp:test`. CI fails on findings with available fixes. Review the full report for issues without a fix. Record affected packages, reachability, mitigations, and the release decision. Rebuild and rescan when the base image or packages change.
- If offering an AI image, build it with `--build-arg ENABLE_AI=true` and repeat the scan and transcription test for that image.
- Verify the production configuration on a private staging host before opening access. Use the [security checklist](../SECURITY.md).
