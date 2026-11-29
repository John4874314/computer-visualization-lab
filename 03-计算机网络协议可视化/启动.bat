@echo off
chcp 936 >nul 2>&1
title 计算机网络协议可视化 - 启动器
color 0B

cd /d "%~dp0"

rem ---------- 定位首页：先看同级；脚本被拖到实验室根目录时，再找 03 开头的子目录 ----------
set "TARGET="
if exist "%~dp001-源码\index.html" set "TARGET=%~dp001-源码\index.html"
if defined TARGET goto OPEN

for /d %%d in ("%~dp003-*") do if exist "%%d\01-源码\index.html" set "TARGET=%%d\01-源码\index.html"
if defined TARGET goto OPEN

goto NOTFOUND

:OPEN
echo.
echo ============================================================
echo           计算机网络核心协议可视化
echo ============================================================
echo.
echo   正在打开系统首页...
echo.
start "" "%TARGET%"
echo   已在默认浏览器中打开。
echo.
echo   如未自动弹出，请手动双击: 01-源码\index.html
echo.
goto END

:NOTFOUND
echo.
echo ============================================================
echo           计算机网络核心协议可视化
echo ============================================================
echo.
echo   [错误] 未找到 01-源码\index.html
echo.
echo   请确认 01-源码 文件夹与本脚本位于同一目录下。
echo.
echo   按回车键退出...
pause >nul
goto END

:END
exit /b 0
