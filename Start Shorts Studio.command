#!/bin/zsh
# Double-click to start Shorts Studio. It runs quietly in the background (no window to keep open) and opens in
# Chrome, at http://127.0.0.1:4777/ or the port set in config.json. "Stop Shorts Studio.command" stops it.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  export NVM_DIR="$HOME/.nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found on this Mac. Install Node 22 or later (nodejs.org), then try again."
  read -r "?Press Return to close."
  exit 1
fi
port=$(node -e 'import("./server/lib/config.js").then((m) => console.log(m.cfg.port))')
URL="http://127.0.0.1:${port:-4777}/"
# a tab in the Chrome you already use (falls back to the default browser if Chrome is not installed)
show() { open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"; }
[[ "$1" == "quiet" ]] && show() { :; } # started again after an update: no new tab
printf '\e]0;Start Shorts Studio\a' # the window title the tidy-up looks for
# close this Terminal window once the script has finished (so nothing is left open)
tidy() { (sleep 0.6; osascript -e 'tell application "Terminal" to close (every window whose name contains "Start Shorts Studio")' >/dev/null 2>&1) & disown; }
if curl -s -o /dev/null "$URL"; then
  echo "Shorts Studio is already running. Opening it."
  show
  tidy
  exit 0
fi
mkdir -p local
nohup node server/index.js >> local/server.log 2>&1 &
echo $! > local/server.pid
disown
for i in {1..40}; do curl -s -o /dev/null "$URL" && break; sleep 0.25; done
if ! curl -s -o /dev/null "$URL"; then
  echo "Shorts Studio did not start. The last lines of local/server.log:"
  tail -n 15 local/server.log
  read -r "?Press Return to close."
  exit 1
fi
show
tidy
