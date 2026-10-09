#!/bin/bash
# Knowledge Base screensaver — install, update and uninstall.
#   curl -fsSL https://raw.githubusercontent.com/TimeKast/knowledge-base-screensaver/main/knowledge-base.sh | bash
#   ~/Library/Application\ Support/KnowledgeBase/knowledge-base.sh update      (run daily by launchd)
#   ~/Library/Application\ Support/KnowledgeBase/knowledge-base.sh uninstall
# Every release is signed: SHA256SUMS carries an SSH signature checked against the key pinned below,
# so only the holder of the release key can ship code to installed Macs.
# Testing: KB_SAVER_RELEASE_DIR=<dir with Knowledge-Base.zip, SHA256SUMS, SHA256SUMS.sig, VERSION> installs from a
# local folder; KB_SAVER_TEST=1 also skips launchctl and killall so a fake HOME never touches the real session.
set -euo pipefail

REPO="${KB_SAVER_REPO:-TimeKast/knowledge-base-screensaver}"
NAME="Knowledge Base.saver"
SAVERS="$HOME/Library/Screen Savers"
SUPPORT="$HOME/Library/Application Support/KnowledgeBase"
LOGS="$HOME/Library/Logs/KnowledgeBase"
LABEL="com.timekast.knowledge-base.updater"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
CONTAINER="$HOME/Library/Containers/com.apple.ScreenSaver.Engine.legacyScreenSaver/Data/Library"
ASSET="Knowledge-Base.zip"
SIGNER="knowledge-base-release"
SIG_NAMESPACE="knowledge-base"
RELEASE_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIH/F2qNsl32vF/SFx/usT1ukmx3VY4cCu6bX4Ff6qwRg"
TAG_FORMAT='^v[0-9]+\.[0-9]+\.[0-9]+$'

WORK=""
LOCK=""
# Globals, not function locals: the EXIT trap runs after the function's locals are gone.
cleanup() {
  [ -n "$WORK" ] && rm -rf "$WORK"
  [ -n "$LOCK" ] && rmdir "$LOCK" 2>/dev/null
  return 0
}
trap cleanup EXIT

say() { printf '%s\n' "$*"; }
fail() { say "Error: $*" >&2; exit 1; }

installed_version() {
  /usr/bin/plutil -extract CFBundleShortVersionString raw "$SAVERS/$NAME/Contents/Info.plist" 2>/dev/null || echo "0.0.0"
}

# True when version $1 is strictly greater than $2 (both X.Y.Z, compared numerically).
newer() {
  local IFS=. a b i
  read -r -a a <<< "$1"; read -r -a b <<< "$2"
  for i in 0 1 2; do
    [ "${a[$i]:-0}" -gt "${b[$i]:-0}" ] && return 0
    [ "${a[$i]:-0}" -lt "${b[$i]:-0}" ] && return 1
  done
  return 1
}

# Prints the latest release tag (vX.Y.Z), or nothing when it cannot be determined.
latest_tag() {
  local tag
  if [ -n "${KB_SAVER_RELEASE_DIR:-}" ]; then
    tag=$(cat "$KB_SAVER_RELEASE_DIR/VERSION")
  else
    tag=$(/usr/bin/curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
      | /usr/bin/sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1) || true
  fi
  # Anything that is not exactly vX.Y.Z is ignored: it can neither win a comparison nor shape a URL.
  [[ "$tag" =~ $TAG_FORMAT ]] && printf '%s\n' "$tag"
  return 0
}

# One run at a time (the daily agent and a manual install could otherwise race on the same files).
take_lock() {
  mkdir -p "$SUPPORT"
  local lock="$SUPPORT/.lock"
  if ! mkdir "$lock" 2>/dev/null; then
    # A crashed run leaves the lock behind; an hour is far longer than any update.
    if [ -n "$(find "$lock" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then rmdir "$lock" 2>/dev/null || true; fi
    mkdir "$lock" 2>/dev/null || return 1
  fi
  LOCK=$lock
}

# Downloads the release into $1, then checks signature → checksums → bundle before anything is installed.
fetch_release() {
  local dir=$1 tag=$2 bundle
  if [ -n "${KB_SAVER_RELEASE_DIR:-}" ]; then
    cp "$KB_SAVER_RELEASE_DIR/$ASSET" "$KB_SAVER_RELEASE_DIR/SHA256SUMS" "$KB_SAVER_RELEASE_DIR/SHA256SUMS.sig" "$dir/"
  else
    local base="https://github.com/$REPO/releases/download/$tag"
    /usr/bin/curl -fsSL -o "$dir/$ASSET" "$base/$ASSET"
    /usr/bin/curl -fsSL -o "$dir/SHA256SUMS" "$base/SHA256SUMS"
    /usr/bin/curl -fsSL -o "$dir/SHA256SUMS.sig" "$base/SHA256SUMS.sig"
  fi
  printf '%s %s\n' "$SIGNER" "$RELEASE_KEY" > "$dir/allowed_signers"
  /usr/bin/ssh-keygen -Y verify -f "$dir/allowed_signers" -I "$SIGNER" -n "$SIG_NAMESPACE" -s "$dir/SHA256SUMS.sig" \
    < "$dir/SHA256SUMS" >/dev/null 2>&1 || fail "la firma del release no es válida; no se instaló nada."
  (cd "$dir" && /usr/bin/shasum -a 256 -c SHA256SUMS >/dev/null 2>&1) || fail "la descarga no coincide con SHA256SUMS; no se instaló nada."
  /usr/bin/ditto -x -k "$dir/$ASSET" "$dir/unpacked"
  bundle="$dir/unpacked/$NAME"
  [ -x "$bundle/Contents/MacOS/KnowledgeBase" ] && [ -f "$dir/unpacked/knowledge-base.sh" ] || fail "el release está incompleto."
  [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$bundle/Contents/Info.plist" 2>/dev/null)" = "${tag#v}" ] \
    || fail "la versión del protector no coincide con el release $tag."
  /usr/bin/codesign --verify --deep --strict "$bundle" 2>/dev/null || fail "el protector del release no pasa la verificación de firma."
}

# Swaps the bundle in place; a running screensaver keeps the old copy until it next starts.
place_files() {
  local dir=$1
  mkdir -p "$SAVERS" "$SUPPORT" "$LOGS"
  rm -rf "$SAVERS/$NAME.new"
  /usr/bin/ditto "$dir/unpacked/$NAME" "$SAVERS/$NAME.new"
  rm -rf "$SAVERS/$NAME"
  mv "$SAVERS/$NAME.new" "$SAVERS/$NAME"
  /usr/bin/install -m 755 "$dir/unpacked/knowledge-base.sh" "$SUPPORT/knowledge-base.sh"
  [ -n "${KB_SAVER_TEST:-}" ] && return
  # Pick up the new bundle, unless the screensaver is on screen right now.
  if ! /usr/bin/pgrep -x ScreenSaverEngine >/dev/null; then /usr/bin/killall legacyScreenSaver 2>/dev/null || true; fi
}

install_agent() {
  mkdir -p "$(dirname "$AGENT")"
  # A calendar slot (unlike StartInterval) survives daily reboots and runs on wake if it was missed.
  local hour=$(( 9 + RANDOM % 10 )) minute=$(( RANDOM % 60 ))
  cat > "$AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$SUPPORT/knowledge-base.sh</string><string>update</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>$minute</integer></dict>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOGS/updater.log</string>
  <key>StandardErrorPath</key><string>$LOGS/updater.log</string>
</dict>
</plist>
PLIST
  [ -n "${KB_SAVER_TEST:-}" ] && return
  local domain="gui/$(id -u)"
  /bin/launchctl bootout "$domain/$LABEL" 2>/dev/null || true
  # bootstrap right after bootout can briefly fail with "Input/output error".
  /bin/launchctl bootstrap "$domain" "$AGENT" 2>/dev/null || { sleep 1; /bin/launchctl bootstrap "$domain" "$AGENT"; }
}

require_macos() {
  local major
  major=$(/usr/bin/sw_vers -productVersion | cut -d. -f1)
  [ "$major" -ge 14 ] || fail "necesitas macOS 14 (Sonoma) o más reciente."
}

cmd_install() {
  require_macos
  take_lock || fail "ya hay una instalación o actualización en curso; intenta en un minuto."
  local tag
  tag=$(latest_tag)
  [ -n "$tag" ] || fail "no encontré ninguna versión publicada."
  WORK=$(mktemp -d)
  say "Descargando Knowledge Base $tag…"
  fetch_release "$WORK" "$tag"
  place_files "$WORK"
  install_agent
  say ""
  say "Listo: Knowledge Base ${tag#v} está instalado y se actualizará solo."
  say "Ahora abre Ajustes del Sistema → Protector de pantalla → Knowledge Base → Opciones…"
  say "y elige la carpeta con tus notas en Markdown (por ejemplo, tu bóveda de Obsidian)."
}

cmd_update() {
  take_lock || exit 0
  local tag current
  tag=$(latest_tag)
  [ -n "$tag" ] || exit 0
  current=$(installed_version)
  newer "${tag#v}" "$current" || exit 0
  WORK=$(mktemp -d)
  fetch_release "$WORK" "$tag"
  place_files "$WORK"
  say "$(date -u +%FT%TZ) actualizado de $current a ${tag#v}"
}

cmd_uninstall() {
  [ -n "${KB_SAVER_TEST:-}" ] || /bin/launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$AGENT"
  rm -rf "$SAVERS/$NAME" "$SUPPORT" "$LOGS" "$CONTAINER/Caches/KnowledgeBase"
  # The chosen folder (bookmark) and options live in the screensaver host's container.
  rm -f "$CONTAINER"/Preferences/ByHost/com.timekast.knowledge-base.*.plist "$CONTAINER/Preferences/com.timekast.knowledge-base.plist"
  [ -n "${KB_SAVER_TEST:-}" ] || /usr/bin/killall legacyScreenSaver 2>/dev/null || true
  say "Knowledge Base se desinstaló. Tus notas no se tocaron."
}

case "${1:-install}" in
  install) cmd_install ;;
  update) cmd_update ;;
  uninstall) cmd_uninstall ;;
  *) fail "uso: knowledge-base.sh [install|update|uninstall]" ;;
esac
