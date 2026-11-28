#!/bin/zsh
# Double-click to start Shorts Studio. Keep this window open while you use it; close it to stop.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  export NVM_DIR="$HOME/.nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found on this Mac. Ask Claude to set it up."
  read -r "?Press Return to close."
  exit 1
fi
URL="http://127.0.0.1:4777/"
# a tab in the Chrome you already use (falls back to the default browser if Chrome is not installed)
show() { open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"; }
if curl -s -o /dev/null "$URL"; then
  echo "Shorts Studio is already running. Opening it."
  show
  exit 0
fi
( sleep 1.2; show ) &
exec node server/index.js
