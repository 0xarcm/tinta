#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
VERSION="$(python3 -c "import json; print(json.load(open('$ROOT_DIR/package.json'))['version'])")"
ELECTRON_VERSION="${ELECTRON_VERSION:-45.8.2}"
GH_BIN="${GH_BIN:-$(command -v gh || true)}"

DL_DIR="$ROOT_DIR/build/downloads"
APPDIR="$ROOT_DIR/build/appimage/Tinta.AppDir"
DIST_DIR="$ROOT_DIR/dist"
OUT_APPIMAGE="$DIST_DIR/Tinta-${VERSION}-x86_64.AppImage"

mkdir -p "$DL_DIR" "$DIST_DIR"

ELECTRON_ZIP="$DL_DIR/electron-v${ELECTRON_VERSION}-linux-x64.zip"
APPIMAGETOOL="$DL_DIR/appimagetool-x86_64.AppImage"

echo "==> 1/5 Compilando helper nativo Linux (tinta-helper)..."
bash "$ROOT_DIR/scripts/build-helper.sh"

echo "==> 2/5 Generando iconos PNG..."
python3 "$ROOT_DIR/scripts/generate-icons.py"

echo "==> 3/5 Verificando descargas (Electron v${ELECTRON_VERSION} y appimagetool)..."
if [[ ! -f "$ELECTRON_ZIP" ]]; then
  "$GH_BIN" release download "v${ELECTRON_VERSION}" \
    -R electron/electron \
    --pattern "electron-v${ELECTRON_VERSION}-linux-x64.zip" \
    --dir "$DL_DIR"
fi
if [[ ! -f "$APPIMAGETOOL" ]]; then
  "$GH_BIN" release download continuous \
    -R AppImage/appimagetool \
    --pattern "appimagetool-x86_64.AppImage" \
    --dir "$DL_DIR"
  chmod +x "$APPIMAGETOOL"
fi

echo "==> 4/5 Ensamblando AppDir..."
rm -rf "$APPDIR"
mkdir -p "$APPDIR/usr/lib/tinta/resources/app" \
         "$APPDIR/usr/share/applications" \
         "$APPDIR/usr/share/icons/hicolor/256x256/apps" \
         "$APPDIR/usr/share/icons/hicolor/512x512/apps"

python3 -c "
import zipfile, os
zpath = '$ELECTRON_ZIP'
dest = '$APPDIR/usr/lib/tinta'
with zipfile.ZipFile(zpath) as z:
    for info in z.infolist():
        target = os.path.join(dest, info.filename)
        mode = (info.external_attr >> 16) & 0o7777
        if info.filename.endswith('/'):
            os.makedirs(target, exist_ok=True)
            continue
        if ((info.external_attr >> 16) & 0o170000) == 0o120000:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            link_target = z.read(info.filename).decode('utf-8')
            if os.path.lexists(target):
                os.unlink(target)
            os.symlink(link_target, target)
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with z.open(info) as src, open(target, 'wb') as out:
            out.write(src.read())
        if mode:
            os.chmod(target, mode)
"

cp "$ROOT_DIR/package.json" "$APPDIR/usr/lib/tinta/resources/app/package.json"
cp -r "$ROOT_DIR/src" "$APPDIR/usr/lib/tinta/resources/app/src"

rm -f "$APPDIR/usr/lib/tinta/resources/default_app.asar"

cp "$ROOT_DIR/build/tinta-helper" "$APPDIR/usr/lib/tinta/resources/tinta-helper"
chmod 755 "$APPDIR/usr/lib/tinta/resources/tinta-helper"

mv "$APPDIR/usr/lib/tinta/electron" "$APPDIR/usr/lib/tinta/tinta"
chmod 755 "$APPDIR/usr/lib/tinta/tinta"
chmod 755 "$APPDIR/usr/lib/tinta/chrome-sandbox" 2>/dev/null || true

cp "$ROOT_DIR/src/assets/icon-256.png" "$APPDIR/tinta.png"
cp "$ROOT_DIR/src/assets/icon-256.png" "$APPDIR/usr/share/icons/hicolor/256x256/apps/tinta.png"
cp "$ROOT_DIR/src/assets/icon-512.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/tinta.png"
ln -sf "tinta.png" "$APPDIR/.DirIcon"

cat > "$APPDIR/tinta.desktop" <<'EOF'
[Desktop Entry]
Name=Tinta
Comment=Del habla al papel, en castellano
Exec=tinta %U
Icon=tinta
Terminal=false
Type=Application
Categories=Utility;
Keywords=dictado;voz;whisper;groq;castellano;español;tinta;
StartupWMClass=Tinta
EOF
cp "$APPDIR/tinta.desktop" "$APPDIR/usr/share/applications/tinta.desktop"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APPDIR="$(dirname "$(readlink -f "$0")")"
BIN="$APPDIR/usr/lib/tinta/tinta"

EXTRA_FLAGS=()
if [[ -f /proc/sys/kernel/unprivileged_userns_clone ]] && [[ "$(cat /proc/sys/kernel/unprivileged_userns_clone)" == "0" ]]; then
  EXTRA_FLAGS+=(--no-sandbox)
fi
if [[ "${TINTA_NO_SANDBOX:-0}" == "1" ]]; then
  EXTRA_FLAGS+=(--no-sandbox)
fi

if [[ "${TINTA_OZONE:-}" == "wayland" ]]; then
  EXTRA_FLAGS+=(--ozone-platform=wayland)
elif [[ -n "${WAYLAND_DISPLAY:-}" ]] && [[ -n "${DISPLAY:-}" ]]; then
  EXTRA_FLAGS+=(--ozone-platform=x11)
fi

exec "$BIN" "${EXTRA_FLAGS[@]}" "$@"
EOF
chmod 755 "$APPDIR/AppRun"

if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$APPDIR/tinta.desktop"
fi

echo "==> 5/5 Generando AppImage con appimagetool..."
rm -f "$OUT_APPIMAGE"
ARCH=x86_64 "$APPIMAGETOOL" --appimage-extract-and-run --comp zstd "$APPDIR" "$OUT_APPIMAGE"
chmod +x "$OUT_APPIMAGE"

(cd "$DIST_DIR" && sha256sum "$(basename "$OUT_APPIMAGE")" > SHA256SUMS.txt)
echo "==> Listo: $OUT_APPIMAGE ($(du -h "$OUT_APPIMAGE" | cut -f1))"
cat "$DIST_DIR/SHA256SUMS.txt"
