@echo off
chcp 65001 >nul
title 场景记忆 · 设置阈值（6 / 24 / 40 KB）
cd /d "%~dp0"

echo 即将写入你的用户环境变量（不用管理员）：
echo    交接硬闸     6 KB   （约 2048 汉字，每轮全文注入）
echo    私有记忆建议 24 KB  （约 8192 汉字）
echo    私有记忆硬闸 40 KB  （约 13653 汉字）
echo.

setx SCENE_MEMORY_HANDOFF_KB 6 >nul
setx SCENE_MEMORY_PRIVATE_KB 24 >nul
setx SCENE_MEMORY_PRIVATE_HARD_KB 40 >nul

if errorlevel 1 (
  echo [x] 写入失败，检查一下 setx 是否可用。
  pause & exit /b 1
)

echo [√] 已写入。
echo.
echo 注意：只对之后新开的窗口生效。
echo 现在这个窗口里先手动对一次，看看结果：
set SCENE_MEMORY_HANDOFF_KB=6
set SCENE_MEMORY_PRIVATE_KB=24
set SCENE_MEMORY_PRIVATE_HARD_KB=40
node "%~dp0cli.mjs" limits
echo.
echo 关掉重开一个终端后，直接跑 node cli.mjs limits 也应显示同样的数。
pause