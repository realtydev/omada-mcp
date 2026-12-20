#!/usr/bin/env bash
# Usage: verify-image.sh ghcr.io/owner/repo@sha256:... refs/tags/vX.Y.Z
set -euo pipefail

image=${1:?Supply an image pinned by digest}
ref=${2:?Supply the Git ref used for the build}
if [[ ! $image =~ ^ghcr\.io/([a-z0-9._-]+/[a-z0-9._-]+)@sha256:[a-f0-9]{64}$ ]]; then
    echo 'Expected a GHCR repository and a sha256 index digest.' >&2
    exit 1
fi
repo=${BASH_REMATCH[1]}
cosign verify \
    --certificate-identity "https://github.com/$repo/.github/workflows/release.yml@$ref" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    "$image"

# The signed index includes the attestation manifests for both target platforms.
# Require both predicates on each platform, even when the other platform is complete.
docker buildx imagetools inspect "$image" --format '{{ json .SBOM }}' |
    jq -se 'length == 1 and (.[0] | [.["linux/amd64"], .["linux/arm64"]] | all(.SPDX.spdxVersion | type == "string" and startswith("SPDX-")))' >/dev/null
docker buildx imagetools inspect "$image" --format '{{ json .Provenance }}' |
    jq -se 'length == 1 and (.[0] | [.["linux/amd64"], .["linux/arm64"]] | all(.SLSA | (.buildDefinition.buildType // .buildType) | type == "string" and length > 0))' >/dev/null
