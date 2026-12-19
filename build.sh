#!/usr/bin/env bash
# Builds "Knowledge Base.saver" with swiftc (no Xcode needed).
#   --source console  retired local console build; kept only until its branch leaves the Swift view
#   --source folder   (default) distributed build: reads the user's own notes folder (bundles the web scenes)
#   --version X.Y.Z   defaults to the VERSION file
set -euo pipefail
cd "$(dirname "$0")"
SOURCE=folder
VERSION=$(cat VERSION)
while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE=$2; shift 2 ;;
    --version) VERSION=$2; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
case "$SOURCE" in console|folder) ;; *) echo "--source must be console or folder" >&2; exit 2 ;; esac

OUT="build/Knowledge Base.saver"
rm -rf build
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources" build/obj
# Universal binary: Apple silicon and Intel Macs on macOS 14+.
for ARCH in arm64 x86_64; do
  swiftc -O -swift-version 5 -parse-as-library \
    -emit-library -module-name KnowledgeBase \
    -target "$ARCH-apple-macos14.0" \
    -framework ScreenSaver -framework WebKit -framework AppKit \
    -Xlinker -bundle \
    KnowledgeBase/*.swift \
    -o "build/obj/KnowledgeBase-$ARCH"
done
lipo -create build/obj/KnowledgeBase-arm64 build/obj/KnowledgeBase-x86_64 -output "$OUT/Contents/MacOS/KnowledgeBase"
rm -rf build/obj

cp KnowledgeBase/Info.plist "$OUT/Contents/Info.plist"
plutil -replace KBSource -string "$SOURCE" "$OUT/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$OUT/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$VERSION" "$OUT/Contents/Info.plist"
cp offline.html "$OUT/Contents/Resources/offline.html"
# Cover shown in System Settings → Screen Saver.
cp KnowledgeBase/thumbnail.png KnowledgeBase/thumbnail@2x.png "$OUT/Contents/Resources/"
if [ "$SOURCE" = folder ]; then
  node web/build.mjs "$OUT/Contents/Resources/web"
fi
plutil -lint "$OUT/Contents/Info.plist" >/dev/null
codesign --force --deep -s - "$OUT"
echo "OK ($SOURCE, v$VERSION): $PWD/$OUT"
