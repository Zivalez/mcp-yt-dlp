#!/usr/bin/env bash
# Publish a staging reference only after the local image passes its checks.
set -euo pipefail
: "${GITHUB_OUTPUT:?}" "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}"
image=${1:?Provide the scanned image ID}
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]]
repo="ghcr.io/${GITHUB_REPOSITORY,,}"
arch=${2:-amd64}
[[ $arch == amd64 || $arch == arm64 ]]
candidate="$repo:check-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$arch"
# Docker image IDs can refer to either a config or an image index.
# Resolve the config from the same local platform archive that Trivy scanned.
config=$(docker image save "$image" | python3 -c '
import json,sys,tarfile
with tarfile.open(fileobj=sys.stdin.buffer,mode="r|*") as archive:
    manifest = None
    for item in archive:
        if item.name == "manifest.json":
            manifest = json.load(archive.extractfile(item))
    if not manifest or len(manifest)!=1:
        sys.exit("Expected exactly one image config")
    print("sha256:"+manifest[0]["Config"].split("/")[-1].removesuffix(".json"))
')
[[ $config =~ ^sha256:[0-9a-f]{64}$ ]]
docker tag "$image" "$candidate"
docker push --platform "linux/$arch" "$candidate" | tee "$RUNNER_TEMP/push.log"
digest=$(sed -nE 's/.*digest: (sha256:[0-9a-f]{64}) .*/\1/p' "$RUNNER_TEMP/push.log")
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
docker buildx imagetools inspect "$repo@$digest" --raw | jq -e --arg id "$config" '.config.digest == $id' >/dev/null
printf 'repo=%s\ndigest=%s\n' "$repo" "$digest" >> "$GITHUB_OUTPUT"
