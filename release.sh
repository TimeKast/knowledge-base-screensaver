#!/usr/bin/env bash
# Packages the distributable screensaver (folder mode) and, with --publish, creates a GitHub release
# in the public repo. Every installed Mac auto-updates to it within a day: publish deliberately.
#   bash release.sh             → build/release/{Knowledge-Base.zip,SHA256SUMS,VERSION}
#   bash release.sh --publish   → same, then `gh release create v<VERSION>`
set -euo pipefail
cd "$(dirname "$0")"
REPO="${KB_SAVER_REPO:-TimeKast/knowledge-base-screensaver}"
VERSION=$(cat VERSION)
OUT=build/release
# Private key that signs SHA256SUMS; its public half is pinned in dist/knowledge-base.sh. Never commit it.
KEY="${KB_SAVER_RELEASE_KEY:-$HOME/.config/timekast/knowledge-base-release/release_ed25519}"
[ -f "$KEY" ] || { echo "Falta la llave de firma: $KEY" >&2; exit 1; }
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "VERSION debe ser X.Y.Z" >&2; exit 1; }

bash build.sh --source folder --version "$VERSION"
rm -rf "$OUT" && mkdir -p "$OUT/stage"
/usr/bin/ditto "build/Knowledge Base.saver" "$OUT/stage/Knowledge Base.saver"
cp knowledge-base.sh "$OUT/stage/knowledge-base.sh"
(cd "$OUT/stage" && /usr/bin/ditto -c -k --norsrc . ../Knowledge-Base.zip)
rm -rf "$OUT/stage"
(cd "$OUT" && /usr/bin/shasum -a 256 Knowledge-Base.zip > SHA256SUMS)
/usr/bin/ssh-keygen -q -Y sign -f "$KEY" -n knowledge-base "$OUT/SHA256SUMS"
echo "v$VERSION" > "$OUT/VERSION"
echo "Paquete listo: $PWD/$OUT (v$VERSION)"

if [ "${1:-}" = "--publish" ]; then
  gh release create "v$VERSION" "$OUT/Knowledge-Base.zip" "$OUT/SHA256SUMS" "$OUT/SHA256SUMS.sig" \
    --repo "$REPO" --title "Knowledge Base $VERSION" --notes "Knowledge Base screensaver $VERSION"
fi
