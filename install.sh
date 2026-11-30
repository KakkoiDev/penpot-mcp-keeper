#!/bin/sh
# Install penpot-mcp-keeper as a macOS login service (launchd): it starts at login, restarts if it stops.
# Run `node keeper.mjs --login` once first. Uninstall: launchctl bootout gui/$(id -u)/dev.penpot-mcp-keeper
set -e
dir=$(cd "$(dirname "$0")" && pwd)
node=$(command -v node)
[ -f "$dir/state.json" ] || { echo "Run: node $dir/keeper.mjs --login   (first)"; exit 1; }
plist="$HOME/Library/LaunchAgents/dev.penpot-mcp-keeper.plist"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.penpot-mcp-keeper</string>
  <key>ProgramArguments</key><array><string>$node</string><string>$dir/keeper.mjs</string></array>
  <key>WorkingDirectory</key><string>$dir</string>
$( [ -n "$PENPOT_URL" ] && echo "  <key>EnvironmentVariables</key><dict><key>PENPOT_URL</key><string>$PENPOT_URL</string></dict>" )
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$dir/keeper.out</string>
  <key>StandardErrorPath</key><string>$dir/keeper.out</string>
</dict></plist>
PLIST
# A keeper started by hand shares the browser profile: stop it, the service takes over
pkill -f "node .*keeper.mjs\$" 2>/dev/null || true
pkill -f "node keeper.mjs\$" 2>/dev/null || true
# Reinstalling: unload the old one and wait until launchd has let it go (bootstrap fails with error 5 before that)
if launchctl bootout "gui/$(id -u)/dev.penpot-mcp-keeper" 2>/dev/null; then
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    launchctl print "gui/$(id -u)/dev.penpot-mcp-keeper" >/dev/null 2>&1 || break
    sleep 1
  done
fi
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "Installed: $plist (log: $dir/keeper.log)"
