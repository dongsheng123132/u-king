#!/bin/sh
# 用本地临时应用和下载夹具跑官网安装脚本，不访问网络、真实应用、用户设置或桌面会话。
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Darwin ] || { echo "Requires macOS"; exit 1; }
DEMO=$(mktemp -d)
trap 'rm -rf "$DEMO"' EXIT
export DEMO
mkdir -p "$DEMO/bin" "$DEMO/package/U-King.app/Contents/MacOS" "$DEMO/Applications" "$DEMO/tmp"
export TMPDIR="$DEMO/tmp"
APP="$DEMO/Applications/U-King.app"
sed 's|^APP="/Applications/U-King.app"$|APP="$DEMO/Applications/U-King.app"|' website/install-mac.sh > "$DEMO/install.sh"
grep -Fxq 'APP="$DEMO/Applications/U-King.app"' "$DEMO/install.sh"
! grep -Fq '"/Applications/U-King.app"' "$DEMO/install.sh" || exit 1
cat > "$DEMO/bin/curl" <<'STUB'
#!/bin/sh
set -eu
while [ "$#" -gt 1 ]; do
  if [ "$1" = "-o" ]; then out=$2; shift; fi
  shift
done
case "$1" in
  */version.json)
    case "$1" in
      *u-claw.org.cn*) printf '{"version":"1.5.2"}' > "$out" ;;
      *) cp "$DEMO/manifest" "$out" ;;
    esac ;;
  */U-King-Mac.zip)
    echo "$1" >> "$DEMO/downloads"
    if [ -f "$DEMO/concurrent" ]; then
      plutil -replace CFBundleShortVersionString -string 1.7.0 "$DEMO/Applications/U-King.app/Contents/Info.plist"
    fi
    case "$1" in
      *u-claw.org.cn*) printf 'demo' > "$out" ;;
      *) cp "$DEMO/demo.zip" "$out" ;;
    esac ;;
  *) exit 22 ;;
esac
STUB
cat > "$DEMO/bin/mv" <<'STUB'
#!/bin/sh
case "$*" in
  *new.app*) [ ! -f "$DEMO/interrupt" ] || exit 1 ;;
esac
exec /bin/mv "$@"
STUB
for cmd in osascript sleep open lsof; do
  printf '#!/bin/sh\necho %s >> "$DEMO/actions"\n' "$cmd" > "$DEMO/bin/$cmd"
done
echo 'exit 1' >> "$DEMO/bin/lsof"
chmod +x "$DEMO/bin/"*
export PATH="$DEMO/bin:/usr/bin:/bin:/usr/sbin:/sbin"
# 构造最小可验签的独立包。只复制系统 true，绝不执行它。
bundle="$DEMO/package/U-King.app"
cp /usr/bin/true "$bundle/Contents/MacOS/u-king-mini"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.uking.mini</string>
<key>CFBundleShortVersionString</key><string>1.6.0</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>u-king-mini</string>
</dict></plist>
PLIST
codesign --force -s - "$bundle"
ditto -c -k --keepParent "$bundle" "$DEMO/demo.zip"
hash=$(shasum -a 256 "$DEMO/demo.zip" | awk '{print $1}')
manifest() { printf '{"version":"%s","mac_sha256":"%s"}\n' "$1" "$2" > "$DEMO/manifest"; }
installed() { plutil -extract CFBundleShortVersionString raw -o - "$APP/Contents/Info.plist"; }
install_demo() { sh "$DEMO/install.sh" "$@" > "$DEMO/log" 2>&1; }
expect_failure() { if install_demo; then cat "$DEMO/log"; exit 1; fi; }

manifest 1.6.0 "$hash"
install_demo || { cat "$DEMO/log"; exit 1; }
[ "$(installed)" = 1.6.0 ]
[ "$(wc -l < "$DEMO/downloads" | tr -d ' ')" = 2 ]
grep -Fxq open "$DEMO/actions"
rm "$DEMO/downloads" "$DEMO/actions"
install_demo
manifest 1.5.2 "$hash"
install_demo --force
[ "$(installed)" = 1.6.0 ] && [ ! -e "$DEMO/downloads" ] && [ ! -e "$DEMO/actions" ] || exit 1

manifest 1.10.0 "$hash"
expect_failure
grep -q '安装包版本' "$DEMO/log"
manifest 1.10.0 "$(printf '%064d' 0)"
expect_failure
grep -q '校验值' "$DEMO/log"
[ ! -e "$DEMO/actions" ]
[ "$(installed)" = 1.6.0 ]

manifest 1.6.0 "$hash"
touch "$DEMO/concurrent"
plutil -replace CFBundleShortVersionString -string 1.5.2 "$APP/Contents/Info.plist"
expect_failure
[ "$(installed)" = 1.7.0 ] && [ ! -e "$DEMO/actions" ] || exit 1
grep -q '下载期间本机应用发生变化' "$DEMO/log"
rm "$DEMO/concurrent"
plutil -replace CFBundleShortVersionString -string 1.5.2 "$APP/Contents/Info.plist"
touch "$DEMO/interrupt"
expect_failure
[ "$(installed)" = 1.5.2 ]
grep -Fxq osascript "$DEMO/actions"
rm "$DEMO/interrupt"
install_demo || { cat "$DEMO/log"; exit 1; }
[ "$(installed)" = 1.6.0 ]
[ -z "$(find "$DEMO/Applications" -name '.U-King.install.*' -print)" ]
echo "PASS · fresh install, mirror fallback, same version, downgrade, stale ZIP, SHA-256 mismatch, concurrent update, rollback, upgrade"
