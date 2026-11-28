#!/bin/zsh
# Double-click to stop Shorts Studio (the one "Start Shorts Studio.command" started in the background).
cd "$(dirname "$0")"
if [ -f local/server.pid ] && kill "$(cat local/server.pid)" 2>/dev/null; then
  echo "Shorts Studio stopped."
else
  echo "Shorts Studio was not running from Start Shorts Studio.command."
fi
rm -f local/server.pid
(sleep 1.5; osascript -e 'tell application "Terminal" to close (every window whose name contains "Stop Shorts Studio")' >/dev/null 2>&1) & disown
