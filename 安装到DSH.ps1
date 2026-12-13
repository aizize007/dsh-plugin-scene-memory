# 场景记忆 · 一键安装到 DSH
# 用法：双击「一键安装.cmd」，或右键本文件 → 使用 PowerShell 运行
# 也可以带参数指定插件目录： .\安装到DSH.ps1 -PluginDir "D:\dsh\plugins"

param(
  [string]$PluginDir = ""
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }

Say ""
Say "==============================================" Cyan
Say "   场景记忆  →  DSH 插件一键安装" Cyan
Say "==============================================" Cyan
Say ""

# ── 1. 检查 Node ──────────────────────────────
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Say "✗ 没找到 Node.js。" Red
  Say "  先装 Node 18 或更新版本：https://nodejs.org/zh-cn/download" Yellow
  Say "  装完重开一个窗口再运行本脚本。" Yellow
  exit 1
}
$nodeVer = (& node -v).Trim()
Say "✓ Node $nodeVer" Green

$major = 0
if ($nodeVer -match 'v(\d+)') { $major = [int]$Matches[1] }
if ($major -lt 18) { Say "✗ Node 版本太低（需要 18+），现在是 $nodeVer" Red; exit 1 }

# ── 2. 找插件目录 ─────────────────────────────
$cands = New-Object System.Collections.ArrayList
function Add-Cand($p) {
  if ($p -and -not [string]::IsNullOrWhiteSpace($p)) { [void]$cands.Add($p) }
}

if ($PluginDir) { Add-Cand $PluginDir }
if ($env:DSH_PLUGIN_DIR) { Add-Cand $env:DSH_PLUGIN_DIR }
if ($env:DSH_HOME) { Add-Cand (Join-Path $env:DSH_HOME 'plugins') }
if ($env:USERPROFILE) {
  Add-Cand (Join-Path $env:USERPROFILE '.dsh\plugins')
  Add-Cand (Join-Path $env:USERPROFILE '.dsh\plugin')
  Add-Cand (Join-Path $env:USERPROFILE 'Documents\dsh\plugins')
}
if ($env:APPDATA) { Add-Cand (Join-Path $env:APPDATA 'dsh\plugins') }
if ($env:LOCALAPPDATA) {
  Add-Cand (Join-Path $env:LOCALAPPDATA 'dsh\plugins')
  Add-Cand (Join-Path $env:LOCALAPPDATA 'Programs\dsh\resources\plugins')
}

$target = $null
if ($PluginDir) {
  # 指定了就用指定的，不存在就建
  if (-not (Test-Path -LiteralPath $PluginDir)) { New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null }
  $target = (Resolve-Path -LiteralPath $PluginDir).Path
  Say "✓ 使用指定的插件目录" Green
}
if (-not $target) {
  foreach ($c in $cands) {
    if (Test-Path -LiteralPath $c) { $target = $c; break }
  }
}

# 还没找到：顺着 dsh 可执行文件的位置找
if (-not $target) {
  $dshCmd = Get-Command dsh -ErrorAction SilentlyContinue
  if ($dshCmd) {
    $dshPath = $dshCmd.Source
    $up = Split-Path -Parent $dshPath
    foreach ($rel in @('plugins', 'resources\app\plugins', '..\plugins', '..\resources\app\plugins')) {
      $try = Join-Path $up $rel
      if (Test-Path -LiteralPath $try) { $target = (Resolve-Path -LiteralPath $try).Path; break }
    }
  }
}

# 都没有：建一个默认的 ~/.dsh/plugins
if (-not $target) {
  $base = if ($env:DSH_HOME) { $env:DSH_HOME } elseif ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.dsh' } else { Join-Path $HOME '.dsh' }
  $target = Join-Path $base 'plugins'
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  Say "! 没找到现成的 DSH 插件目录，已新建：$target" Yellow
  Say "  如果 DSH 实际用的是别的目录，用这条重装：" Yellow
  Say "    .\安装到DSH.ps1 -PluginDir `"你的路径`"" Yellow
}
Say "✓ 插件目录：$target" Green

# ── 3. 复制文件 ───────────────────────────────
$dest = Join-Path $target 'scene-memory'
if (Test-Path -LiteralPath $dest) {
  $bak = "$dest.bak-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
  Move-Item -LiteralPath $dest -Destination $bak
  Say "! 已存在旧版本，先挪到：$bak" Yellow
}
New-Item -ItemType Directory -Force -Path $dest | Out-Null

$skipName = '^(Memory|Memory_备份)$'
Get-ChildItem -LiteralPath $here -Force | ForEach-Object {
  if ($_.Name -match $skipName) { return }
  if ($_.Name -match '\.png$') { return }
  Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse -Force
}
Say "✓ 插件文件已复制" Green

# ── 4. 初始化记忆 ─────────────────────────────
Push-Location $dest
try {
  & node cli.mjs init | Out-Null
  & node -e "import('./core/memory.mjs').then(m=>{for(const s of m.listScenes()){try{m.sealScene(s.name)}catch(e){}}})" 2>$null
  $sceneCount = (& node -e "import('./core/memory.mjs').then(m=>console.log(m.listScenes().length))" 2>$null | Out-String).Trim()
  Say "✓ 记忆目录已初始化（场景 $sceneCount 个）" Green

  # ── 5. 自检 ────────────────────────────────
  $chk = (& node cli.mjs check 2>&1 | Out-String).Trim()
  if ($chk -and $chk -ne '[]') { Say "· 体检："; Say $chk } else { Say "✓ 体检：没有告警" Green }
} finally {
  Pop-Location
}

# ── 6. 报告 ──────────────────────────────────
Say ""
Say "================  装好了  ================" Green
Say "插件位置：$dest"
Say ""
Say "接下来做两件事：" Cyan
Say "  1) 重启 DSH。启动日志里应出现 [scene-memory]，工具列表里能看到 10 个 memory_* 工具。"
Say ("  2) 想先看界面：双击 " + (Join-Path $dest '看面板.cmd') + " ，浏览器打开 http://127.0.0.1:7788")
Say ""
Say "可选：装个 Windows 计划任务，每 30 分钟自动备份记忆" Cyan
Say ("  双击 " + (Join-Path $dest '安装自动备份.cmd'))
Say ""
Say "如果 DSH 没认出插件：" Yellow
Say ("  · 说明插件 API 版本不同，改 " + (Join-Path $dest 'plugin/index.js') + " 顶部那 4 个函数即可（README 第五节）。")
Say "  · 或把插件目录写进 DSH 配置的 pluginDirs / plugins 字段。" Yellow
Say ""