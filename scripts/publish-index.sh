#!/usr/bin/env bash
# Only combine the two manifests produced by the current workflow run.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${GITHUB_OUTPUT:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}"
repo="ghcr.io/${GITHUB_REPOSITORY,,}"
candidate="$repo:check-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-index"
amd64=$(<reports/platform-amd64/amd64.digest)
arm64=$(<reports/platform-arm64/arm64.digest)
[[ $amd64 =~ ^sha256:[0-9a-f]{64}$ && $arm64 =~ ^sha256:[0-9a-f]{64}$ && $amd64 != "$arm64" ]]
docker buildx imagetools create --tag "$candidate" "$repo@$amd64" "$repo@$arm64"
digest=$(docker buildx imagetools inspect "$candidate" | awk '$1=="Digest:" {print $2}')
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
docker buildx imagetools inspect "$repo@$digest" --raw | python3 -c '
import json, sys
entries = json.load(sys.stdin)["manifests"]
expected = {"amd64": sys.argv[1], "arm64": sys.argv[2]}
if len(entries) != 2 or any(m["platform"]["os"] != "linux" for m in entries):
    sys.exit("Expected two Linux images")
if {m["platform"]["architecture"]: m["digest"] for m in entries} != expected:
    sys.exit("Platform digests do not match the scanned images")
' "$amd64" "$arm64"
printf 'repo=%s\ndigest=%s\n' "$repo" "$digest" >> "$GITHUB_OUTPUT"
