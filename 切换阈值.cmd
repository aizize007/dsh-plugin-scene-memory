@echo off
chcp 65001 >nul
title 场景记忆 · 切换阈值
cd /d "%~dp0"

echo 交接文件每轮会整体注入到模型，能不能写进模型取决于注入预算（约 3200 token）。
echo   6 KB  ≈ 2048 汉字  → 正好塞得下，全文进模型
echo   再大就会截断，后面写的东西模型看不到（等于白写）
echo.
echo 私有记忆是按需读取、不占每轮预算，所以它可以放大。
echo.

choice /c 12 /n /m "选一个：1=恢复推荐值 6/24/40   2=自己填  "
if errorlevel 2 goto custom
goto default

:default
set H=6& set P=24& set PH=40
goto apply

:custom
echo.
set /p H=交接上限是多少 KB（推荐 6）：
set /p P=私有记忆建议值 KB（推荐 24）：
set /p PH=私有记忆硬闸 KB（推荐 40）：
if "%H%"=="" set H=6
if "%P%"=="" set P=24
if "%PH%"=="" set PH=40
goto apply

:apply
echo.
echo 写入：交接 %H% KB / 私有建议 %P% KB / 私有硬闸 %PH% KB
setx SCENE_MEMORY_HANDOFF_KB %H% >nul
setx SCENE_MEMORY_PRIVATE_KB %P% >nul
setx SCENE_MEMORY_PRIVATE_HARD_KB %PH% >nul

set SCENE_MEMORY_HANDOFF_KB=%H%
set SCENE_MEMORY_PRIVATE_KB=%P%
set SCENE_MEMORY_PRIVATE_HARD_KB=%PH%
echo.
node "%~dp0cli.mjs" limits
echo.
echo 新开的终端会自动带上这套值。
pause