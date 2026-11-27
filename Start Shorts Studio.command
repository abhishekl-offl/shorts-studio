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
if curl -s -o /dev/null "$URL"; then
  echo "Shorts Studio is already running. Opening it."
  open "$URL"
  exit 0
fi
( sleep 1.2; open "$URL" ) &
exec node server/index.js
