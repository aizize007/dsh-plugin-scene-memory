@echo off
chcp 65001 >nul
title 场景记忆 · 卸载自动备份
set TASK=场景记忆-自动备份
schtasks /delete /f /tn "%TASK%" >nul 2>nul
if errorlevel 1 (echo [i] 没找到这个任务，可能已经删过了。) else (echo [√] 已删除计划任务：%TASK%)
pause