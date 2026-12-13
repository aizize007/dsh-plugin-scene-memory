@echo off
chcp 65001 >nul
title 场景记忆 · 安装自动备份
cd /d "%~dp0"

echo 这个脚本会注册一个 Windows 计划任务：
echo   「场景记忆-自动备份」每 30 分钟检查一次，有变化就备份。
echo   不需要管理员权限，不需要 DSH 开着。
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [x] 没找到 node，先把 Node.js 装上并在 PATH 里。
  pause & exit /b 1
)

set TASK=场景记忆-自动备份
set CMDLINE="node" "%~dp0cli.mjs" auto

schtasks /create /f /tn "%TASK%" /sc minute /mo 30 /tr "%CMDLINE%" >nul
if errorlevel 1 (
  echo [x] 注册失败。手动执行这一条试试：
  echo     schtasks /create /f /tn "%TASK%" /sc minute /mo 30 /tr %CMDLINE%
  pause & exit /b 1
)

echo [√] 已注册：%TASK%（每 30 分钟）
echo     现在跑一次试试：
node "%~dp0cli.mjs" auto
echo.
echo 查看任务：schtasks /query /tn "%TASK%"
echo 立即运行：schtasks /run /tn "%TASK%"
echo 删除任务：双击 卸载自动备份.cmd
pause