#!/bin/sh
#
# Install Debian packages, falling back to an alternative mirror when the
# default one is unreachable.
#
# Why this exists: on some networks (corporate proxies, filtered DNS) neither
# deb.debian.org nor security.debian.org can be reached from inside a container,
# and the build dies at the first apt-get. Rather than hardcode a mirror, we try
# the official one first — correct for most machines and for the Raspberry Pi —
# and only switch if it genuinely fails.
#
# Override the fallback with:  docker build --build-arg APT_MIRROR=<url>

set -eu

FALLBACK="${APT_MIRROR:-http://mirror.leaseweb.com}"

SOURCES=/etc/apt/sources.list.d/debian.sources
[ -f "$SOURCES" ] || SOURCES=/etc/apt/sources.list

# apt-get update exits 0 even when *every* repository failed — it only prints
# warnings. So success has to be judged by whether a package index actually
# landed on disk, not by the exit code.
indexes_available() {
  ls /var/lib/apt/lists/*Packages* >/dev/null 2>&1
}

apt-get update -qq 2>/dev/null || true

if ! indexes_available; then
  echo ">> apt: default Debian mirror unreachable — falling back to $FALLBACK"
  sed -i "s|http://deb.debian.org|$FALLBACK|g; s|http://security.debian.org|$FALLBACK|g" "$SOURCES"

  apt-get update -qq 2>/dev/null || true

  if ! indexes_available; then
    echo ">> apt: no usable Debian mirror found." >&2
    echo ">> apt: retry with  docker build --build-arg APT_MIRROR=<a mirror you can reach>" >&2
    exit 1
  fi
  echo ">> apt: using fallback mirror (security archive may be unavailable)"
fi

apt-get install -y --no-install-recommends "$@"
rm -rf /var/lib/apt/lists/*
