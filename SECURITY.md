# Security

## Report a problem

Use the repository's **Security** tab to report a vulnerability privately if the option is enabled. Otherwise ask the maintainer for a private reporting channel. Keep sensitive details out of public issues. Include the version, platform, expected behavior, and impact. Remove secrets, signed URLs, private media, and personal data.

## Deployment checklist

- Allow only trusted clients. The default local service gives access to other processes on the machine. On a shared computer enable authentication. For a VPS prefer a private connection.
- Use a separate API key for each user, a separate signing key, and HTTPS for public access. Limit admin access. Keep tokens, cookies, and signed links out of logs.
- Treat downloaded files and text as untrusted input. Run the service as a dedicated user. Apply disk, CPU, memory, and process limits. Keep Node, Python, yt-dlp, FFmpeg, and the operating system patched.
- Restrict outbound traffic for the entire service, including media subprocesses. Block private networks, loopback destinations outside the service, and cloud metadata. Allow the internal worker proxy and any approved private storage endpoint. Use an explicit media host list where practical.
- Protect the SQLite database, download directory, and backups. Use a private S3 bucket with limited permissions. Review retention and version history.
- Verify that unauthenticated job requests fail, that a regular user cannot access admin metrics, and that file links stop working after deletion.

See the [deployment guide](docs/deployment.md) and [configuration reference](docs/configuration.md).

## Isolation boundaries

Docker uses a seccomp filter for the server's local FFmpeg, ffprobe, and Whisper commands. They cannot open new network sockets. These commands fail if the filter cannot be installed. The native installation does not require this Linux feature.

yt-dlp needs network access. The media proxy checks every destination, including redirects, and rejects private addresses. Local post-processing uses a file and pipe protocol list. The proxy and the local command guard do not isolate every subprocess started by a third-party downloader. Enforce egress policy at the deployment boundary too.

For a private host, allow DNS only to your resolver and outbound web traffic only to required public destinations. Deny private, link-local and metadata destinations for both IP families. Account for any approved S3 or identity provider endpoints separately. Check the policy from the workload network before serving users.

## Security updates

Dependabot checks npm, uv, Docker and GitHub Actions weekly. Review release notes, integrity pins and lockfile changes before merging. The scheduled workflow rebuilds both media profiles and scans the standard and AI images. Investigate new or escalated findings before approving a release. Review scanner and secret-scanner image digests separately when updating tooling.

The [release checklist](docs/release.md) describes the evidence and remaining risks. A passing scan can still contain vulnerabilities without fixes.
