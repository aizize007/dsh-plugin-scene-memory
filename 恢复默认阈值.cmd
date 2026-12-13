@echo off
chcp 65001 >nul
title 场景记忆 · 恢复默认阈值
cd /d "%~dp0"

echo 将删除这三个用户环境变量，回到内置默认值（6 / 24 / 40 KB）：
echo     SCENE_MEMORY_HANDOFF_KB
echo     SCENE_MEMORY_PRIVATE_KB
echo     SCENE_MEMORY_PRIVATE_HARD_KB
echo.

reg delete "HKCU\Environment" /v SCENE_MEMORY_HANDOFF_KB /f >nul 2>nul
reg delete "HKCU\Environment" /v SCENE_MEMORY_PRIVATE_KB /f >nul 2>nul
reg delete "HKCU\Environment" /v SCENE_MEMORY_PRIVATE_HARD_KB /f >nul 2>nul

echo [√] 已清除（本来就没有也会走到这里，不算错）。
echo 重开终端后生效。当前内置值：
node "%~dp0cli.mjs" limits
pause