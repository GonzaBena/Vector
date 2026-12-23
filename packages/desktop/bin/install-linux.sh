#!/usr/bin/env bash
set -euo pipefail

DESKTOP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$DESKTOP_DIR/../.." && pwd)"
LAUNCHER="$DESKTOP_DIR/bin/vector-app"
ICON_SRC="$REPO_DIR/packages/editor/public/icon-512.png"

APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
MIME_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/mime"
ICONS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"

mkdir -p "$APPS_DIR" "$MIME_DIR/packages" "$ICONS_DIR"

if [[ -f "$ICON_SRC" ]]; then
  cp "$ICON_SRC" "$ICONS_DIR/vector.png"
fi

cat > "$APPS_DIR/Vector.desktop" <<EOF
[Desktop Entry]
Version=1.0
Name=Vector
Comment=Editor vectorial local-first con IA (MCP) y Vector Cloud
Exec=$LAUNCHER %F
Terminal=false
Type=Application
Icon=vector
Categories=Graphics;VectorGraphics;2DGraphics;
MimeType=application/x-vector-document;application/x-vector-template;
StartupNotify=true
StartupWMClass=Vector
EOF
chmod +x "$APPS_DIR/Vector.desktop"

cat > "$MIME_DIR/packages/vector.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-vector-document">
    <comment>Documento de Vector</comment>
    <sub-class-of type="application/zip"/>
    <glob pattern="*.vct"/>
    <icon name="vector"/>
  </mime-type>
  <mime-type type="application/x-vector-template">
    <comment>Plantilla de Vector</comment>
    <sub-class-of type="application/zip"/>
    <glob pattern="*.vctt"/>
    <icon name="vector"/>
  </mime-type>
</mime-info>
EOF

command -v update-mime-database >/dev/null 2>&1 && update-mime-database "$MIME_DIR" || true
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS_DIR" || true
if command -v xdg-mime >/dev/null 2>&1; then
  xdg-mime default Vector.desktop application/x-vector-document || true
  xdg-mime default Vector.desktop application/x-vector-template || true
fi

echo "Vector Desktop instalado en $APPS_DIR/Vector.desktop (.vct / .vctt asociados)"
