#!/usr/bin/env bash
# Install Akoso: download the release executable and set up services.
#
#   curl -fsSL https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.sh | bash -s -- [--service] [--listen ADDR]
#
# Options:
#   --service      Also install the background services (systemd user units on
#                  Linux, launchd agents on macOS) so `akoso ui` and
#                  `akoso supervise` come back after a reboot.
#   --listen ADDR  Dashboard bind address (default 127.0.0.1).
set -euo pipefail

REPO="${AKOSO_REPO:-AbdRaqeeb/akoso}"
REF="${AKOSO_REF:-latest}"
WITH_SERVICE=0
LISTEN="127.0.0.1"

while [ $# -gt 0 ]; do
    case "$1" in
        --service) WITH_SERVICE=1 ;;
        --listen) LISTEN="${2:?--listen needs an address}"; shift ;;
        --listen=*) LISTEN="${1#*=}" ;;
        -h|--help) sed -n 's/^# \{0,1\}//p' "$0" | sed -n '2,20p'; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) OS=darwin-arm64 ;;
    Darwin-x86_64) OS=darwin-x64 ;;
    Linux-x86_64) OS=linux-x64 ;;
    Linux-aarch64) OS=linux-arm64 ;;
    *) echo "error: unsupported platform: $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

BIN_DIR="$HOME/.local/bin"
mkdir -p "$BIN_DIR"
if [ "$REF" = latest ]; then
    BASE="https://github.com/$REPO/releases/latest/download"
else
    BASE="https://github.com/$REPO/releases/download/$REF"
fi
URL="$BASE/akoso-$OS"

fetch() { # fetch URL FILE
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --retry 3 -o "$2" "$1"
    else
        wget -q -O "$2" "$1"
    fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "downloading: $URL"
if ! fetch "$URL" "$TMP/akoso-$OS"; then
    echo "error: could not download $URL" >&2
    echo "       (is there a release yet? see https://github.com/$REPO/releases)" >&2
    exit 1
fi

# Check the download against the release's SHA256SUMS.txt.
fetch "$BASE/SHA256SUMS.txt" "$TMP/SHA256SUMS.txt"
want="$(awk -v f="akoso-$OS" '$2 == f || $2 == "*" f { print $1 }' "$TMP/SHA256SUMS.txt")"
if command -v sha256sum >/dev/null 2>&1; then
    got="$(sha256sum "$TMP/akoso-$OS" | awk '{ print $1 }')"
else
    got="$(shasum -a 256 "$TMP/akoso-$OS" | awk '{ print $1 }')"
fi
if [ -z "$want" ] || [ "$want" != "$got" ]; then
    echo "error: checksum mismatch for akoso-$OS (expected ${want:-nothing}, got $got)" >&2
    exit 1
fi
echo "checksum ok"
mv "$TMP/akoso-$OS" "$BIN_DIR/akoso"
chmod +x "$BIN_DIR/akoso"
rm -rf "$TMP" # exec below skips the EXIT trap

args=(install)
if [ "$WITH_SERVICE" = 1 ]; then args+=(--service --listen "$LISTEN"); fi
exec "$BIN_DIR/akoso" "${args[@]}"
