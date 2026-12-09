#!/bin/sh
# Installs plugins from github.com/latekvo/oc-plugins. Usage: install.sh [plugin...] (default: all)
set -eu

all="pinned-prompt session-history session-send chat-marks auto-compact-idle auto-compact-threshold"
plugins=${*:-$all}

case "$(uname -s)" in
  Darwin) data="$HOME/Library/Application Support" ;;
  *) data="${XDG_DATA_HOME:-$HOME/.local/share}" ;;
esac
server="${XDG_CONFIG_HOME:-$HOME/.config}/opencode/plugins"

# Every Rune channel present (dev, stable, beta), or dev's when none is yet.
channels=""
for c in rune-opencode rune-opencode.stable rune-opencode.beta; do
  if [ -d "$data/$c" ]; then channels="$channels $c"; fi
done
channels=${channels:-rune-opencode}
rune=""

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL https://codeload.github.com/latekvo/oc-plugins/tar.gz/main | tar -xz -C "$tmp" --strip-components=2 oc-plugins-main/rune

for p in $plugins; do
  src="$tmp/$p"
  if [ ! -d "$src" ]; then echo "Unknown plugin: $p (available: $all)" >&2; exit 1; fi
  if [ -f "$src/plugin.toml" ]; then
    for c in $channels; do
      dest="$data/$c/plugins/$p"
      rm -rf "$dest"
      mkdir -p "$dest"
      cp "$src/plugin.toml" "$src"/*.js "$dest/"
      if [ -d "$src/icons" ]; then cp -R "$src/icons" "$dest/"; fi
      echo "Installed $p to $dest"
    done
    rune=1
  else
    mkdir -p "$server"
    cp "$src/index.ts" "$server/$p.ts"
    echo "Installed $p to $server/$p.ts"
  fi
done

if [ -n "$rune" ]; then echo "Restart OpenCode (Rune) and enable each plugin when it asks."; fi
