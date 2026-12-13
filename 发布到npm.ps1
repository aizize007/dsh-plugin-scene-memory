# 把场景记忆发布到 npm  —— 发一次，以后在 DSH 里填包名就能一键装
# 用法：双击「发布到npm.cmd」
#
# 做的事：
#   1) 检查 npm
#   2) 没登录就带你登录（浏览器会给一个验证码）
#   3) 把已经打好的 .tgz 发上去
# 发布成功后：DSH → 添加插件 → 填  dsh-plugin-scene-memory  → 添加

$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$pkg = Get-ChildItem -LiteralPath $here -Filter 'dsh-plugin-scene-memory-*.tgz' | Sort-Object LastWriteTime -Descending | Select-Object -First 1

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }

Say ""
Say "=========  发布「场景记忆」到 npm  =========" Cyan
Say ""

if (-not $env:WT_SESSION -and -not [Environment]::UserInteractive) {
  Say "✗ 这脚本要在有窗口的地方双击运行（需要输入 npm 账号密码）。" Red
  exit 1
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Say "✗ 没找到 npm。装了 Node.js 就有 npm，先去 https://nodejs.org 装。" Red
  exit 1
}
Say ("✓ npm " + (& npm -v)) Green

if (-not $pkg) {
  Say "✗ 目录里没找到 dsh-plugin-scene-memory-*.tgz" Red
  Say "  先在这个目录执行一次：npm pack" Yellow
  exit 1
}
Say ("✓ 安装包：" + $pkg.Name + "（" + [math]::Round($pkg.Length / 1KB, 0) + " KB）") Green

# ── 登录状态 ──
Say ""
Say "检查 npm 登录状态…" Gray
$who = (& npm whoami --registry https://registry.npmjs.org 2>&1 | Out-String).Trim()
if ($who -match 'need auth|ENEEDAUTH|not logged') {
  Say "还没登录 npm。下面会弹出登录流程：" Yellow
  Say "  · 用户名 / 密码 / 邮箱（有 2FA 会让你输入一次性验证码）" Yellow
  Say "  · 没账号先在这里注册（1 分钟）：https://www.npmjs.com/signup" Yellow
  Say ""
  & npm login
  if ($LASTEXITCODE -ne 0) { Say "✗ 登录没成功，重跑一次本脚本。" Red; exit 1 }
  $who = (& npm whoami --registry https://registry.npmjs.org 2>&1 | Out-String).Trim()
}
Say ("✓ 已登录：" + $who) Green

# ── 发布 ──
Say ""
Say "开始发布（第一次会慢，别关窗口）…" Cyan
& npm publish $pkg.FullName --access public --registry https://registry.npmjs.org
if ($LASTEXITCODE -ne 0) {
  Say ""
  Say "✗ 发布失败。常见原因：" Red
  Say "  · 包名已被别人占用 → 改 package.json 里的 name，重新 npm pack 再跑" Yellow
  Say "  · 邮箱没验证 → 去 npmjs.com 点验证邮件" Yellow
  Say "  · 网络问题 → 再跑一次" Yellow
  exit 1
}

Say ""
Say "===========  发布成功  ===========" Green
Say ""
Say "现在去 DSH 里一键装：" Cyan
Say "  插件 → 添加插件 → 输入框填：  dsh-plugin-scene-memory"
Say "  → 点添加 → 重启 DSH"
Say ""
Say "在任意电脑上都能这么装（只要联网）。以后我出新版本，你重新发布一次即可升级。" Cyan
Say ""