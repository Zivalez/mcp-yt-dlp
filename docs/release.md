# Optional release checklist

## Automatic Docker images

The [Docker workflow](../.github/workflows/docker-publish.yml) checks ARM64 on pull requests without publishing. Each push to `main` starts a publication run. It waits for CI on the same commit, then tests and scans native AMD64 and ARM64 builds. Both use the full profile without Whisper. Each platform has a CycloneDX SBOM attestation. The workflow signs the combined index, verifies its provenance and checks the current branch tip before updating `latest`.

GitHub supplies the workflow token. Allow Actions to write packages and attestations. If a package already exists, grant this repository write access in its package settings. New packages default to private. Review visibility before sharing an image. Never deploy a `check-*` staging tag.

To verify a published `latest` build, set `DIGEST` and `COMMIT` to the index digest and source revision from the successful run. Use the repository name with its original capitalization for the workflow identity.

```sh
image="ghcr.io/zivalez/mcp-yt-dlp@$DIGEST"
workflow="Zivalez/mcp-yt-dlp/.github/workflows/docker-publish.yml"
cosign verify --certificate-identity "https://github.com/$workflow@refs/heads/main" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com "$image"
gh attestation verify "oci://$image" --repo Zivalez/mcp-yt-dlp --signer-workflow "$workflow" \
  --source-ref refs/heads/main --source-digest "$COMMIT" --deny-self-hosted-runners
```

## Manual version tags

Only maintainers with approval should publish a release. Installing the project requires no publishing credentials.

1. Review the clean checkout and lockfiles. Match versions in `package.json`, `package-lock.json`, and `pyproject.toml`. Wait for CI to pass on the exact revision.
2. Run `docker build --target test .` and `docker build --target production -t local/mcp:test .`. Test the image with authentication and persistent storage.
3. For GitHub Container Registry, run the manual **Publish image** workflow from the reviewed tag. Verify the image digest and package visibility. Never reuse a published version.
4. For an authorized public MCP endpoint, copy [the registry template](../deploy/server.example.json) to `server.json` outside the checkout. Replace the sample URL and check ownership, version, HTTPS, consent, and authorization. Follow the [MCP Registry guide](https://modelcontextprotocol.io/registry/quickstart) to validate, sign in, and publish. Keep credentials out of metadata. Skip this step for private servers.

Publication is independent of installation. A container image alone does not provide a hosted MCP endpoint.

## Verify a published image

Protect release tags and restrict registry writes to maintainers. The manual workflow requires a version tag matching the package and a successful push CI run for that commit. It publishes only the standard full image. A staging tag can remain if verification fails. Never deploy a staging tag.

The workflow checks the uploaded image configuration, signs the manifest with GitHub OIDC, and attaches build provenance and a CycloneDX software bill of materials (SBOM). It verifies all three before assigning the version tag. Use Bash, Cosign 3.1.6 and a current GitHub CLI with access to the repository and registry. Set the variables to the reviewed tag, commit and manifest digest from the release.

```sh
GITHUB_SHA="$COMMIT" bash scripts/verify-release.sh Zivalez/mcp-yt-dlp "$TAG" "$DIGEST"
```

Only deploy the verified reference printed by the script. Stop if verification fails. Local builds do not require signing credentials.

## Local image review, 2026-12-13

These Debian 13 results count affected packages separately. Trivy listed no fixed versions for the High and Critical findings. Rebuild and rescan the exact tag before publication.

| Profile | High | Critical | Unique High or Critical IDs | SBOM components |
|---|---:|---:|---:|---:|
| Full | 91 | 3 | 41 | 440 |
| Full with Whisper | 91 | 3 | 41 | 462 |
| Compact | 72 | 0 | 21 | 253 |
| Compact with Whisper | 72 | 0 | 21 | 275 |

The [compact profile](deployment.md#optional-compact-image) removes two libraries linked to the three Critical findings. CI checks the expected media package and blocks compact builds if either library returns or any Critical finding appears. Scanner coverage can vary for custom builds and bundled libraries. Review upstream security updates too.

| Package | Exposure and decision |
|---|---|
| `libmbedcrypto16` | FFmpeg links the crypto library. The [first](https://security-tracker.debian.org/tracker/CVE-2026-115490) and [second](https://security-tracker.debian.org/tracker/CVE-2026-116375) Critical findings concern Mbed TLS handshakes. The image contains the crypto package only. No affected TLS path was established. |
| `libxml2` | FFmpeg links this XML library. [CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653) affects XML parsing. Media is untrusted and the review did not rule out exposure through media processing. |
| Other High findings | The affected packages include Python 3.13, SQLite, Expat, cJSON, TIFF, libsndfile, X11 libraries, and Debian system utilities. The scanner counts affected packages separately. Reachability varies by workload. |

Keep deployments private to trusted clients. Use the [security checklist](../SECURITY.md), restrict media hosts and outbound access, and keep container limits enabled. Defer public hosting until the target environment has been tested and the operator has reviewed the remaining risks. No scan rule was relaxed.

## Review changes to main

Push changes to a separate branch and open a pull request. Keep the branch up to date with `main`, resolve review threads and wait for all five GitHub Actions checks. These cover secrets, Node 24 and 26, and the full and compact containers. A solo maintainer can merge a passing pull request without a second reviewer. Direct pushes, force pushes and deletion of `main` are blocked.

### Dependabot patch policy

Dependabot checks npm, uv, Docker and GitHub Actions weekly. Security updates can arrive at any time. The [patch workflow](../.github/workflows/dependabot-merge.yml) starts once it is on `main`. The repository-wide auto-merge option can stay off.

- Only stable npm and Python patch updates qualify, including development and runtime dependencies. Every changed package must keep its major and minor versions. Security fixes follow the same rules.
- Minor and major updates, Docker images, GitHub Actions, changes to the package list and changes outside the expected manifest and lockfile need manual review.
- The PR must come from Dependabot in this repository with one verified commit based on the current `main`. All five required jobs and the native ARM64 preview must pass on that revision. Drafts and PRs with the `no-automerge` label stay open.

Add `no-automerge` before checks finish to hold a PR. After removing it, rerun a pull request workflow to retry. If the branch is behind, ask Dependabot to rebase and wait for fresh checks. Existing PRs are not merged retroactively.

The merge job reads the PR files as data and runs only the policy from `main`. It requests a squash merge for the checked SHA without overriding branch rules. A successful merge sends the `dependabot-patch-merged` event to start CI and Docker publication because pushes made by the workflow token do not start push workflows. Check both runs on the merged commit before using the new image.

Keep the Docker runtime and `@types/node` on Node 24 until the runtime upgrade is approved. Test both media profiles before changing the Node image. When updating uv, check the Dockerfile and CI version together.

## Before tagging a version

- Use `git status --short` to include new files. Check the staged diff and test a clean checkout. Confirm that private configuration, models, media, and database files stay out of Git.
- Run the development checks in the [README](../README.md). Run `uv lock --check` and audit the locked Python dependencies, including the AI extra.
- Run the image checks below. Review findings without a fix and record affected packages, reachability, mitigations, and the release decision. Rebuild and rescan when the base image or packages change.
- If offering an AI image, build it with `--build-arg ENABLE_AI=true` and repeat the scan and transcription test for that image.
- Verify the production configuration on a private staging host before opening access. Use the [security checklist](../SECURITY.md).

## Run the same image checks as CI

Use Python 3.11 or later and Docker on the same host. The scanner exports each image to a temporary directory. Allow enough free space for the larger image. Run one scan at a time on each Docker host because Trivy locks its shared cache.

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
docker build --target production -t local/mcp:test .
bash scripts/smoke-image.sh local/mcp:test
python3 scripts/scan_image.py local/mcp:test --output reports/standard
docker build --target production --build-arg ENABLE_AI=true -t local/mcp:ai .
bash scripts/smoke-image.sh local/mcp:ai
python3 scripts/scan_image.py local/mcp:ai --output reports/ai
```

Repeat with `--build-arg MEDIA_PROFILE=compact` on the builds and `--profile compact` on the scans. Use separate report directories. CI also runs weekly. Review Dependabot updates and rerun the checks after merging.

The [scanner](../scripts/scan_image.py) runs Trivy on the image ID. It blocks High and Critical findings with fixes, new package and vulnerability pairs at those levels, increases from High to Critical, and unreviewed High and Critical secrets. A failed scan stops publication. Secret values and source excerpts stay out of the report.

Review `inventory.json` for all severities and changes from the [full image baseline](../scripts/image-baseline.json). Check `sbom.cdx.json` for installed components. The OpenVEX report marks outstanding High and Critical issues as under investigation. It grants no exemptions. Remove resolved entries after confirming them in rebuilt images. Document the risk and get a separate review before adding any entry.

One exception covers the AWS access key ID on line 39 of the official yt-dlp 2026.12.6 Shahid extractor. The exact path, rule, line, and SHA-256 of the entire file must match. A second finding still blocks the image. When upgrading yt-dlp, verify the wheel against PyPI and `uv.lock`, inspect any change, and remove the exception if it is no longer needed. Never copy credentials into tests or logs.
