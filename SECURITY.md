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
