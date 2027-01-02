#!/bin/zsh
# Builds Tools.app, signs it, puts it in ~/Applications and opens it.
# Pass --no-install to stop after target/Tools.app is signed.
set -e
cd "${0:A:h}"
IDENTITY=${TOOLS_SIGNING_IDENTITY:-Tools Local Signing}
VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
APP=target/Tools.app

cargo build --release -p tools-app
rm -rf $APP
mkdir -p $APP/Contents/{MacOS,Resources}
cp target/release/tools-app $APP/Contents/MacOS/Tools

ICONS=$(mktemp -d)/AppIcon.iconset
mkdir -p $ICONS
for n in 16 32 128 256 512; do
  sips -z $n $n tools-app/icon.png --out $ICONS/icon_${n}x${n}.png > /dev/null
  sips -z $((n * 2)) $((n * 2)) tools-app/icon.png --out $ICONS/icon_${n}x${n}@2x.png > /dev/null
done
iconutil -c icns $ICONS -o $APP/Contents/Resources/AppIcon.icns
rm -rf ${ICONS:h}

cat > $APP/Contents/Info.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>xyz.otagera.tools</string>
<key>CFBundleName</key><string>Tools</string>
<key>CFBundleExecutable</key><string>Tools</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>LSMinimumSystemVersion</key><string>26.0</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSDownloadsFolderUsageDescription</key><string>Tools saves files you receive to Downloads.</string>
</dict></plist>
P
plutil -lint -s $APP/Contents/Info.plist
# The same certificate every time, so macOS keeps the app's permissions.
codesign --force --sign "$IDENTITY" $APP
codesign --verify --strict $APP
[[ $1 == --no-install ]] && exit

TARGET=~/Applications/Tools.app
if [[ -e $TARGET ]]; then
  ID=$(defaults read $TARGET/Contents/Info CFBundleIdentifier 2> /dev/null || true)
  [[ $ID == xyz.otagera.tools ]] || { echo "$TARGET is a different app; move it first." >&2; exit 1 }
  pkill -f "^$TARGET/Contents/MacOS/Tools" && sleep 1 || true
  rm -rf $TARGET
fi
mkdir -p ~/Applications
ditto $APP $TARGET
open $TARGET
echo "Tools is in your menu bar."
