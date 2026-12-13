# 场景记忆 · 安装到 DeepSeek Harness（v1.7.2 修正版）
#
# 这一版按 DSH 真实的插件机制来装，不再假设「有个 plugins 目录、丢进去就行」：
#   1) 插件源码放到 ~/.dsh/plugins/scene-memory
#   2) 在 profile 里用 DSH 自带的 pnpm 把它登记成 file: 依赖
#   3) 把包名登记进 profile/package.json 的 dsh.profile.bundles（v1.7.6 起的 bundle 形态）
#   4) 重启 DSH 才会真正加载
#
# 用法：双击「一键安装.cmd」，或 .\安装到DSH.ps1
#      只检查不改动：.\安装到DSH.ps1 -Check

param(
  [string]$DshHome = "",
  [string]$Profile = "",
  [switch]$Check
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }
function Ok($msg)   { Say "  [OK] $msg" Green }
function Bad($msg)  { Say "  [!!] $msg" Red }
function Info($msg) { Say "  [..] $msg" Gray }

Say ""
Say "==================================================" Cyan
Say "      场景记忆  ->  DeepSeek Harness 插件" Cyan
Say "==================================================" Cyan
Say ""

# ── 1. 找 DSH 装在哪 ───────────────────────────────────────────
function Find-DshHome {
  $found = @()

  if ($DshHome) { return $DshHome }

  # 注册表（最可靠）
  $keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($k in $keys) {
    try {
      Get-ItemProperty $k -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like '*DeepSeek*' -and $_.InstallLocation } |
        ForEach-Object { $found += $_.InstallLocation }
    } catch { }
  }

  # 开始菜单快捷方式
  try {
    $shell = New-Object -ComObject WScript.Shell
    $menus = @(
      (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
      (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')
    )
    foreach ($m in $menus) {
      if (-not (Test-Path $m)) { continue }
      Get-ChildItem $m -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like '*DeepSeek*' -or $_.Name -like '*Harness*' } |
        ForEach-Object {
          $t = $shell.CreateShortcut($_.FullName).TargetPath
          if ($t) { $found += (Split-Path -Parent $t) }
        }
    }
  } catch { }

  # 常见安装位置
  $found += @(
    (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'),
    (Join-Path $env:ProgramFiles 'DeepSeek Harness'),
    (Join-Path ${env:ProgramFiles(x86)} 'DeepSeek Harness')
  )

  foreach ($p in ($found | Where-Object { $_ } | Select-Object -Unique)) {
    $rt = Join-Path $p 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    if (Test-Path -LiteralPath $rt) { return $p }
  }
  return $null
}

$dsh = Find-DshHome
if (-not $dsh) {
  Bad "没找到 DeepSeek Harness 的安装目录。"
  Say "  请先装好 DSH，或者手动指定：.\安装到DSH.ps1 -DshHome `"D:\...\DeepSeek Harness`"" Yellow
  exit 1
}
Ok "DSH 安装目录：$dsh"

$nodeExe = Join-Path $dsh 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
$pnpmCjs = Join-Path $dsh 'resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs'
if (-not (Test-Path -LiteralPath $nodeExe)) { Bad "DSH 自带的 node 找不到：$nodeExe"; exit 1 }
if (-not (Test-Path -LiteralPath $pnpmCjs)) { Bad "DSH 自带的 pnpm 找不到：$pnpmCjs"; exit 1 }
$nodeVer = (& $nodeExe -v).Trim()
Ok "DSH 自带 Node $nodeVer"

# ── 2. 找 profile ─────────────────────────────────────────────
$dshRoot = Join-Path $env:USERPROFILE '.dsh'
if (-not (Test-Path -LiteralPath $dshRoot)) {
  Bad "没找到 DSH 用户目录：$dshRoot（先启动一次 DSH 让它自己建出来）"
  exit 1
}

$profilesDir = Join-Path $dshRoot 'profiles'
$profDir = ""
if ($Profile) {
  $profDir = Join-Path $profilesDir $Profile
} elseif (Test-Path -LiteralPath (Join-Path $profilesDir 'desktop')) {
  $profDir = Join-Path $profilesDir 'desktop'
} else {
  $cand = Get-ChildItem $profilesDir -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'cordis.patch.yml') } |
    Select-Object -First 1
  if ($cand) { $profDir = $cand.FullName }
}

if (-not $profDir -or -not (Test-Path -LiteralPath $profDir)) {
  Bad "没找到可用的 profile（$profilesDir 下没有 desktop）"
  exit 1
}
Ok "profile：$profDir"

$patchFile = Join-Path $profDir 'cordis.patch.yml'
$profPkg = Join-Path $profDir 'package.json'
if (-not (Test-Path -LiteralPath $patchFile)) { Bad "缺少 cordis.patch.yml：$patchFile"; exit 1 }
if (-not (Test-Path -LiteralPath $profPkg)) { Bad "缺少 package.json：$profPkg"; exit 1 }

if ($Check) {
  Say ""
  Say "只检查不改动 —— 当前状态：" Cyan
  $pkgObj = Get-Content $profPkg -Raw -Encoding utf8 | ConvertFrom-Json
  $bundleList = @()
  if ($pkgObj.dsh -and $pkgObj.dsh.profile -and $pkgObj.dsh.profile.bundles) { $bundleList = @($pkgObj.dsh.profile.bundles) }
  Info ("bundle 登记：" + $(if ($bundleList -contains 'dsh-plugin-scene-memory') { "已在（官方形态）" } else { "未登记" }))
  $patchTxt = Get-Content $patchFile -Raw -Encoding utf8
  Info ("旧 insert 残留：" + $(if ($patchTxt -match 'id:\s*scene-memory') { "有（建议重装一次清掉）" } else { "无" }))
  $dep = $pkgObj.dependencies.'dsh-plugin-scene-memory'
  Info ("依赖声明：" + $(if ($dep) { $dep } else { "无" }))
  $nm = Join-Path $profDir 'node_modules\dsh-plugin-scene-memory'
  Info ("node_modules 实体：" + $(if (Test-Path $nm) { "在" } else { "不在" }))
  Info ("bundle 层文件：" + $(if (Test-Path (Join-Path $nm 'cordis.patch.yml')) { "在" } else { "缺（会导致静默不加载）" }))
  Say ""
  exit 0
}

# ── 3. 复制插件源码 ───────────────────────────────────────────
$pluginRoot = Join-Path $dshRoot 'plugins'
$dest = Join-Path $pluginRoot 'scene-memory'
New-Item -ItemType Directory -Force -Path $pluginRoot | Out-Null

if (Test-Path -LiteralPath $dest) {
  $bak = "$dest.bak-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
  Move-Item -LiteralPath $dest -Destination $bak
  Info "旧版本已挪到：$bak"
}
New-Item -ItemType Directory -Force -Path $dest | Out-Null

$skip = '^(Memory|Memory_备份|node_modules|\.git|.*\.tgz|.*\.zip|boot\.log)$'
Get-ChildItem -LiteralPath $here -Force | Where-Object { $_.Name -notmatch $skip } | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse -Force
}
Ok "插件源码已复制到：$dest"

# ── 4. 登记成 file: 依赖 ──────────────────────────────────────
$nodeModules = Join-Path $profDir 'node_modules'
$linked = Join-Path $nodeModules 'dsh-plugin-scene-memory'
$pnpmOk = $false

if (-not (Test-Path $nodeModules)) { New-Item -ItemType Directory -Force -Path $nodeModules | Out-Null }
if (Test-Path -LiteralPath $linked) { Remove-Item -LiteralPath $linked -Recurse -Force }

Push-Location $profDir
try {
  Info "正在用 DSH 自带的 pnpm 登记依赖（可能要十几秒）..."
  $out = & $nodeExe $pnpmCjs add "file:$dest" --config.ignore-workspace-root-check=true 2>&1
  if ($LASTEXITCODE -eq 0) {
    $pnpmOk = $true
    Ok "pnpm 登记成功"
  } else {
    Bad "pnpm 登记失败，改用直接链接："
    ($out | Select-Object -Last 6) | ForEach-Object { Say "      $_" DarkGray }
  }
} finally {
  Pop-Location
}

if (-not $pnpmOk) {
  # 手工兜底：Junction + package.json 依赖
  New-Item -ItemType Junction -Path $linked -Target $dest | Out-Null
  $pkgObj = Get-Content $profPkg -Raw -Encoding utf8 | ConvertFrom-Json
  if (-not $pkgObj.dependencies) {
    $pkgObj | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{})
  }
  $pkgObj.dependencies | Add-Member -NotePropertyName 'dsh-plugin-scene-memory' `
    -NotePropertyValue ("file:" + ($dest -replace '\\', '/')) -Force
  $pkgObj | ConvertTo-Json -Depth 30 | Set-Content -Path $profPkg -Encoding utf8
  Ok "已用 Junction + 依赖声明兜底"
}

if (-not (Test-Path (Join-Path $linked 'package.json'))) {
  Bad "登记后仍找不到包，安装中止"
  exit 1
}
Ok "包已接入 profile 的 node_modules"

# ── 5. 注册成 profile bundle（DSH 官方插件形态） ──────────────
# v1.7.6 起不再往 cordis.patch.yml 里手写 insert，而是把自己声明成 profile bundle：
#   profile/package.json 的 dsh.profile.bundles 里加上本包名，
#   本包根目录的 cordis.patch.yml 由 DSH 自动当成一层 patch 叠加。
# 这样插件管理器能认出它，用户也能在插件列表里看到、启停、卸载。
$pkgObj = Get-Content $profPkg -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $pkgObj.dsh) {
  $pkgObj | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{})
}
if (-not $pkgObj.dsh.profile) {
  $pkgObj.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{})
}
$bundles = @()
if ($pkgObj.dsh.profile.bundles) { $bundles = @($pkgObj.dsh.profile.bundles) }

if ($bundles -contains 'dsh-plugin-scene-memory') {
  Info "已经是 profile bundle，跳过"
} else {
  Copy-Item $profPkg "$profPkg.bak" -Force
  $bundles += 'dsh-plugin-scene-memory'
  $pkgObj.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue $bundles -Force
  $pkgObj | ConvertTo-Json -Depth 30 | Set-Content -Path $profPkg -Encoding utf8
  Ok "已登记为 profile bundle"
}

# 清掉 1.7.5 及更早版本手写的 insert，避免同一个插件被加载两遍
$patchTxt = Get-Content $patchFile -Raw -Encoding utf8
if ($patchTxt -match 'id:\s*scene-memory') {
  Copy-Item $patchFile "$patchFile.bak-clean" -Force
  $cleaned = [regex]::Replace(
    $patchTxt,
    '(?m)^- insert:\s*\r?\n?\s+- id:\s*scene-memory\s*\r?\n\s+name:\s*"?dsh-plugin-scene-memory"?\s*\r?\n\s+config:\s*\{\}\s*\r?\n?',
    '')
  [System.IO.File]::WriteAllText($patchFile, $cleaned, (New-Object System.Text.UTF8Encoding $false))
  Ok "已移除旧的手写 insert 条目"
}

# bundle 层文件必须真的在 node_modules 里（pnpm 复用旧目录时不会补新增文件）
if (-not (Test-Path (Join-Path $linked 'cordis.patch.yml'))) {
  Copy-Item (Join-Path $dest 'cordis.patch.yml') $linked -Force
  Ok "已把 bundle 层补进 node_modules"
}

# ── 6. 初始化记忆 + 自检 ──────────────────────────────────────
Push-Location $dest
try {
  $env:SCENE_MEMORY_ROOT = if ($env:SCENE_MEMORY_ROOT) { $env:SCENE_MEMORY_ROOT } else { Join-Path $env:USERPROFILE '.dsh-scene-memory\Memory' }
  & $nodeExe cli.mjs init 2>&1 | Out-Null
  $cnt = (& $nodeExe -e "import('./core/memory.mjs').then(m=>console.log(m.listScenes().length))" 2>&1 | Out-String).Trim()
  Ok "记忆目录：$env:SCENE_MEMORY_ROOT（场景 $cnt 个）"

  $chk = (& $nodeExe cli.mjs check 2>&1 | Out-String).Trim()
  if ($chk -and $chk -ne '[]') { Info "体检有告警："; Say $chk Yellow } else { Ok "体检：没有告警" }
} finally {
  Pop-Location
}

# ── 7. 收尾 ──────────────────────────────────────────────────
Say ""
Say "================    装好了    ================" Green
Say ""
Say "还有一步：重启 DeepSeek Harness（完全退出再打开）。" Yellow
Say ""
Say "重启后怎么确认它真的在跑：" Cyan
Say "  · 浏览器打开 http://127.0.0.1:7788 ，能看到「场景记忆」面板"
Say "  · 对着 DSH 说一句「用 memory_check 体检一下」，能看到 10 个 memory_* 工具"
Say ""
Say "如果重启后没反应，按这个顺序查：" Cyan
Say "  1) 端口 7788 有没有在监听：netstat -ano | findstr 7788"
Say "  2) profile\package.json 的 dsh.profile.bundles 里有没有 dsh-plugin-scene-memory"
Say "  3) node_modules\dsh-plugin-scene-memory\cordis.patch.yml 在不在（缺了会静默不加载）"
Say "  4) 插件日志里有没有 1 entry did not activate（说明 inject 少了东西）"
Say ""