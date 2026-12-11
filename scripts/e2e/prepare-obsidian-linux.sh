#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_WORKSPACE:?}" "${GITHUB_ENV:?}" "${OBSIDIAN_VERSION:?}" "${INSTALLER_SHA256:?}" "${ARCHIVE_SHA256:?}"
if [[ ! $OBSIDIAN_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ! $INSTALLER_SHA256 =~ ^[a-f0-9]{64}$ || ! $ARCHIVE_SHA256 =~ ^[a-f0-9]{64}$ ]]; then
  echo "Invalid Obsidian version or SHA-256 digest" >&2
  exit 1
fi

cache="$GITHUB_WORKSPACE/.cache/obsidian/$OBSIDIAN_VERSION"
runtime="$GITHUB_WORKSPACE/.test-runtime"
mkdir -p "$cache" "$runtime"

download_verified() {
  local name=$1 digest=$2
  local file="$cache/$name"
  if [[ -f $file ]] && printf '%s  %s\n' "$digest" "$file" | sha256sum --check --status; then
    return
  fi
  curl --fail --location --retry 3 --output "$file.download" \
    "https://github.com/obsidianmd/obsidian-releases/releases/download/v$OBSIDIAN_VERSION/$name"
  printf '%s  %s\n' "$digest" "$file.download" | sha256sum --check
  mv -- "$file.download" "$file"
}

installer="obsidian_${OBSIDIAN_VERSION}_amd64.deb"
archive="obsidian-$OBSIDIAN_VERSION.asar"
download_verified "$installer" "$INSTALLER_SHA256"
download_verified "$archive.gz" "$ARCHIVE_SHA256"

sudo apt-get install --yes --no-install-recommends "$cache/$installer"
test -x /opt/Obsidian/obsidian
gzip -dc "$cache/$archive.gz" > "$runtime/$archive"
{
  printf 'OBSIDIAN_EXECUTABLE=/opt/Obsidian/obsidian\n'
  printf 'OBSIDIAN_ARCHIVE=%s\n' "$runtime/$archive"
} >> "$GITHUB_ENV"
