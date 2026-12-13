@echo off
chcp 65001 >nul
title 场景记忆 · 切换阈值
cd /d "%~dp0"

echo 交接文件每轮只注入 injectBudget() 个字符，超出部分模型看不到。
echo   4 KB  → 每轮全文进模型（100%%）
echo   6 KB  → 约 73%% 进模型
echo   20 KB → 约 45%% 进模型
echo.
echo 私有记忆是按需读取、不进每轮注入，所以它放大没有这个损失。
echo.

choice /c 123 /n /m "选一套：1=严格 4/16/32   2=推荐 6/24/40（当前默认）   3=宽 20/24/40  "
if errorlevel 3 goto wide20
if errorlevel 2 goto wide6
goto safe4

:safe4
set H=4& set P=16& set PH=32
goto apply

:wide6
set H=6& set P=24& set PH=40
goto apply

:wide20
set H=20& set P=24& set PH=40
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