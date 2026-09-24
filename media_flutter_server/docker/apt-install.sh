#!/usr/bin/env bash
#
# Install Debian packages, surviving a failing package index.
#
# Why this exists rather than a plain `apt-get install`:
#
#   `apt-get update` **exits 0 even when every mirror fails**. It reports the
#   failures on stderr and returns success, so a Dockerfile line like
#
#       RUN apt-get update && apt-get install -y ffmpeg
#
#   does not fail the build when the network is down or the index is stale — it
#   proceeds to `install`, which then fails with a confusing "Unable to locate
#   package" that looks like a wrong package name rather than an unreachable
#   mirror. That cost real time on this project.
#
# So the index is verified by checking that the files it should have written
# actually exist, and if they do not, a fallback mirror is tried. Only then does
# the install run.
#
# Usage:  apt-install.sh ffmpeg curl tini
#
set -euo pipefail

readonly FALLBACK_MIRROR="${APT_MIRROR:-http://mirror.leaseweb.com}"
readonly PRIMARY_SOURCES='/etc/apt/sources.list'
readonly DEBIAN_SOURCES='/etc/apt/sources.list.d/debian.sources'

# Debian 13 (trixie) and later put the sources in a deb822-format file at
# /etc/apt/sources.list.d/debian.sources, and /etc/apt/sources.list is empty or
# absent. Both layouts have to be handled or the mirror rewrite silently does
# nothing and the build keeps hitting the unreachable host.
point_at_mirror() {
  local mirror="$1"
  local host
  host="${mirror#*://}"

  if [[ -f "$DEBIAN_SOURCES" ]]; then
    sed -i -E "s|URIs: *https?://[^ ]+|URIs: ${mirror}/debian|g" "$DEBIAN_SOURCES"
    sed -i -E "s|URIs: *https?://[^ ]+/debian-security|URIs: ${mirror}/debian-security|g" \
      "$DEBIAN_SOURCES"
  fi

  if [[ -f "$PRIMARY_SOURCES" ]]; then
    sed -i -E "s|https?://[a-z0-9.-]+/debian|${mirror}/debian|g" "$PRIMARY_SOURCES"
  fi

  echo "apt: pointed package sources at ${host}"
}

# A successful update must leave at least one package index on disk. Without this
# check, the exit code is meaningless.
update_and_verify() {
  apt-get update -qq || true

  if compgen -G '/var/lib/apt/lists/*Packages*' >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

if ! update_and_verify; then
  echo 'apt: the package index did not download; trying the fallback mirror' >&2
  point_at_mirror "$FALLBACK_MIRROR"

  if ! update_and_verify; then
    echo 'apt: still no package index — the build cannot continue' >&2
    echo 'apt: set --build-arg APT_MIRROR=<a mirror you can reach>' >&2
    exit 1
  fi
fi

if [[ $# -eq 0 ]]; then
  echo 'apt: nothing to install'
  exit 0
fi

DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"

# The indices are only needed at build time; dropping them keeps the layer small.
rm -rf /var/lib/apt/lists/*
