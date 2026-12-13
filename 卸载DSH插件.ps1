# 场景记忆 · 从 DSH 卸载
# 用法：双击「一键卸载.cmd」
#   .\卸载DSH插件.ps1                 # 会问你记忆要不要留
#   .\卸载DSH插件.ps1 -KeepMemory     # 直接保留记忆到文档目录
#   .\卸载DSH插件.ps1 -Force          # 直接删，不备份记忆

param(
  [string]$PluginDir = "",
  [switch]$KeepMemory,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }

Say ""
Say "==============  卸载 场景记忆  ==============" Yellow
Say ""

# ── 找插件目录 ──
$cands = New-Object System.Collections.ArrayList
function Add-Cand($p) { if ($p -and -not [string]::IsNullOrWhiteSpace($p)) { [void]$cands.Add($p) } }
if ($PluginDir) { Add-Cand $PluginDir }
if ($env:DSH_PLUGIN_DIR) { Add-Cand $env:DSH_PLUGIN_DIR }
if ($env:DSH_HOME) { Add-Cand (Join-Path $env:DSH_HOME 'plugins') }
if ($env:USERPROFILE) {
  Add-Cand (Join-Path $env:USERPROFILE '.dsh\plugins')
  Add-Cand (Join-Path $env:USERPROFILE '.dsh\plugin')
}
if ($env:APPDATA) { Add-Cand (Join-Path $env:APPDATA 'dsh\plugins') }
if ($env:LOCALAPPDATA) { Add-Cand (Join-Path $env:LOCALAPPDATA 'dsh\plugins') }

$dest = $null
foreach ($c in $cands) {
  $try = Join-Path $c 'scene-memory'
  if (Test-Path -LiteralPath $try) { $dest = $try; break }
}
if (-not $dest) { Say "✗ 没找到已安装的场景记忆插件。" Red; Say "  用 -PluginDir 指定插件目录再试一次。" Yellow; exit 1 }

Say "找到：$dest" Green

# ── 记忆去留 ──
$memDir = Join-Path $dest 'Memory'
$doKeep = $false
if (Test-Path -LiteralPath $memDir) {
  if ($KeepMemory) { $doKeep = $true }
  elseif (-not $Force) {
    Say ""
    Say "插件里还有记忆数据：$memDir" Cyan
    $ans = Read-Host "要保留一份到「文档」目录吗？(Y = 保留, 直接回车 = 连记忆一起删)"
    if ($ans -match '^(y|Y|yes)$') { $doKeep = $true }
  }
  if ($doKeep) {
    $home2 = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE 'Documents' } else { $HOME }
    $keepTo = Join-Path $home2 ('场景记忆-备份-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Force -Path $keepTo | Out-Null
    Copy-Item -LiteralPath $memDir -Destination $keepTo -Recurse -Force
    Say "✓ 记忆已留一份：$keepTo" Green
  } else {
    Say "! 记忆不保留，一起删除" Yellow
  }
}

# ── 删 ──
Remove-Item -LiteralPath $dest -Recurse -Force
Say "✓ 已卸载插件目录" Green
Say ""
Say "重启 DSH 生效。" Cyan
Say '（如果装过自动备份，顺手跑一下：schtasks /Delete /TN "场景记忆-自动备份" /F）' Yellow
Say ""