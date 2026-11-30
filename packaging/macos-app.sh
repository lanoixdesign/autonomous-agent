#!/usr/bin/env bash
# Wrap a compiled Mac binary in a minimal .app and zip it.
#   packaging/macos-app.sh dist/AutonomousAgent 0.11.0 out/AutonomousAgent-macos-arm64.zip
set -euo pipefail
BIN="$1"
VERSION="$2"
ZIP="$3"
APP="$(dirname "$BIN")/AutonomousAgent.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
mv "$BIN" "$APP/Contents/MacOS/AutonomousAgent"
chmod +x "$APP/Contents/MacOS/AutonomousAgent"
if [ -f assets/icon.icns ]; then cp assets/icon.icns "$APP/Contents/Resources/icon.icns"; fi
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>AutonomousAgent</string>
  <key>CFBundleIdentifier</key>
  <string>design.lanoix.autonomous-agent</string>
  <key>CFBundleName</key>
  <string>AutonomousAgent</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
