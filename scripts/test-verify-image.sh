#!/usr/bin/env bash
# Exercise release checks offline, without registry credentials or a signing identity.
set -euo pipefail
image="ghcr.io/realtydev/omada-mcp@sha256:$(printf '%064d' 1)"
ref=refs/tags/v1.2.3
export image ref
cosign() {
    [[ $* == "verify --certificate-identity https://github.com/realtydev/omada-mcp/.github/workflows/release.yml@$ref --certificate-oidc-issuer https://token.actions.githubusercontent.com $image" &&
        $fixture != invalid-signature ]]
}
docker() {
    [[ $1 == buildx && $2 == imagetools && $3 == inspect && $4 == "$image" && $5 == --format ]] || return 1
    case "$6" in
        '{{ json .SBOM }}')
            if [[ $fixture == missing-sbom ]]; then
                echo '{"linux/amd64":{"SPDX":{"spdxVersion":"SPDX-2.3"}}}'
            else
                echo '{"linux/amd64":{"SPDX":{"spdxVersion":"SPDX-2.3"}},"linux/arm64":{"SPDX":{"spdxVersion":"SPDX-2.3"}}}'
            fi ;;
        '{{ json .Provenance }}')
            if [[ $fixture == missing-provenance ]]; then
                echo '{"linux/amd64":{"SLSA":{}},"linux/arm64":{"SLSA":{"buildType":"example"}}}'
            else
                echo '{"linux/amd64":{"SLSA":{"buildDefinition":{"buildType":"example"}}},"linux/arm64":{"SLSA":{"buildType":"example"}}}'
            fi ;;
        *) return 1 ;;
    esac
}
export -f cosign docker
fixture=complete bash scripts/verify-image.sh "$image" "$ref"
for fixture in invalid-signature missing-sbom missing-provenance; do
    if fixture="$fixture" bash scripts/verify-image.sh "$image" "$ref"; then
        echo "Unexpectedly accepted $fixture" >&2
        exit 1
    fi
done
