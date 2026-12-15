#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

# Use the project's supported Node runtime even when the login shell defaults to Node 20.
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  for runtime in "${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin; do
    if [[ -x "$runtime/node" ]]; then export PATH="$runtime:$PATH"; fi
  done
fi

sha=$(git rev-parse --verify HEAD)
args=(--tag "${sha:0:12}" --message "git $sha")
dry_run=false
while (($#)); do
  case "$1" in
    --dry-run) dry_run=true; args+=("$1"); shift ;;
    --secrets-file)
      file="${2:?Missing secrets file path}"
      [[ "$file" = /* ]] || file="$PWD/$file"
      args+=("$1" "$file"); shift 2 ;;
    *) echo "Unsupported deployment argument: $1" >&2; exit 2 ;;
  esac
done

check_release() {
  local state head
  state=$(git status --porcelain --untracked-files=normal)
  head=$(git rev-parse --verify HEAD)
  if [[ -n "$state" || "$head" != "$sha" ]]; then
    echo 'Release blocked: commit changes and keep HEAD and the working tree clean.' >&2
    exit 1
  fi
}
check_release
for tool in node npm jq tar; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
release=$(mktemp -d "${TMPDIR:-/tmp}/spider-man-release.XXXXXXXX")
trap 'rm -rf -- "$release"' EXIT
git archive "$sha" | tar -x -C "$release"
echo "Checking Git commit $sha"
(
  cd "$release"
  npm ci --ignore-scripts --no-audit --no-fund --engine-strict
  npm run typecheck
  npm test
  npm run build
)
check_release
cd "$release"
cf=./node_modules/.bin/cf
"$cf" deploy "${args[@]}"
if "$dry_run"; then exit 0; fi

echo "Deployment submitted. Verifying active Worker version for $sha"
worker=$(node --input-type=module -e 'import config from "./cloudflare.config.ts"; process.stdout.write(config.worker.name)')
for delay in 0 2 4; do
  sleep "$delay"
  if version=$("$cf" workers deployments list --worker "$worker" --per-page 1 |
      jq -er '.deployments[0].versions | select(length == 1 and .[0].percentage == 100) | .[0].version_id') &&
     "$cf" workers versions list --worker "$worker" |
      jq -e --arg id "$version" --arg sha "$sha" 'any(.[]; .id == $id and .annotations["workers/message"] == ("git " + $sha))' >/dev/null; then
    echo "Verified $worker Git SHA $sha Worker Version ID $version"
    exit 0
  fi
done
echo "Deployment may be live. Could not verify active Worker version for $sha. Inspect Cloudflare before retrying." >&2
exit 1
