# 发布.ps1 —— 场景记忆 v1.7.0 一键发布
# 用法（在 PowerShell 里跑，二选一或都跑）：
#   .\发布.ps1 -NpmToken "npm_xxxxxxxx"                          # 发布到 npm（DSH 里可按包名安装）
#   .\发布.ps1 -GiteeUser "aizeze" -GiteeToken "xxxxxxxx"        # 推到 Gitee 公开源码
#   .\发布.ps1 -NpmToken "..." -GiteeUser "..." -GiteeToken "..." # 一次都做

param(
  [string]$NpmToken,
  [string]$GiteeUser,
  [string]$GiteeToken,
  [string]$RepoName = "dsh-plugin-scene-memory"
)

$ErrorActionPreference = "Stop"
$git = "C:\Users\18452\tools\mingit\cmd\git.exe"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $here

function Step($n, $t) { Write-Host "`n[$n] $t" -ForegroundColor Cyan }

# ---------- 1. npm ----------
if ($NpmToken) {
  Step 1 "发布到 npm"
  $npmrc = Join-Path $here ".npmrc"
  "//registry.npmjs.org/:_authToken=$NpmToken" | Set-Content $npmrc -Encoding ascii
  $env:npm_config_userconfig = $npmrc

  $who = npm whoami --registry https://registry.npmjs.org 2>&1
  if ($LASTEXITCODE -ne 0) { throw "token 无效：$who" }
  Write-Host "  登录身份：$who"

  npm publish --access public --registry https://registry.npmjs.org 2>&1 | Select-Object -Last 12
  if ($LASTEXITCODE -ne 0) { throw "npm publish 失败" }

  Remove-Item $npmrc -Force -ErrorAction SilentlyContinue
  Write-Host "  已发布：https://www.npmjs.com/package/$RepoName" -ForegroundColor Green
  Write-Host "  现在 DSH 里『添加插件』填 $RepoName 就能装" -ForegroundColor Green
}

# ---------- 2. Gitee ----------
if ($GiteeUser -and $GiteeToken) {
  Step 2 "推送源码到 Gitee"
  $url = "https://$($GiteeUser):$($GiteeToken)@gitee.com/$GiteeUser/$RepoName.git"

  & $git remote remove origin 2>$null
  & $git remote add origin $url
  & $git push -u origin main 2>&1 | Select-Object -Last 10

  if ($LASTEXITCODE -ne 0) {
    Write-Host "  推送失败。请先在 Gitee 网页上新建一个空仓库：https://gitee.com/projects/new" -ForegroundColor Yellow
    Write-Host "  仓库名填 $RepoName，不要勾选初始化 README，然后重跑本脚本" -ForegroundColor Yellow
  } else {
    & $git remote set-url origin "https://gitee.com/$GiteeUser/$RepoName.git"
    Write-Host "  已公开：https://gitee.com/$GiteeUser/$RepoName" -ForegroundColor Green
  }
}

if (-not $NpmToken -and -not $GiteeToken) {
  Write-Host "什么都没做。至少给一个 -NpmToken 或 -GiteeToken。" -ForegroundColor Yellow
}

Pop-Location