#!/usr/bin/env bash
# Generates the CycloneDX SBOMs of what we ship (infra/src/release/build-sbom.ts), validates them
# against the schema, and with --upload sends them to Dependency-Track
# (infra/src/release/upload-sbom.ts). --from uploads a published release's SBOMs instead.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/sbom.sh [--tag TAG] [--only LIST] [--out DIR] [--plugins STAGE] [--upload]
       scripts/sbom.sh --from URL [--out DIR]

  --tag TAG   Version from a release tag (v1.2.3, v1.2.3-rc.1); default: an untagged build,
              0.0.0-dev, uploaded under the current branch's name
  --only LIST Comma-separated deliverables (default: server,image,web,desktop,mobile)
  --out DIR   Where to write them (default: sbom/); earlier SBOMs there are deleted
  --plugins STAGE
              Add the AWS stage's plugins to the server SBOM, as
              pnpm --filter @newses/infra plugins:install installed them in server/.plugins/STAGE
  --upload    Upload them to Dependency-Track: DTRACK_URL (default http://localhost:8080) and
              DTRACK_API_KEY, from the environment or dtrack.env at the repository root
  --from URL  Upload a published release's SBOMs (desktop, mobile, and the server image's when
              it has one) instead of generating them, e.g.
              https://reader.<your-domain>/downloads/1.2.3/

Needs Docker for the image SBOM and validation; mobile needs JDK 21 and the Android SDK.
EOF
}

die() {
  echo "sbom: $*" >&2
  exit 2
}

# Versions at least two weeks old when pinned. The release pipeline's image leg reads SYFT too.
SYFT=ghcr.io/anchore/syft:v1.52.0
CYCLONEDX_CLI=cyclonedx/cyclonedx-cli:0.33.1

tag='' only=server,image,web,desktop,mobile out=sbom upload=false from='' plugins=''
while [ $# -gt 0 ]; do
  case "$1" in
    --tag | --only | --out | --from | --plugins)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --tag) tag=$2 ;;
        --only) only=$2 ;;
        --out) out=$2 ;;
        --from) from=$2 ;;
        --plugins) plugins=$2 ;;
      esac
      shift 2
      ;;
    --upload) upload=true; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

[ -z "$from" ] || [ -z "$tag" ] || die '--from takes the version from the URL, not --tag'
[ -z "$from" ] || [ -z "$plugins" ] || die '--from uploads published SBOMs, without plugins'
IFS=, read -ra deliverables <<<"$only"
for deliverable in "${deliverables[@]}"; do
  case "$deliverable" in server | image | web | desktop | mobile) ;; *) die "unknown deliverable: $deliverable" ;; esac
done
[ -n "$from" ] || command -v docker >/dev/null || die 'needs Docker (validation and the image SBOM)'

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
if [ -n "$plugins" ]; then
  [[ $plugins =~ ^(dev|prod)$ ]] || die "--plugins takes a stage, dev or prod, not $plugins"
  [ -f "server/.plugins/$plugins/plugins.json" ] ||
    die "no plugins installed for $plugins: run pnpm --filter @newses/infra plugins:install"
fi
mkdir -p "$out"
out=$(cd "$out" && pwd)
rm -f "$out"/*.cdx.json

if [ -n "$from" ]; then
  from=${from%/}/
  version=$(basename "$from")
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-.+)?$ ]] || die "no version at the end of $from"
  for deliverable in desktop mobile image; do
    name="newses-$version-$deliverable.cdx.json"
    code=$(curl -sS --max-time 60 -o "$out/$name" -w '%{http_code}' "$from$name") ||
      die "cannot download $from$name"
    # Stages without an image repository publish no image SBOM.
    if [ "$deliverable" = image ] && { [ "$code" = 403 ] || [ "$code" = 404 ]; }; then
      rm -f "$out/$name"
      continue
    fi
    [ "$code" = 200 ] || die "cannot download $from$name (HTTP $code)"
  done
  node infra/src/release/upload-sbom.ts --dir "$out" --tag "v$version"
  exit
fi

version=0.0.0-dev
[ -z "$tag" ] || version=${tag#v}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
build=(node infra/src/release/build-sbom.ts --out "$out" ${tag:+--tag "$tag"})
for deliverable in "${deliverables[@]}"; do
  echo "== $deliverable"
  case "$deliverable" in
    image)
      docker build -q -f docker/Dockerfile --build-arg "NEWSES_VERSION=$version" \
        -t newses:sbom . >/dev/null
      # Packages only: without the selection, syft also lists every file the packages own.
      docker run --rm -e SYFT_FILE_METADATA_SELECTION=none \
        -v /var/run/docker.sock:/var/run/docker.sock "$SYFT" -q docker:newses:sbom -o cyclonedx-json@1.6 >"$work/image.json"
      "${build[@]}" --deliverable image --input "$work/image.json"
      ;;
    mobile)
      [ -n "${ANDROID_HOME:-}" ] || die 'mobile needs the Android SDK (ANDROID_HOME) and JDK 21'
      "${build[@]}" --deliverable mobile
      ;;
    server) "${build[@]}" --deliverable server ${plugins:+--plugins "server/.plugins/$plugins"} ;;
    *) "${build[@]}" --deliverable "$deliverable" ;;
  esac
done

for file in "$out"/*.cdx.json; do
  docker run --rm -v "$out:/sbom:ro" "$CYCLONEDX_CLI" validate --input-format json \
    --input-version v1_6 --fail-on-errors --input-file "/sbom/$(basename "$file")" >/dev/null ||
    die "$(basename "$file") is not valid CycloneDX 1.6"
done
echo "Validated $(find "$out" -name '*.cdx.json' | wc -l) SBOMs in $out"

if [ "$upload" = true ]; then
  if [ -n "$tag" ]; then
    node infra/src/release/upload-sbom.ts --dir "$out" --tag "$tag"
  else
    branch=$(git rev-parse --abbrev-ref HEAD)
    [ "$branch" != HEAD ] || die 'detached HEAD: upload with --tag'
    node infra/src/release/upload-sbom.ts --dir "$out" --branch "$branch"
  fi
fi
