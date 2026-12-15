#!/usr/bin/env bash
# Install Alákòóso: download the release executable and set up services.
#
#   curl -fsSL https://raw.githubusercontent.com/AbdRaqeeb/alakoso/main/scripts/install.sh | bash -s -- [--service] [--listen ADDR]
#
# Options:
#   --service      Also install the background services (systemd user units on
#                  Linux, launchd agents on macOS) so `alakoso ui` and
#                  `alakoso supervise` come back after a reboot.
#   --listen ADDR  Dashboard bind address (default 127.0.0.1).
set -euo pipefail

REPO="${ALAKOSO_REPO:-AbdRaqeeb/alakoso}"
REF="${ALAKOSO_REF:-latest}"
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
URL="https://github.com/$REPO/releases/$REF/download/alakoso-$OS"
echo "downloading: $URL"
if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 -o "$BIN_DIR/alakoso" "$URL"
else
    wget -q -O "$BIN_DIR/alakoso" "$URL"
fi
chmod +x "$BIN_DIR/alakoso"

args=(install)
if [ "$WITH_SERVICE" = 1 ]; then args+=(--service --listen "$LISTEN"); fi
exec "$BIN_DIR/alakoso" "${args[@]}"
