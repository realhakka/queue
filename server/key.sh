#!/bin/sh
# Runs in Cloudflare's build only. Makes the encryption key once, inside Cloudflare, without showing it to anyone.
[ -n "$WORKERS_CI" ] || exit 0
names=$(npx wrangler secret list --name queue 2>/dev/null) || { echo "Could not check the encryption key; leaving it as it is."; exit 0; }
case "$names" in
  *DATA_KEY*) echo "Encryption key already exists." ;;
  *\[*) head -c 32 /dev/urandom | base64 | npx wrangler secret put DATA_KEY --name queue >/dev/null 2>&1 && echo "Encryption key created." || echo "Encryption key NOT created." ;;
  *) echo "Unexpected answer; leaving the encryption key as it is." ;;
esac
