#!/usr/bin/env bash
# Verify an immutable release reference against the expected repository and tag.
set -euo pipefail
repo=${1:?Expected GitHub owner/repository}
tag=${2:?Expected version tag}
digest=${3:?Expected sha256 manifest digest}
[[ $repo =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ && $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && $digest =~ ^sha256:[0-9a-f]{64}$ ]]
image="ghcr.io/${repo,,}@$digest"
workflow="$repo/.github/workflows/publish.yml"
cosign verify --certificate-identity "https://github.com/$workflow@refs/tags/$tag" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com "$image" >/dev/null
args=(--repo "$repo" --signer-workflow "$workflow" --source-ref "refs/tags/$tag" --deny-self-hosted-runners)
if [[ -n ${GITHUB_SHA:-} ]]; then args+=(--source-digest "$GITHUB_SHA"); fi
provenance=()
sbom=()
if [[ -n ${PROVENANCE_BUNDLE:-} ]]; then provenance=(--bundle "$PROVENANCE_BUNDLE"); fi
if [[ -n ${SBOM_BUNDLE:-} ]]; then sbom=(--bundle "$SBOM_BUNDLE"); fi
gh attestation verify "oci://$image" "${args[@]}" "${provenance[@]}"
gh attestation verify "oci://$image" "${args[@]}" "${sbom[@]}" --predicate-type https://cyclonedx.org/bom
echo "Verified $image"
