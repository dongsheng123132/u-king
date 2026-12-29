#!/bin/sh
# U-King Mac 一键安装 / 升级
#
# 安装前按清单和应用包的真实版本校验，保留较新的本机版本。
# 用法（终端粘贴回车）：
#   curl -fsSL https://www.u-claw.org.cn/uking/install-mac.sh | sh
#   curl -fsSL https://www.u-claw.org.cn/uking/install-mac.sh | sh -s -- --force   # 已最新也重装
set -e

# 🔴 线路顺序必须与 src-tauri/src/installer.rs::VERSION_URLS 一致：
# u-claw.org.cn 国内可达优先，cloud.u-claw.org 在部分网络会被 SNI reset。
# 客户能执行这个脚本，就证明第一条线是通的 —— 所以它必须排第一，
# 不能像旧版 dl.ps1 那样把已验证可达的域名漏在列表外。
VERSION_URLS="https://u-claw.org.cn/uking/version.json
https://cloud.u-claw.org/uking/version.json
https://www.u-king.org/version.json"

ZIP_BASES="https://u-claw.org.cn/download/
https://cloud.u-claw.org/download/
https://www.u-king.org/download/"

ZIP_NAME="U-King-Mac.zip"
APP="/Applications/U-King.app"
FORCE=""
[ "$1" = "--force" ] && FORCE=1

echo ""
echo "  U-King Mac 安装程序"
echo "  ──────────────────"

# ── 1. 查最新版本（多线路，任一条通即可）────────────────────────────────
# 全程只使用系统工具。并行查询，某条镜像落后时选择最高有效版本及其对应的哈希。
TMP=$(mktemp -d)
STAGE=""
cleanup() {
  rm -rf "$TMP"
  [ -n "$STAGE" ] || return 0
  if [ -d "$STAGE/previous.app" ]; then
    if [ ! -e "$APP" ] && [ ! -L "$APP" ]; then
      mv "$STAGE/previous.app" "$APP" || true
    fi
    if [ -d "$STAGE/previous.app" ]; then
      echo "  已保留原版，请从 $STAGE/previous.app 恢复。"
      return 0
    fi
  fi
  rm -rf "$STAGE"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

newer() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    split(a,x,"[.]")
    split(b,y,"[.]")
    for (i=1;i<=3;i++) if (x[i]+0 != y[i]+0) exit (x[i]+0 > y[i]+0 ? 0 : 1)
    exit 1
  }'
}

field() {
  # 兼容没有 plutil raw 输出模式的旧 macOS，字段只用版本号、标识符和哈希。
  plutil -extract "$2" xml1 -o - "$1" 2>/dev/null | sed -n 's|.*<string>\([^<]*\)</string>.*|\1|p'
}

echo "  正在查询最新版本…"
LATEST=""
MAC_SHA=""
count=0
for u in $VERSION_URLS; do
  count=$((count + 1))
  (
    curl -q -fsSL --proto '=https' --max-filesize 1048576 --connect-timeout 8 -m 15 -o "$TMP/$count.part" "$u" 2>/dev/null &&
      mv "$TMP/$count.part" "$TMP/$count.json"
  ) &
done
wait
for manifest in "$TMP"/*.json; do
  [ -f "$manifest" ] || continue
  v=$(field "$manifest" version)
  printf '%s\n' "$v" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || continue
  sum=$(field "$manifest" mac_sha256 | tr A-F a-f)
  if [ -n "$sum" ] && ! printf '%s\n' "$sum" | grep -Eq '^[0-9a-f]{64}$'; then continue; fi
  if [ -z "$LATEST" ] || newer "$v" "$LATEST" || { [ "$v" = "$LATEST" ] && [ -z "$MAC_SHA" ]; }; then
    LATEST=$v
    MAC_SHA=$sum
  fi
done

INSTALLED=""
ORIGINAL=""
if [ -L "$APP" ] || [ -e "$APP" ]; then
  INSTALLED=$(field "$APP/Contents/Info.plist" CFBundleShortVersionString)
  if [ -L "$APP" ] || [ "$(field "$APP/Contents/Info.plist" CFBundleIdentifier)" != "org.uking.mini" ] ||
      ! printf '%s\n' "$INSTALLED" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "  无法确认已有应用的身份或版本，已保留原件。"
    exit 1
  fi
  ORIGINAL=$(stat -f '%d:%i' "$APP")
fi

# 下载期间可能有其它安装器完成更新，退出或移走应用前再核对一次。
check_original() {
  if [ -z "$ORIGINAL" ]; then
    if [ ! -e "$APP" ] && [ ! -L "$APP" ]; then return 0; fi
  elif [ ! -L "$APP" ] && [ -d "$APP" ] && [ "$(stat -f '%d:%i' "$APP")" = "$ORIGINAL" ] &&
       [ "$(field "$APP/Contents/Info.plist" CFBundleIdentifier)" = "org.uking.mini" ] &&
       [ "$(field "$APP/Contents/Info.plist" CFBundleShortVersionString)" = "$INSTALLED" ]; then
    return 0
  fi
  echo "  下载期间本机应用发生变化，已停止安装，请重新检查版本。"
  exit 1
}

if [ -z "$LATEST" ]; then
  # 三条线全不通。不猜原因（旧文案爱说「还在上传」，其实包一直都在），
  # 如实说网络不可达，并且明确告诉用户已装的那版没被动过。
  echo "  ⚠️  查不到最新版本（三条线路都没通，可能是网络或防火墙）。"
  if [ -n "$INSTALLED" ]; then
    echo "     你已安装的 v$INSTALLED 保持不变，可以正常使用。"
    echo "     手动下载：https://www.u-claw.org.cn/uking/"
    exit 0
  fi
  echo "     手动下载：https://www.u-claw.org.cn/uking/"
  exit 1
fi

echo "  最新版本：v$LATEST"

if [ -n "$INSTALLED" ]; then
  echo "  已装版本：v$INSTALLED"
  if newer "$INSTALLED" "$LATEST"; then
    echo "  本机版本较新，保留 v$INSTALLED。官网当前提供 v$LATEST。"
    exit 0
  fi
  if [ "$INSTALLED" = "$LATEST" ] && [ -z "$FORCE" ]; then
    echo ""
    echo "  ✅ 已经是最新版（v$INSTALLED），无需重装。"
    echo "     要强制重装：curl -fsSL https://www.u-claw.org.cn/uking/install-mac.sh | sh -s -- --force"
    echo ""
    exit 0
  fi
  [ -z "$FORCE" ] && echo "  正在升级 v$INSTALLED → v$LATEST …"
  [ -n "$FORCE" ] && echo "  强制重装 v$LATEST …"
else
  echo "  本机未安装，执行全新安装…"
fi

# ── 3. 下载（多线路 + 重试 + 真进度条）──────────────────────────────────
ZIP="$TMP/uking.zip"

# 🔴 不写死体积。旧版硬编码「约 5.2MB」，包早就涨到 10.5MB 了还在这么说 ——
# 任何写死的数字都会过期，让 curl 的进度条自己报真实大小。
# 🔴 不用 `curl -C -` 断点续传：服务器返 5xx 时那段 HTML 已经落进文件，
# 续传会把正确的 zip 字节拼在 HTML 后面，长度对得上但解压必炸。
echo ""
OK=""
for base in $ZIP_BASES; do
  host=$(echo "$base" | sed -E 's#https?://([^/]+)/.*#\1#')
  printf "  [线路] 尝试 %s … " "$host"
  rm -f "$ZIP"

  if curl -q -fL --proto '=https' --progress-bar --retry 1 --retry-connrefused \
       --max-filesize 268435456 --speed-limit 8192 --speed-time 25 --connect-timeout 15 -m 900 -o "$ZIP" "${base}${ZIP_NAME}"; then
    if [ -n "$MAC_SHA" ] && [ "$(shasum -a 256 "$ZIP" | awk '{print $1}')" != "$MAC_SHA" ]; then
      echo "安装包校验值和清单不一致，换下一条线路"
      continue
    fi
    rm -rf "$TMP/probe"
    bundle="$TMP/probe/U-King.app"
    plist="$bundle/Contents/Info.plist"
    if [ -s "$ZIP" ] && ditto -x -k "$ZIP" "$TMP/probe" >/dev/null 2>&1 &&
       [ -d "$bundle" ] && [ ! -L "$bundle" ] && [ ! -L "$bundle/Contents" ] && [ ! -L "$plist" ] &&
       [ ! -L "$bundle/Contents/MacOS" ] && [ ! -L "$bundle/Contents/MacOS/u-king-mini" ] &&
       [ -f "$bundle/Contents/MacOS/u-king-mini" ] && [ -x "$bundle/Contents/MacOS/u-king-mini" ] &&
       [ "$(field "$plist" CFBundleShortVersionString)" = "$LATEST" ] &&
       [ "$(field "$plist" CFBundleIdentifier)" = "org.uking.mini" ] &&
       [ "$(field "$plist" CFBundleExecutable)" = "u-king-mini" ] &&
       codesign --verify --deep --strict "$bundle" >/dev/null 2>&1; then
      OK=1
      break
    fi
    echo "安装包版本、应用身份或签名不符，换下一条线路"
  else
    echo "         下载中断，换下一条线路"
  fi
done

if [ -z "$OK" ]; then
  echo ""
  echo "  ❌ 三条线路都没下成。请稍后重试，或到 https://www.u-claw.org.cn/uking/ 手动下载。"
  if [ -n "$INSTALLED" ]; then
    echo "     你已安装的 v$INSTALLED 保持不变，可以正常使用。"
  fi
  exit 1
fi

# ── 4. 安装 ─────────────────────────────────────────────────────────────
echo ""
echo "  📦 正在安装到 $(dirname "$APP") …"
# 在目标卷准备好再退出应用，避免跨卷复制中断时损坏当前版本。
STAGE=$(mktemp -d "$(dirname "$APP")/.U-King.install.XXXXXX")
ditto "$bundle" "$STAGE/new.app"
codesign --verify --deep --strict "$STAGE/new.app"
check_original

# 覆盖前先让正在跑的那份自己退出，否则替换正在运行的 .app 会让它当场崩、
# 而且用户看到的是「装完更坏了」。
# 🔴 用 osascript 按 app 身份请求退出，**不用 pkill -f**：
# CLAUDE.md 铁律 —— 绝不按裸名字批量杀进程（会误杀同名的 AI CLI 会话）。
if [ -d "$APP" ]; then
  osascript -e 'quit app "U-King"' >/dev/null 2>&1 || true
  sleep 1
  if command -v lsof >/dev/null 2>&1; then
    attempts=0
    while lsof +D "$APP" >/dev/null 2>&1; do
      [ "$attempts" -ge 5 ] && break
      attempts=$((attempts + 1))
      sleep 1
    done
    if lsof +D "$APP" >/dev/null 2>&1; then
      echo "  ⚠️  U-King 没能退出，为避免替换正在运行的应用，本次不覆盖安装。"
      echo "     请先手动退出 U-King（菜单栏图标 → 退出），再重新执行本条命令。"
      exit 1
    fi
  else
    # 极端环境没有 lsof 时不做「删了再说」，同样要求用户先退出（macOS 自带 lsof，此路极少走到）
    echo "  ⚠️  本机没有 lsof，无法确认 U-King 已退出。"
    echo "     请先手动退出 U-King（菜单栏图标 → 退出），再重新执行本条命令。"
    exit 1
  fi
fi

check_original
if [ -n "$ORIGINAL" ]; then
  mv "$APP" "$STAGE/previous.app"
fi
# 失败时 EXIT 陷阱恢复原版。若目标被其它安装器占用，保留备份供手动恢复。
[ ! -e "$APP" ] && [ ! -L "$APP" ] || exit 1
mv -n "$STAGE/new.app" "$APP"
[ ! -e "$STAGE/new.app" ] || exit 1
VERIFY=$(field "$APP/Contents/Info.plist" CFBundleShortVersionString)
if [ "$VERIFY" != "$LATEST" ]; then
  echo "  安装后版本检查失败，请检查应用程序目录。"
  exit 1
fi
echo "  ✅ 安装完成：$APP （v$VERIFY）"
echo "  🚀 正在打开 U-King…"
open "$APP"
rm -rf "$STAGE/previous.app"
echo ""
