#!/usr/bin/env bash
# 场景记忆 · 一键安装到 DSH（Linux / macOS）
# 用法：
#   bash 一键安装.sh                       自动找插件目录
#   bash 一键安装.sh /path/to/dsh/plugins   指定插件目录
set -e

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GREEN='\033[0;32m'; YELLOW='\033[0;33m'; RED='\033[0;31m'; CYAN='\033[0;36m'; NC='\033[0m'
say() { printf '%b\n' "$2$1$NC"; }

say "" ""
say "==============================================" "$CYAN"
say "   场景记忆  →  DSH 插件一键安装" "$CYAN"
say "==============================================" "$CYAN"
say "" ""

# 1. Node
if ! command -v node >/dev/null 2>&1; then
  say "✗ 没找到 Node.js，先装 Node 18+：https://nodejs.org" "$RED"
  exit 1
fi
NODE_V="$(node -v)"
MAJOR="$(printf '%s' "$NODE_V" | sed 's/v\([0-9]*\).*/\1/')"
if [ "$MAJOR" -lt 18 ]; then
  say "✗ Node 版本太低（需要 18+），现在是 $NODE_V" "$RED"; exit 1
fi
say "✓ Node $NODE_V" "$GREEN"

# 2. 找插件目录
TARGET=""
if [ -n "$1" ]; then
  TARGET="$1"; mkdir -p "$TARGET"
  say "✓ 使用指定的插件目录" "$GREEN"
else
  for c in "$DSH_PLUGIN_DIR" "$DSH_HOME/plugins" "$HOME/.dsh/plugins" "$HOME/.dsh/plugin" \
           "$HOME/.config/dsh/plugins" "$HOME/Library/Application Support/dsh/plugins" \
           "/usr/local/lib/dsh/plugins" "/opt/dsh/plugins"; do
    [ -n "$c" ] && [ -d "$c" ] && { TARGET="$c"; break; }
  done
fi

if [ -z "$TARGET" ]; then
  TARGET="$HOME/.dsh/plugins"
  mkdir -p "$TARGET"
  say "! 没找到现成的 DSH 插件目录，已新建：$TARGET" "$YELLOW"
  say "  如果 DSH 用的是别的目录：bash 一键安装.sh 你的路径" "$YELLOW"
fi
say "✓ 插件目录：$TARGET" "$GREEN"

# 3. 复制
DEST="$TARGET/scene-memory"
if [ -d "$DEST" ]; then
  BAK="$DEST.bak-$(date +%Y%m%d-%H%M%S)"
  mv "$DEST" "$BAK"
  say "! 旧版本已挪到：$BAK" "$YELLOW"
fi
mkdir -p "$DEST"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --exclude 'Memory' --exclude 'Memory_备份' --exclude '*.png' "$HERE/" "$DEST/"
else
  (cd "$HERE" && tar -cf - --exclude='Memory' --exclude='Memory_备份' --exclude='*.png' .) | (cd "$DEST" && tar -xf -)
fi
say "✓ 插件文件已复制" "$GREEN"

# 4. 初始化 + 盖章
cd "$DEST"
node cli.mjs init >/dev/null
node -e "import('./core/memory.mjs').then(m=>{for(const s of m.listScenes()){try{m.sealScene(s.name)}catch(e){}}})" 2>/dev/null || true
say "✓ 记忆目录已初始化" "$GREEN"

CHK="$(node cli.mjs check 2>&1 | tr -d '\n' | sed 's/  */ /g')"
if [ "$CHK" = "[]" ] || [ -z "$CHK" ]; then say "✓ 体检：没有告警" "$GREEN"; else say "· 体检：$CHK" ""; fi

# 5. 报告
say "" ""
say "================  装好了  ================" "$GREEN"
say "插件位置：$DEST" ""
say "" ""
say "接下来：" "$CYAN"
say "  1) 重启 DSH，日志里应出现 [scene-memory]，工具列表能看到 10 个 memory_* 工具"
say "  2) 看界面：cd \"$DEST\" && node server.mjs   →  http://127.0.0.1:7788"
say "" ""
say "如果 DSH 没认出插件：" "$YELLOW"
say "  · 改 $DEST/plugin/index.js 顶部那 4 个适配函数（README 第五节）" "$YELLOW"
say "  · 或把插件目录写进 DSH 配置的 pluginDirs / plugins 字段" "$YELLOW"
say "" ""